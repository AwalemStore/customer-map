// Preloaded by the workflows: node --import ./scripts/net-retry.mjs scripts/<name>.mjs
//
// GitHub's runners reach Rewaa's login server (AWS Cognito in Mumbai) with a
// round trip of about 200-250 ms, but Node gives each server address only 250 ms
// to connect, and IPv6 is unreachable on the runners. A small latency spike then
// fails the login in under a second ("fetch failed ... ETIMEDOUT") and stops the
// whole workflow. This gives each address more time and retries requests that
// never got a response. Every request in these scripts is a read or a login, so
// repeating one is safe.
import net from 'node:net';

net.setDefaultAutoSelectFamilyAttemptTimeout(2000);

const MAX_ATTEMPTS = 4;
const baseFetch = globalThis.fetch;

globalThis.fetch = async function fetchWithRetry(input, init) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await baseFetch(input instanceof Request ? input.clone() : input, init);
    } catch (err) {
      // Node's fetch rejects with TypeError('fetch failed') when no response came back
      // (connection, DNS or TLS failure). Anything else, such as an abort, is final.
      const networkFailure = err instanceof TypeError && err.message === 'fetch failed';
      if (!networkFailure || attempt === MAX_ATTEMPTS) throw err;
      const delay = 2000 * 2 ** (attempt - 1);
      console.warn(`  ↻ ${where(input)}: ${err.cause?.code ?? err.cause?.message ?? 'network error'}, retry ${attempt}/${MAX_ATTEMPTS - 1} in ${delay / 1000}s`);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
};

function where(input) {
  try {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return url.host + url.pathname;
  } catch {
    return 'request';
  }
}
