// Shared set-up for BioKhoj's browser tests: stand-in literature sources,
// seeded data, and checks of what the page shows.
// @ts-check
const fs = require("node:fs");
const path = require("node:path");

// ── Stand-in PubMed ───────────────────────────────────────────────────
// 38000001 matches both TP53 and BRCA1, so it must be one paper with two
// entities. 38000004's abstract carries XML markup and character references
// the way efetch returns them.
const PAPERS = {
  38000001: { title: "TP53 and BRCA1 co-loss drives homologous recombination deficiency in ovarian cancer", journal: "Nature", abstract: "We profiled 1,204 tumours. TP53 and BRCA1 were co-deleted in 31%." },
  38000002: { title: "TP53 reactivation restores apoptosis in colorectal organoids", journal: "Cell", abstract: "Reactivating TP53 restored apoptosis." },
  38000003: { title: "BRCA1 foci predict PARP inhibitor response", journal: "Nucleic Acids Research", abstract: "BRCA1 foci formation was measured in 88 biopsies." },
  38000004: { title: "Immune checkpoint blockade outcomes by tumour mutational burden", journal: "The Lancet. Oncology", abstract: "Chimeric antigen receptor T&#x2009;cell and B&#x2009;cell therapies were compared <i>in vivo</i> with <i>ex vivo</i> results &amp; outcomes (p &lt; 0.05)." },
};
const MATCHES = { tp53: [38000001, 38000002], brca1: [38000001, 38000003], "immune checkpoint": [38000004] };

function idsFor(term) {
  const t = term.toLowerCase();
  return [...new Set(Object.entries(MATCHES).filter(([k]) => t.includes(k)).flatMap(([, ids]) => ids))].map(String);
}

const EMPTY_BY_HOST = [
  [/openalex\.org/, { results: [], meta: { count: 0 } }],
  [/biorxiv\.org/, { collection: [], messages: [{ status: "no posts found" }] }],
  [/clinicaltrials\.gov/, { studies: [] }],
  [/uniprot\.org/, { results: [] }],
];
// The page loads these from CDNs; they are the app, not data sources.
const ALLOWED = /^https:\/\/(unpkg\.com|cdn\.tailwindcss\.com)\//;

/**
 * Answer every request that leaves the test server: PubMed from the stand-in
 * data, other sources with empty results, anything unknown refused.
 * @param {import('@playwright/test').BrowserContext} context
 * @param {{ delayMs?: number }} [options] delay PubMed answers, to see a check in progress
 */
async function useStandInSources(context, options = {}) {
  const log = { pubmed: [], refused: [] };
  await context.route(/^https?:\/\/(?!localhost)/, async (route) => {
    const url = new URL(route.request().url());
    if (ALLOWED.test(url.href)) return route.continue();
    if (url.hostname === "eutils.ncbi.nlm.nih.gov") {
      log.pubmed.push(url.pathname.split("/").pop() + "?" + url.searchParams.toString());
      if (options.delayMs) await new Promise((r) => setTimeout(r, options.delayMs));
      const ids = (url.searchParams.get("id") || "").split(",").filter(Boolean);
      if (url.pathname.endsWith("esearch.fcgi")) {
        if (url.searchParams.get("db") !== "pubmed") return route.fulfill({ json: { esearchresult: { idlist: [] } } });
        const idlist = idsFor(url.searchParams.get("term") || "");
        return route.fulfill({ json: { esearchresult: { count: String(idlist.length), idlist } } });
      }
      if (url.pathname.endsWith("esummary.fcgi")) {
        const result = { uids: ids };
        for (const id of ids) {
          const p = PAPERS[id];
          if (p) result[id] = { uid: id, title: p.title, authors: [{ name: "Okafor N" }, { name: "Li W" }, { name: "Smith J" }, { name: "Haddad R" }], fulljournalname: p.journal, pubdate: "2026 Dec 1", articleids: [{ idtype: "doi", value: `10.1000/${id}` }] };
        }
        return route.fulfill({ json: { result } });
      }
      if (url.pathname.endsWith("efetch.fcgi")) {
        const xml = ids.filter((id) => PAPERS[id]).map((id) =>
          `<PubmedArticle><MedlineCitation><PMID Version="1">${id}</PMID><Article><Abstract><AbstractText>${PAPERS[id].abstract}</AbstractText></Abstract></Article></MedlineCitation></PubmedArticle>`).join("");
        return route.fulfill({ contentType: "text/xml", body: `<?xml version="1.0"?><PubmedArticleSet>${xml}</PubmedArticleSet>` });
      }
      return route.fulfill({ json: {} });
    }
    for (const [host, body] of EMPTY_BY_HOST) if (host.test(url.hostname)) return route.fulfill({ json: body });
    log.refused.push(url.href);
    return route.abort("blockedbyclient");
  });
  return log;
}

