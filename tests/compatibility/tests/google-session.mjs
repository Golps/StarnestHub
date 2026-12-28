import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {EventEmitter} from 'node:events';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {fixture} from './plugin.mjs';

// Execute the pinned account managers and session code. Replace only module
// linkage. Neither the HTTP helper nor a cloud client is imported in the lab.
async function load(plugin, beta, fetchWrapper, clients = {}) {
  const file = name => path.join(plugin, 'dist', name + '.js');
  const module = name => import(pathToFileURL(file(name)));
  const {ACCOUNT_TYPE, DATA_SOURCE, NEST_USER_AGENT, USER_AGENT, __dirname} = await module('consts');
  if (!beta) return {Manager:fixture(file('connections'),'Connections', {
    crypto, path, fetchWrapper, ACCOUNT_TYPE, USER_AGENT, __dirname, ...clients,
  })};
  const {accountCredentials} = await module('accounts/credentials');
  const AccountSession = fixture(file('accounts/accountsession'),'AccountSession', {
    randomUUID:crypto.randomUUID, EventEmitter, fetchWrapper, accountCredentials, ACCOUNT_TYPE, NEST_USER_AGENT,
  });
  const Manager = fixture(file('accounts/accounts'),'Accounts', {
    crypto, AccountSession, accountCredentials, ACCOUNT_TYPE, DATA_SOURCE, ...clients,
  });
  return {Manager, AccountSession};
}

