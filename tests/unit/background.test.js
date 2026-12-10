// BioKhoj extension background — unit tests
// Loads the Chrome and Firefox background scripts in a sandbox with a fake
// extension API and fetch, then drives them the way the browser would.
// Run with: node --test background.test.js

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..', '..');
const sharedPath = path.join(root, 'src', 'extension', 'common', 'biokhoj-shared.js');
const bgPath = (browser) => path.join(root, 'src', 'extension', 'platform', browser, 'background.js');

// A fake chrome/browser namespace. Listeners are recorded so tests can fire
// them; calls are logged so tests can see what the script asked for.
function makeExtensionApi(store) {
  const listeners = {};
  const calls = [];
  const event = (name) => ({ addListener: (fn) => { listeners[name] = fn; } });
  const api = {
    runtime: {
      onInstalled: event('onInstalled'), onMessage: event('onMessage'), sendMessage: () => Promise.resolve(),
      getPlatformInfo: () => { calls.push(['getPlatformInfo']); return Promise.resolve({ os: 'win' }); }
    },
    alarms: { create: () => {}, onAlarm: event('onAlarm') },
    contextMenus: { create: () => {}, onClicked: event('contextMenus.onClicked') },
    action: {
      onClicked: event('action.onClicked'),
      setBadgeText: () => {},
      setBadgeBackgroundColor: () => {}
    },
    notifications: { create: () => {} },
    tabs: { create: (o) => calls.push(['tabs.create', o]) },
    sidePanel: { open: (o) => { calls.push(['sidePanel.open', o]); return Promise.resolve(); } },
    sidebarAction: { open: () => { calls.push(['sidebarAction.open']); return Promise.resolve(); } },
    storage: {
      local: {
        get: async (keys) => {
          const out = {};
          for (const k of [].concat(keys)) if (k in store) out[k] = JSON.parse(JSON.stringify(store[k]));
          return out;
        },
        set: async (obj) => { Object.assign(store, JSON.parse(JSON.stringify(obj))); }
      },
      session: { set: (obj) => { calls.push(['session.set', obj]); return Promise.resolve(); } }
    }
  };
  return { api, listeners, calls };
}

// fetch that answers by URL. bioRxiv pages are served from `biorxiv` (records
// oldest first, pageSize per page); PubMed returns nothing.
function makeFetch({ biorxiv = [], pageSize = 30 } = {}) {
  const urls = [];
  const fetch = async (url) => {
    urls.push(url);
    const json = (body) => ({ ok: true, status: 200, json: async () => body });
    const m = url.match(/api\.biorxiv\.org\/details\/biorxiv\/[\d-]+\/[\d-]+\/(\d+)\/json$/);
    if (m) {
      const cursor = Number(m[1]);
      const collection = biorxiv.slice(cursor, cursor + pageSize);
      if (collection.length === 0) return json({ messages: [{ status: 'no posts found' }], collection: [] });
      return json({
        messages: [{ status: 'ok', cursor, count: collection.length, total: String(biorxiv.length) }],
        collection
      });
    }
    if (url.includes('esearch.fcgi')) return json({ esearchresult: { idlist: [] } });
    if (url.includes('api.biorxiv.org')) throw new Error('unexpected bioRxiv URL ' + url);
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return { fetch, urls };
}

function loadBackground(browser, { store = {}, fetchOpts } = {}) {
  const { api, listeners, calls } = makeExtensionApi(store);
  const { fetch, urls } = makeFetch(fetchOpts);
  const intervals = new Map();
  let nextInterval = 1;
  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    fetch,
    setTimeout: (fn) => { setImmediate(fn); return 0; },
    // Recorded, not run: tests fire them by hand
    setInterval: (fn, ms) => { intervals.set(nextInterval, { fn, ms }); return nextInterval++; },
    clearInterval: (id) => { intervals.delete(id); },
    Date, Promise, JSON, Math, Set, Map, Array, Object, String, Number, RegExp, Error
  };
  sandbox[browser === 'firefox' ? 'browser' : 'chrome'] = api;
  vm.createContext(sandbox);
  if (browser === 'chrome') {
    // The service worker pulls the shared file in with importScripts
    sandbox.importScripts = (file) => {
      vm.runInContext(fs.readFileSync(path.join(path.dirname(sharedPath), file), 'utf8'), sandbox);
    };
  } else {
    // Firefox's manifest lists the shared file before background.js
    vm.runInContext(fs.readFileSync(sharedPath, 'utf8'), sandbox);
  }
  vm.runInContext(fs.readFileSync(bgPath(browser), 'utf8'), sandbox);
  return { sandbox, store, listeners, calls, urls, intervals };
}

function watch(n, extra = () => ({})) {
  return Array.from({ length: n }, (_, i) => ({
    name: 'ENTITY' + i, type: 'gene', priority: 5, addedAt: i, lastChecked: 0, ...extra(i)
  }));
}