// ── Web app ───────────────────────────────────────────────────────────

/** Open the web app and wait until its storage is ready. */
async function openApp(page) {
  await page.goto("/web/index.html");
  await page.waitForFunction(() => window.BioKhojStorage && document.getElementById("feed-papers"));
  // Let start-up rendering finish.
  await page.waitForLoadState("networkidle");
}

/**
 * Put watchlist entities, papers and settings into the app's storage, then
 * reload so the app starts with them.
 */
async function seedApp(page, { entities = [], papers = [], settings = {} } = {}) {
  await page.evaluate(async ({ entities, papers, settings }) => {
    const store = window.BioKhojStorage;
    for (const term of entities) {
      if (!(await store.getWatchlistByTerm(term))) await store.addWatchlistEntity({ term, type: "gene", lastChecked: Date.now() });
    }
    for (const p of papers) await store.addPaper(p);
    for (const [k, v] of Object.entries(settings)) await store.saveSetting(k, v);
    await store.saveSetting("onboardingDismissed", true);
  }, { entities, papers, settings });
  await openApp(page);
}

/** Stored papers as the feed would show them, seeded straight into storage. */
function samplePapers() {
  return Object.entries(PAPERS).map(([pmid, p], i) => ({
    pmid,
    title: p.title.replace(/&[^;]+;/g, ""),
    authors: ["Okafor N", "Li W", "Smith J", "Haddad R"],
    journal: p.journal,
    date: `2026 Dec ${i + 1}`,
    abstract: "Abstract text for layout checks. ".repeat(8),
    matchedEntities: { 38000001: ["TP53", "BRCA1"], 38000002: ["TP53"], 38000003: ["BRCA1"], 38000004: ["immune checkpoint"] }[pmid],
    signalScore: [86, 64, 41, 72][i],
    saved: i < 2,
    savedAt: i < 2 ? Date.now() : null,
    source: "pubmed",
  }));
}

/** Show a tab the way a reader would: the desktop tab bar or the phone bar. */
async function openTab(page, tab) {
  const button = page.locator(`#desktop-tabs [data-tab="${tab}"]:visible, #mobile-tabs [data-tab="${tab}"]:visible`).first();
  await button.click();
  await page.waitForTimeout(250);
}

// ── Checks on what is shown ───────────────────────────────────────────

/**
 * Layout and readability problems on the page as rendered:
 * - the page scrolls sideways, or something sticks out past the right edge;
 * - a control is smaller than 24 x 24 px (WCAG 2.2 target size), except a link
 *   inside a sentence;
 * - a control has no accessible name;
 * - text is under WCAG AA contrast (4.5:1, or 3:1 for large text);
 * - text is smaller than 11 px.
 */
