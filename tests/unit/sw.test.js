// BioKhoj PWA service worker — unit tests
// Loads sw.js in a sandbox with fake caches and fetch.
// Run with: node --test sw.test.js

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const swSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'web', 'sw.js'), 'utf8');
const ORIGIN = 'https://biolang.dev';

function fakeCaches() {
  const stores = new Map();
  const open = async (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const m = stores.get(name);
    const key = (r) => (typeof r === 'string' ? r : r.url);
    return {
      put: async (req, resp) => { m.set(key(req), resp); },
      match: async (req) => { const r = m.get(key(req)); return r ? r.clone() : undefined; },
      delete: async (req) => m.delete(key(req)),
      addAll: async () => {}
    };
  };
  return { stores, api: { open, keys: async () => [...stores.keys()], delete: async (n) => stores.delete(n), match: async () => undefined } };
}

function loadSw({ fetchImpl } = {}) {
  const caches = fakeCaches();
  const sandbox = {
    self: { addEventListener() {}, location: { origin: ORIGIN }, skipWaiting() {}, clients: { claim() {} } },
    caches: caches.api,
    fetch: fetchImpl || (async () => new Response('{}', { status: 200 })),
    URL, Response, Headers, Date, Promise, JSON, String, Number, console
  };
  vm.createContext(sandbox);
  vm.runInContext(swSrc, sandbox);
  return { sandbox, caches };
}

const get = (url, method = 'GET') => ({ url, method });

test('routeRequest: every data API host is network-first', () => {
  const { sandbox } = loadSw();
  for (const url of [
    'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term=TP53',
    'https://api.biorxiv.org/details/biorxiv/2026-12-01/2026-12-08/0/json',
    'https://api.openalex.org/works/pmid:123',
    'https://clinicaltrials.gov/api/v2/studies?query.term=x',
    'https://rest.uniprot.org/uniprotkb/search?query=x',
    `${ORIGIN}/api/anything`
  ]) {
    assert.strictEqual(sandbox.routeRequest(get(url), ORIGIN), 'api', url);
  }
});

test('routeRequest: same-origin files are cache-first, the rest is left alone', () => {
  const { sandbox } = loadSw();
  // Styles and libraries are the app's own files now: there is no CDN route.
  assert.strictEqual(sandbox.routeRequest(get(`${ORIGIN}/biokhoj/vendor/dexie.min.js`), ORIGIN), 'static');
  assert.strictEqual(sandbox.routeRequest(get('https://unpkg.com/dexie@3/dist/dexie.min.js'), ORIGIN), null);
  assert.strictEqual(sandbox.routeRequest(get(`${ORIGIN}/biokhoj/app.js`), ORIGIN), 'static');
  assert.strictEqual(sandbox.routeRequest(get('https://example.org/page'), ORIGIN), null);
  assert.strictEqual(sandbox.routeRequest(get('https://api.openalex.org/x', 'POST'), ORIGIN), null);
  assert.strictEqual(sandbox.routeRequest(get('chrome-extension://abc/x.js'), ORIGIN), null);
  // A look-alike host must not count as an API host
  assert.strictEqual(sandbox.routeRequest(get('https://api.biorxiv.org.evil.example/x'), ORIGIN), null);
});

test('networkFirstWithCache: online answers come from the network and are cached', async () => {
  let n = 0;
  const { sandbox } = loadSw({ fetchImpl: async () => new Response(JSON.stringify({ n: ++n }), { status: 200 }) });
  const req = get('https://api.biorxiv.org/details/biorxiv/a/b/0/json');
  const first = await sandbox.networkFirstWithCache(req, 1000);
  const second = await sandbox.networkFirstWithCache(req, 2000);
  assert.deepStrictEqual(await first.json(), { n: 1 });
  assert.deepStrictEqual(await second.json(), { n: 2 }, 'a fresh request, not the cached copy');
});

test('networkFirstWithCache: offline falls back to the cache within the max age only', async () => {
  let online = true;
  const { sandbox } = loadSw({
    fetchImpl: async () => {
      if (!online) throw new TypeError('Failed to fetch');
      return new Response('{"cached":true}', { status: 200 });
    }
  });
  const req = get('https://api.openalex.org/works/pmid:1');
  const t0 = 1_000_000;
  await sandbox.networkFirstWithCache(req, t0);
  online = false;

  const fresh = await sandbox.networkFirstWithCache(req, t0 + 29 * 60 * 1000);
  assert.strictEqual(fresh.status, 200);
  assert.deepStrictEqual(await fresh.json(), { cached: true });

  const stale = await sandbox.networkFirstWithCache(req, t0 + 31 * 60 * 1000);
  assert.strictEqual(stale.status, 503, 'older than 30 minutes is not served');
  const again = await sandbox.networkFirstWithCache(req, t0 + 1);
  assert.strictEqual(again.status, 503, 'stale entry was removed');
});

test('cache names were bumped so installed clients drop the old caches', () => {
  assert.ok(!/'biokhoj-v1'|'biokhoj-api-v1'/.test(swSrc));
});