const legacy = {name:'Legacy', type:'google', issueToken:'https://accounts.google.com/lab', cookie:'synthetic-cookie'};
const home = {name:'SSO', type:'googlehome', refreshToken:'synthetic-refresh', deviceId:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'};

// In-memory replies only. The request trace lets tests verify the actual
// selected route and the credential supplied on each refresh.
function transport(denyPush = true) {
  const requests = [];
  let serial = 0;
  return {
    requests,
    denied:false,
    async fetch(method, url, options, body) {
      const route = new URL(url).pathname;
      const params = Buffer.isBuffer(body) ? new URLSearchParams(body.toString()) : undefined;
      const scopes = params?.get('scope')?.split(' ').map(scope => scope.split('/').at(-1)) || [];
      requests.push({route, url, method, options, scopes, device:params?.get('device_id')});
      const reply = data => ({json:async()=>data});
      if (route === '/v1/issue_jwt') return reply({jwt:'jwt-' + serial});
      if (route === '/session') return reply({access_token:'session-' + serial});
      if (!['/lab','/v1/issuetoken'].includes(route)) throw Error('Unexpected fixture request');
      if (this.denied) return reply({error:route === '/lab' ? 'USER_LOGGED_OUT' : 'invalid_grant'});
      if (denyPush && scopes.includes('notifications')) throw Object.assign(Error('No push grant'), {status:403});
      return reply({access_token:'oauth-' + ++serial, expires_in:3600, token_type:'Bearer'});
    },
  };
}

// Setup probes use the plugin's isolated preflight, without a running manager.
export async function probeSession({plugin, account, denied = false}) {
  const cloud = transport();
  cloud.denied = denied;
  const {AccountSession} = await load(plugin, true, cloud.fetch.bind(cloud));
  return AccountSession.testConnection(account);
}

// Ask the actual account manager which API owns this candidate. No login
// or subscription is started by this lookup.
export async function primarySource(plugin, config) {
  const {Manager} = await load(plugin,true,assert.fail,{GoogleProtobufAPI:class {}, HomeGraphAPI:class {}});
  const manager = Manager.fromConfig(config,{discoveryOnly:true});
  try {
    assert.equal(manager.size,1);
    return [...manager.entries()][0][1].primarySource;
  } finally {
    manager.shutdown();
  }
}

export async function run({plugin, beta, check}) {
  await check('google.routing','Select eligible accounts and retire pending sign-in on shutdown',async()=>{
    const started = [];
    const cloud = transport();
    const api = name => class { async connect() { started.push(name); } };
    const {Manager} = await load(plugin,beta,cloud.fetch.bind(cloud),{
      GoogleProtobufAPI:api('protobuf'), HomeGraphAPI:api('homegraph'),
    });
    const graph = {...home, name:'Graph', useHomeGraph:true};
    const accounts = [legacy, {...home,name:'Disabled',exclude:true}, home, {...home,name:'Duplicate'}, graph,
      {...home,refreshToken:'invalid token'}, {...home,deviceId:'bad'}, {...legacy,cookie:''}];
    const manager = Manager.fromConfig({accounts});
    try {
      const entries = [...manager.entries()];
      assert.deepEqual(entries.map(([,a])=>a.name), beta ? ['Legacy','SSO','Graph'] : ['Legacy']);
      if (beta) {
        for (const [id] of entries) assert.equal(manager.start(id),true);
        assert.deepEqual(started,['protobuf','protobuf','homegraph']);
      }
      const [id,entry] = entries.at(-1);
      const pending = beta ? entry.session.connect() : manager.connect(id);
      assert.equal(cloud.requests.length,1);
      manager.shutdown();
      await pending;
      assert.equal(manager.size,0);
      assert.equal(entry.authorised,false);
      assert.equal(entry.cameraAuth,undefined);
      assert.equal(entry.timer,undefined);
    } finally {
      manager.shutdown();
    }
  });

  await check('google.session','Renew camera access, fall back from denied push and stop after revocation',async()=>{
    const graphAccount = {...home,useHomeGraph:true};
    const cases = beta ? [[legacy],[home],[graphAccount],[graphAccount,true]] : [[legacy]];
    for (const [account,denyPush = false] of cases) {
      const cloud = transport(denyPush);
      const {Manager} = await load(plugin,beta,cloud.fetch.bind(cloud),{
        GoogleProtobufAPI:class {}, HomeGraphAPI:class {}, GrpcTransport:class { constructor(opts) { this.auth=opts.getAuthHeader; } },
      });
      const changes = [];
      const config = {accounts:[structuredClone(account)], options:{useGoogleAPI:true}};
      const manager = Manager.fromConfig(config,{
        onAuthorised:(id,entry,state)=>changes.push([id,entry.cameraAuth.oauth2,state.wasAuthorised]),
      });
      try {
        const [[id,entry]] = manager.entries();
        const disconnects = [];
        if (beta) entry.session.on('disconnect',reason=>disconnects.push(reason));
        const renew = () => beta ? entry.session.connect(true) : manager.connect(id);
        const graph = account.useHomeGraph === true;
        const sso = account.type === 'googlehome';
        const route = graph ? Array(denyPush ? 2 : 1).fill('/v1/issuetoken')
          : sso ? ['/v1/issuetoken','/v1/issue_jwt']
          : ['/lab','/v1/issue_jwt','/session'];
        for (const n of [1,2]) {
          if (beta) assert.deepEqual(await Promise.all([renew(),renew()]),[true,true]);
          else await renew();
          assert.equal(manager.get(id),entry);
          assert.equal(entry.authorised,true);
          const token = (graph ? 'oauth-' : sso ? 'jwt-' : 'session-') + n;
          assert.equal(entry.token,token);
          assert.equal(entry.cameraAuth.token,graph ? undefined : token);
          if (!beta) assert.equal(entry.grpcTransport.auth(),'Basic ' + token);
          const requests = cloud.requests.splice(0);
          assert.deepEqual(requests.map(r=>r.route),route);
          if (beta) assert.ok(requests.every(r=>r.options.redirect === 'error'));
          if (!graph) {
            const jwt = requests[1];
            assert.equal(jwt.options.headers.Authorization,'Bearer oauth-' + n);
            if (!sso) assert.equal(requests[2].options.headers.Authorization,'Basic jwt-' + n);
          }
          if (sso) {
            assert.equal(entry.refreshDelay,3300000);
            assert.ok(entry.timer);
            const exchange = requests.filter(r=>r.route === '/v1/issuetoken');
            assert.deepEqual(exchange.map(r=>r.scopes.includes('notifications')),graph ? (denyPush ? [true,false] : [true]) : [false]);
            for (const r of exchange) {
              assert.equal(r.method,'post');
              assert.equal(r.url,'https://oauthaccountmanager.googleapis.com/v1/issuetoken');
              assert.equal(r.scopes.includes('homegraph'),graph);
              assert.equal(r.options.headers.Authorization,'Bearer ' + account.refreshToken);
              assert.equal(r.options.headers.Cookie,undefined);
              assert.equal(r.device,account.deviceId);
            }
          } else assert.equal(requests[0].options.headers.Cookie,legacy.cookie);
        }
        cloud.denied = true;
        await renew();
        assert.deepEqual(cloud.requests.map(r=>r.route),[route[0]]);
        assert.equal(entry.authorised,false);
        assert.equal(entry.allowRetry,false);
        if (beta) assert.deepEqual(disconnects,[true,true,false]);
        assert.equal(entry.timer,undefined);
        assert.deepEqual(changes,[[id,'oauth-1',false],[id,'oauth-2',true]]);
        assert.deepEqual(config.accounts,[account]);
      } finally {
        manager.shutdown();
      }
    }
  });
}