function pageProblems() {
  const problems = [];
  const parse = (c) => {
    const m = c.match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const lum = ({ r, g, b }) => {
    const f = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const blend = (t, b) => ({ r: t.r * t.a + b.r * (1 - t.a), g: t.g * t.a + b.g * (1 - t.a), b: t.b * t.a + b.b * (1 - t.a), a: 1 });
  const background = (el) => {
    const stack = [];
    for (let e = el; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.backgroundImage !== "none" && !s.backgroundImage.startsWith("url(")) return null;
      const c = parse(s.backgroundColor);
      if (c && c.a > 0) { stack.push(c); if (c.a >= 1) break; }
    }
    let bg = { r: 255, g: 255, b: 255, a: 1 };
    for (const c of stack.reverse()) bg = blend(c, bg);
    return bg;
  };
  const name = (el) => (el.getAttribute("aria-label") || el.getAttribute("title") || el.textContent || el.getAttribute("placeholder") || el.id || "").replace(/\s+/g, " ").trim().slice(0, 40);
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && Number(s.opacity) > 0.1 && !el.closest('[aria-hidden="true"]');
  };

  const doc = document.documentElement;
  if (doc.scrollWidth > doc.clientWidth + 1) problems.push(`page scrolls sideways (${doc.scrollWidth}px wide in ${doc.clientWidth}px)`);

  for (const el of document.querySelectorAll("body *")) {
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    const scrolls = (e) => { const o = getComputedStyle(e).overflowX; return o === "auto" || o === "scroll" || o === "hidden"; };
    let clipped = false;
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) if (scrolls(p)) { clipped = true; break; }
    if (!clipped && r.right > innerWidth + 1) problems.push(`sticks out past the right edge: ${el.tagName.toLowerCase()} "${name(el)}"`);

    const interactive = el.matches("button, a[href], select, input:not([type=hidden]), textarea, [role=button], [role=tab], summary");
    if (interactive) {
      // A custom switch hides its checkbox and draws the control on its label.
      const target = el.matches("input.sr-only, input[type=checkbox][class*=sr-only]") ? el.closest("label") || el : el;
      const t = target.getBoundingClientRect();
      // WCAG exempts a control that sits inline in a sentence.
      const inSentence = (s.display === "inline" || s.display === "inline-block") && el.parentElement && el.parentElement.matches("p, li, span") &&
        /\S/.test((el.parentElement.textContent || "").replace(el.textContent || "", ""));
      if (!inSentence && (t.width < 24 || t.height < 24)) problems.push(`target ${Math.round(t.width)}x${Math.round(t.height)}px under 24px: "${name(el)}"`);
      const labelled = el.getAttribute("aria-label") || el.getAttribute("aria-labelledby") || el.getAttribute("title") || (el.labels && el.labels.length) || (el.textContent || "").trim() || el.getAttribute("placeholder");
      if (!labelled) problems.push(`control has no name: ${el.outerHTML.slice(0, 90)}`);
    }

    const text = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim();
    if (!text || el.closest("svg")) continue;
    const fg = parse(s.color);
    const bg = background(el);
    if (fg && bg) {
      const [hi, lo] = [lum(blend(fg, bg)), lum(bg)].sort((a, b) => b - a);
      const ratio = (hi + 0.05) / (lo + 0.05);
      const size = parseFloat(s.fontSize);
      const need = size >= 24 || (Number(s.fontWeight) >= 700 && size >= 18.66) ? 3 : 4.5;
      if (ratio < need) problems.push(`contrast ${ratio.toFixed(2)}:1 under ${need}: "${text.slice(0, 30)}" (${s.color})`);
    }
    if (parseFloat(s.fontSize) < 11) problems.push(`text ${s.fontSize} under 11px: "${text.slice(0, 30)}"`);
  }
  return [...new Set(problems)];
}

/** Switch CSS transitions off, so colours are measured as they end up. */
async function settle(page) {
  await page.addStyleTag({ content: "*, *::before, *::after { transition: none !important; animation: none !important; }" });
}

// ── Extension sidebar ─────────────────────────────────────────────────

const BACKGROUND_JS = fs.readFileSync(path.join(__dirname, "..", "..", "dist", "extension", "chrome", "background.js"), "utf8");

/**
 * Open the Chrome sidebar with the real background script running in the
 * same page behind a stand-in `chrome` API, so the sidebar's messages reach
 * the code that answers them in the extension.
 */