function bioRecord(i, title) {
  return { title: title || `Preprint ${i}`, abstract: '', doi: `10.1101/2026.12.${String(i).padStart(4, '0')}`, date: '2026-12-01', authors: 'A. Author' };
}

for (const browser of ['chrome', 'firefox']) {
  // ── Finding 2: every watched entity gets checked ──────────────────────

  test(`${browser}: runCheck rotates through a watchlist larger than one batch`, async () => {
    const store = { biokhoj_watchlist: watch(12, (i) => ({ priority: i < 5 ? 10 : 1 })) };
    const bg = loadBackground(browser, { store });
    const seen = new Set();
    for (let run = 0; run < 3; run++) {
      const before = new Map(store.biokhoj_watchlist.map((w) => [w.name, w.lastChecked]));
      await bg.sandbox.runCheck();
      for (const w of store.biokhoj_watchlist) if (w.lastChecked !== before.get(w.name)) seen.add(w.name);
      await new Promise((r) => setTimeout(r, 2)); // next run gets a later timestamp
    }
    assert.strictEqual(seen.size, 12, 'all 12 entities checked within 3 runs of 5');
  });

  test(`${browser}: selectEntitiesToCheck picks oldest first, priority breaks ties`, () => {
    const { sandbox } = loadBackground(browser);
    const list = [
      { name: 'old-low', priority: 1, lastChecked: 100 },
      { name: 'new-high', priority: 10, lastChecked: 900 },
      { name: 'never-low', priority: 1, lastChecked: 0 },
      { name: 'never-high', priority: 10, lastChecked: 0 }
    ];
    const picked = JSON.parse(JSON.stringify(sandbox.selectEntitiesToCheck(list, 3).map((e) => e.name)));
    assert.deepStrictEqual(picked, ['never-high', 'never-low', 'old-low']);
  });

  // ── Finding 3: bioRxiv window fetched once and paged ──────────────────

  test(`${browser}: runCheck fetches the bioRxiv window once, pages it, and matches each entity`, async () => {
    const records = Array.from({ length: 75 }, (_, i) => bioRecord(i));
    records[10] = bioRecord(10, 'ENTITY0 drives something');
    records[70] = bioRecord(70, 'Late result for ENTITY2');
    const store = { biokhoj_watchlist: watch(3) };
    const bg = loadBackground(browser, { store, fetchOpts: { biorxiv: records } });
    await bg.sandbox.runCheck();

    const bioUrls = bg.urls.filter((u) => u.includes('api.biorxiv.org'));
    assert.deepStrictEqual(bioUrls.map((u) => u.split('/').slice(-2).join('/')), ['0/json', '30/json', '60/json'],
      'three pages, once per check, not once per entity');
    const titles = store.biokhoj_papers.map((p) => `${p.entity}: ${p.title}`).sort();
    assert.deepStrictEqual(titles, ['ENTITY0: ENTITY0 drives something', 'ENTITY2: Late result for ENTITY2']);
  });

  test(`${browser}: fetchRecentBioRxiv caps pages and keeps the newest`, async () => {
    const records = Array.from({ length: 3000 }, (_, i) => bioRecord(i));
    const bg = loadBackground(browser, { fetchOpts: { biorxiv: records } });
    const got = await bg.sandbox.fetchRecentBioRxiv(new Date('2026-12-10T00:00:00Z'));
    const cursors = bg.urls.map((u) => Number(u.split('/').slice(-2)[0]));
    assert.strictEqual(cursors.length, 10);
    assert.strictEqual(cursors[0], 0);
    assert.deepStrictEqual([...cursors.slice(1)].sort((a, b) => a - b), [2730, 2760, 2790, 2820, 2850, 2880, 2910, 2940, 2970],
      'the newest nine pages');
    assert.strictEqual(got.length, 10 * 30);
    assert.strictEqual(got[got.length - 1].doi, records[2999].doi, 'records stay oldest first');
    assert.ok(bg.urls[0].includes('/details/biorxiv/2026-12-03/2026-12-10/0/json'));
  });

  test(`${browser}: a failed bioRxiv download does not stop the PubMed check`, async () => {
    const store = { biokhoj_watchlist: watch(2) };
    const bg = loadBackground(browser, { store });
    bg.sandbox.fetch = async () => { throw new Error('offline'); };
    await bg.sandbox.runCheck();
    assert.ok(store.biokhoj_watchlist.every((w) => w.lastChecked > 0));
  });

  test(`${browser}: overlapping check-now requests share one check`, async () => {
    const records = Array.from({ length: 45 }, (_, i) => bioRecord(i));
    const store = { biokhoj_watchlist: watch(2) };
    const bg = loadBackground(browser, { store, fetchOpts: { biorxiv: records } });
    const done = [1, 2, 3].map(() => new Promise((res) => bg.listeners.onMessage({ type: 'check-now' }, {}, res)));
    const replies = await Promise.all(done);
    assert.ok(replies.every((r) => r.ok));
    assert.strictEqual(bg.urls.filter((u) => u.endsWith('/0/json')).length, 1, 'bioRxiv window downloaded once');
  });

  test(`${browser}: a running check keeps the background alive, then stops`, async () => {
    const store = { biokhoj_watchlist: watch(1) };
    const bg = loadBackground(browser, { store });
    const done = new Promise((res) => bg.listeners.onMessage({ type: 'check-now' }, {}, res));
    assert.strictEqual(bg.intervals.size, 1, 'keepalive started with the check');
    const [{ fn, ms }] = bg.intervals.values();
    assert.ok(ms < 30000, 'pings inside the 30 s idle limit');
    fn();
    assert.ok(bg.calls.some((c) => c[0] === 'getPlatformInfo'), 'keepalive calls an extension API');
    await done;
    assert.strictEqual(bg.intervals.size, 0, 'keepalive cleared when the check ends');
  });

  test(`${browser}: changes made while a check runs are kept`, async () => {
    const store = { biokhoj_watchlist: watch(1), biokhoj_papers: [{ pmid: 'old', title: 'Old', read: false }] };
    const bg = loadBackground(browser, { store });
    const realFetch = bg.sandbox.fetch;
    let edited = false;
    bg.sandbox.fetch = async (url) => {
      if (!edited) {
        // The user adds an entity and reads a paper mid-check
        edited = true;
        store.biokhoj_watchlist.push({ name: 'LATE', type: 'gene', priority: 5, lastChecked: 0 });
        store.biokhoj_papers[0].read = true;
      }
      return realFetch(url);
    };
    await bg.sandbox.runCheck();
    assert.deepStrictEqual(store.biokhoj_watchlist.map((w) => w.name), ['ENTITY0', 'LATE']);
    assert.strictEqual(store.biokhoj_watchlist[0].lastChecked > 0, true);
    assert.strictEqual(store.biokhoj_papers.find((p) => p.pmid === 'old').read, true);
  });

  // ── Finding 1: opening the sidebar ─────────────────────────────────────

  test(`${browser}: Lookup context menu opens the sidebar synchronously`, () => {
    const bg = loadBackground(browser);
    bg.listeners['contextMenus.onClicked']({ menuItemId: 'biokhoj-lookup', selectionText: 'TP53' }, { id: 7 });
    // Firefox only honours sidebarAction.open() inside the user action, so it
    // must have been called before the listener returned.
    const opened = bg.calls.find((c) => c[0] === (browser === 'firefox' ? 'sidebarAction.open' : 'sidePanel.open'));
    assert.ok(opened, 'sidebar opened');
    if (browser === 'chrome') assert.deepStrictEqual({ ...opened[1] }, { tabId: 7 });
    assert.ok(!bg.calls.some((c) => c[0] === (browser === 'firefox' ? 'sidePanel.open' : 'sidebarAction.open')));
  });

  test(`${browser}: Watch context menu and toolbar button open the sidebar synchronously`, () => {
    const bg = loadBackground(browser, { store: { biokhoj_watchlist: [] } });
    bg.listeners['contextMenus.onClicked']({ menuItemId: 'biokhoj-watch', selectionText: 'BRCA1' }, { id: 3 });
    bg.listeners['action.onClicked']({ id: 3 });
    const name = browser === 'firefox' ? 'sidebarAction.open' : 'sidePanel.open';
    assert.strictEqual(bg.calls.filter((c) => c[0] === name).length, 2);
  });

  test(`${browser}: "open-pwa" goes to biolang.dev`, () => {
    const bg = loadBackground(browser);
    bg.listeners.onMessage({ type: 'open-pwa' }, {}, () => {});
    assert.deepStrictEqual({ ...bg.calls.find((c) => c[0] === 'tabs.create')[1] }, { url: 'https://biolang.dev/biokhoj/' });
  });
}

// The Firefox background is the Chrome one with the browser namespace; only
// openSidebar differs. Catch the two drifting apart.
test('firefox background matches chrome apart from the namespace and openSidebar', () => {
  const strip = (src) => src.replace(/\r\n/g, '\n')
    .replace(/\/\/ Open the sidebar\.[\s\S]*?\nfunction openSidebar\(tab\) \{[\s\S]*?\n\}\n/, '<openSidebar>\n');
  const chrome = strip(fs.readFileSync(bgPath('chrome'), 'utf8'));
  const firefox = strip(fs.readFileSync(bgPath('firefox'), 'utf8')).replace(/\bbrowser\./g, 'chrome.');
  assert.ok(chrome.includes('<openSidebar>') && firefox.includes('<openSidebar>'));
  assert.strictEqual(firefox, chrome);
});

test('firefox background never calls the Chrome-only sidePanel API', () => {
  assert.ok(!/\.sidePanel\b/.test(fs.readFileSync(bgPath('firefox'), 'utf8')));
});
