export default {
  fetch(request, env) {
    if (new URL(request.url).pathname === '/pi') return env.VERIFIED_RELEASE.fetch(request)
    return env.ASSETS.fetch(request)
  }
}