async function openSidebar(page, { storage = {}, width = 360 } = {}) {
  await page.setViewportSize({ width, height: 760 });
  await page.addInitScript(({ storage, backgroundJs }) => {
    const local = { ...storage };
    const session = {};
    const changeListeners = [];
    const messageListeners = [];
    const pick = (area, keys) => {
      if (keys == null) return { ...area };
      const list = typeof keys === "string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
      const out = {};
      for (const k of list) if (k in area) out[k] = JSON.parse(JSON.stringify(area[k]));
      else if (!Array.isArray(keys) && typeof keys === "object") out[k] = keys[k];
      return out;
    };
    const areaApi = (area, areaName) => ({
      get(keys, cb) { const v = pick(area, keys); if (cb) setTimeout(() => cb(v)); return Promise.resolve(v); },
      set(items, cb) {
        const changes = {};
        for (const [k, v] of Object.entries(items)) { changes[k] = { oldValue: area[k], newValue: v }; area[k] = JSON.parse(JSON.stringify(v)); }
        setTimeout(() => { changeListeners.forEach((l) => l(changes, areaName)); cb && cb(); });
        return Promise.resolve();
      },
      remove(keys, cb) { for (const k of [].concat(keys)) delete area[k]; if (cb) setTimeout(cb); return Promise.resolve(); },
    });
    const event = (list) => ({ addListener: (fn) => list.push(fn), removeListener() {}, hasListener: () => false });
    const noopEvent = { addListener() {}, removeListener() {}, hasListener: () => false };
    window.chrome = {
      runtime: {
        id: "test",
        lastError: undefined,
        getURL: (p) => "/extension/chrome/" + p,
        getManifest: () => ({ version: "9.9.9" }),
        onMessage: event(messageListeners),
        onInstalled: noopEvent,
        onStartup: noopEvent,
        getPlatformInfo: (cb) => (cb ? cb({ os: "win" }) : Promise.resolve({ os: "win" })),
        sendMessage(msg, cb) {
          let answered = false;
          const reply = (resp) => { if (!answered) { answered = true; cb && setTimeout(() => cb(resp)); } };
          setTimeout(() => {
            // As in Chrome: a listener that returns true answers later; with
            // no listener, or none that answers, the callback gets
            // runtime.lastError (the sidebar retries on it).
            let waiting = false;
            for (const l of messageListeners) if (l(msg, { id: "test" }, reply) === true) waiting = true;
            if (!answered && !waiting) {
              answered = true;
              window.chrome.runtime.lastError = { message: messageListeners.length ? "The message port closed before a response was received." : "Could not establish connection. Receiving end does not exist." };
              try { cb && cb(undefined); } finally { window.chrome.runtime.lastError = undefined; }
            }
          });
          return Promise.resolve();
        },
      },
      storage: { local: areaApi(local, "local"), session: areaApi(session, "session"), onChanged: event(changeListeners) },
      tabs: { create() {}, query: (q, cb) => (cb ? cb([]) : Promise.resolve([])), onUpdated: noopEvent, onActivated: noopEvent },
      alarms: { create() {}, clear() {}, get: (n, cb) => cb && cb(null), onAlarm: noopEvent },
      action: { setBadgeText() {}, setBadgeBackgroundColor() {}, onClicked: noopEvent },
      contextMenus: { create() {}, removeAll: (cb) => cb && cb(), onClicked: noopEvent },
      sidePanel: { setPanelBehavior: () => Promise.resolve(), open: () => Promise.resolve() },
      notifications: { create() {}, onClicked: noopEvent },
      commands: { onCommand: noopEvent },
    };
    // Run the background script once the shared helpers it uses are loaded.
    document.addEventListener("DOMContentLoaded", () => {
      const s = document.createElement("script");
      s.textContent = backgroundJs;
      document.head.appendChild(s);
    }, { once: true });
  }, { storage, backgroundJs: BACKGROUND_JS });
  await page.goto("/extension/chrome/sidebar.html");
  await page.waitForLoadState("networkidle");
}

module.exports = { PAPERS, useStandInSources, openApp, seedApp, samplePapers, openTab, pageProblems, settle, openSidebar };
