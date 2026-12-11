# Fresh-install release channel

The Cloudflare Worker `starnest-release-channel` runs `worker.mjs` as its ES module entry point. Upload `verify.mjs` as a JavaScript module, `scripts/install.py` as the text module `install.txt`, and `security/release-signing.pub` as the text module `key.txt`. Both production verification and the generated Pi installer must trust the same public key. Keep the private signing key with the release maintainer.

Bind `CHANNEL` to the `Channel` Durable Object in this Worker. Its initial migration creates a SQLite-backed class. Set the UTC cron trigger to `*/5 * * * *`. The singleton named `stable` records the verified version and digest in one transaction. On first use it verifies a release before serving a launcher. Subsequent reads use that stored selection. The Worker fetch handler only serves the installer. The scheduler runs release discovery.

The existing `starnesthub` Pages project uses the two files in `docs/install-link/`, with the `VERIFIED_RELEASE` service binding pointing at the Worker. The public command is in the [setup guide](../../docs/installation.md#install-the-current-bundle). Publishing a signed release requires no changes to either deployment. If maintaining the checker or installer template, run `node --test tests/release-channel.mjs` before deploying.
