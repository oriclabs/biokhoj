// BioKhoj — Background Service Worker
// Research radar: monitors PubMed for new papers matching watched entities.

const ALARM_NAME = "biokhoj-check";
const ALARM_INTERVAL_MINUTES = 240; // 4 hours
const PUBMED_DELAY_MS = 350;
const MAX_PAPERS = 500;
const PUBMED_BASE = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils";
const CHECK_BATCH_SIZE = 5;        // watched entities searched per check
const BIORXIV_WINDOW_DAYS = 7;
const BIORXIV_MAX_PAGES = 10;      // the API returns about 30 records a page
const BIORXIV_PARALLEL = 5;        // pages fetched at once; one page can take 20 s

// classifyEntity is shared with the sidebar. Chrome's service worker loads it
// here; Firefox's manifest lists the file before this one instead.
if (typeof importScripts === "function") importScripts("biokhoj-shared.js");

// ── Installation & Alarm Setup ──────────────────────────────────────

browser.runtime.onInstalled.addListener(() => {
  browser.alarms.create(ALARM_NAME, { periodInMinutes: ALARM_INTERVAL_MINUTES });

  browser.contextMenus.create({
    id: "biokhoj-watch",
    title: "Watch in BioKhoj",
    contexts: ["selection"]
  });

  browser.contextMenus.create({
    id: "biokhoj-lookup",
    title: "Lookup in BioKhoj",
    contexts: ["selection"]
  });

  browser.contextMenus.create({
    id: "biokhoj-save-link",
    title: "Save to BioKhoj reading list",
    contexts: ["link"],
    targetUrlPatterns: [
      "*://pubmed.ncbi.nlm.nih.gov/*",
      "*://doi.org/*",
      "*://www.biorxiv.org/*",
      "*://www.medrxiv.org/*",
      "*://www.ncbi.nlm.nih.gov/gene/*",
      "*://www.ncbi.nlm.nih.gov/clinvar/*",
      "*://www.nature.com/*",
      "*://www.science.org/*",
      "*://www.cell.com/*"
    ]
  });
});

// Open the sidebar. Firefox has no sidePanel API; it has sidebarAction, which
// only opens while handling a user action, so call it before the first await.
function openSidebar(tab) {
  browser.sidebarAction.open().catch(() => {});
}

browser.action.onClicked.addListener((tab) => {
  openSidebar(tab);
});

// ── PubMed Search ───────────────────────────────────────────────────

async function searchPubMed(query, maxResults = 5) {
  try {
    const searchUrl = `${PUBMED_BASE}/esearch.fcgi?db=pubmed&retmode=json&retmax=${maxResults}&sort=date&term=${encodeURIComponent(query)}`;
    const searchResp = await fetch(searchUrl);
    if (!searchResp.ok) return [];
    const searchData = await searchResp.json();
    const ids = searchData.esearchresult?.idlist || [];
    if (ids.length === 0) return [];

    await sleep(PUBMED_DELAY_MS);

    const summaryUrl = `${PUBMED_BASE}/esummary.fcgi?db=pubmed&retmode=json&id=${ids.join(",")}`;
    const summaryResp = await fetch(summaryUrl);
    if (!summaryResp.ok) return [];
    const summaryData = await summaryResp.json();
    const result = summaryData.result || {};

    return ids.map(id => {
      const doc = result[id];
      if (!doc) return null;
      return {
        pmid: id,
        title: plainText(doc.title) || "Untitled",
        journal: doc.fulljournalname || doc.source || "",
        date: doc.pubdate || doc.epubdate || "",
        authors: (doc.authors || []).map(a => a.name).slice(0, 3).join(", "),
        url: `https://pubmed.ncbi.nlm.nih.gov/${id}/`
      };
    }).filter(Boolean);
  } catch (e) {
    console.warn("BioKhoj: PubMed search failed:", e);
    return [];
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ── Signal Score ────────────────────────────────────────────────────
// Simple heuristic score based on journal prestige keywords and recency

function computeSignalScore(paper) {
  let score = 50;
  const title = (paper.title || "").toLowerCase();
  const journal = (paper.journal || "").toLowerCase();

  // High-impact journal boost
  const topJournals = ["nature", "science", "cell", "lancet", "nejm", "new england", "jama", "bmj", "pnas"];
  if (topJournals.some(j => journal.includes(j))) score += 20;

  // Mid-tier journal boost
  const midJournals = ["plos", "genome", "nucleic acids", "bioinformatics", "molecular", "cancer"];
  if (midJournals.some(j => journal.includes(j))) score += 10;

  // Recency boost (papers from this year)
  const thisYear = new Date().getFullYear().toString();
  if ((paper.date || "").includes(thisYear)) score += 10;

  // Title keyword boost
  const hotWords = ["crispr", "single-cell", "gwas", "novel", "therapeutic", "clinical trial", "phase", "breakthrough"];
  if (hotWords.some(w => title.includes(w))) score += 10;

  return Math.min(100, Math.max(0, score));
}

// ── Periodic Check ──────────────────────────────────────────────────

browser.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === ALARM_NAME) {
    await runCheckShared();
  }
});

// A check that is already running is shared, not started again. Adding the
// first entities from the sidebar fires a check per add; overlapping checks
// downloaded the same pages and overwrote each other's results.
//
// Firefox stops an idle background page after about 30 seconds, and Chrome its
// service worker; waiting on the network does not count as activity, but an
// extension API call does. A check can outlast that (bioRxiv pages are slow),
// and in Firefox it was stopped before saving anything, so a cheap API call
// keeps the page alive while the check runs.
const KEEPALIVE_MS = 20 * 1000;
let checkInFlight = null;
function runCheckShared() {
  if (!checkInFlight) {
    const keepAlive = setInterval(() => { browser.runtime.getPlatformInfo().catch(() => {}); }, KEEPALIVE_MS);
    checkInFlight = runCheck().finally(() => {
      clearInterval(keepAlive);
      checkInFlight = null;
    });
  }
  return checkInFlight;
}

async function runCheck() {
  const data = await browser.storage.local.get(["biokhoj_watchlist", "biokhoj_papers", "biokhoj_settings"]);
  const watchlist = data.biokhoj_watchlist || [];
  if (watchlist.length === 0) return;

  const toCheck = selectEntitiesToCheck(watchlist, CHECK_BATCH_SIZE);
  const existingPapers = data.biokhoj_papers || [];
  const existingPmids = new Set(existingPapers.map(p => p.pmid));
  const newPapers = [];
  const now = Date.now();

  // One bioRxiv download per check, shared by every entity below. It is slow,
  // so it runs while PubMed is searched.
  const biorxivDownload = fetchRecentBioRxiv(new Date(now)).catch(() => []); // bioRxiv is optional

  const pubmedByEntity = [];
  for (const entity of toCheck) {
    pubmedByEntity.push(await searchPubMed(entity.name, 5));
    await sleep(PUBMED_DELAY_MS);
  }
  const biorxivRecords = await biorxivDownload;

  for (const [i, entity] of toCheck.entries()) {
    const pubmedPapers = pubmedByEntity[i];
    const biorxivPapers = matchBioRxiv(biorxivRecords, entity.name, 3);

    const allPapers = [...pubmedPapers, ...biorxivPapers];

    for (const paper of allPapers) {
      const paperId = paper.pmid || paper.doi || null;
      if (!paperId || existingPmids.has(paperId)) continue;
      existingPmids.add(paperId);
      newPapers.push({
        ...paper,
        pmid: paperId,
        entity: entity.name,
        entityType: entity.type,
        signalScore: computeSignalScore(paper),
        read: false,
        fetchedAt: now
      });
    }

    // Update lastChecked on the original watchlist entry
    entity.lastChecked = now;
  }

  // Read storage again before writing: a check can take a minute or more, and
  // entities added or removed and papers marked read meanwhile must not be
  // overwritten with the copy read at the start.
  const current = await browser.storage.local.get(["biokhoj_watchlist", "biokhoj_papers"]);

  // Merge into watchlist (update lastChecked)
  const updatedWatchlist = (current.biokhoj_watchlist || []).map(w => {
    const checked = toCheck.find(t => t.name === w.name && t.type === w.type);
    return checked ? { ...w, lastChecked: checked.lastChecked } : w;
  });

  // Merge papers, cap at MAX_PAPERS
  const currentPapers = current.biokhoj_papers || [];
  const currentIds = new Set(currentPapers.map(p => p.pmid));
  const allPapers = [...newPapers.filter(p => !currentIds.has(p.pmid)), ...currentPapers].slice(0, MAX_PAPERS);

  await browser.storage.local.set({
    biokhoj_watchlist: updatedWatchlist,
    biokhoj_papers: allPapers
  });

  // Update badge
  const unreadCount = allPapers.filter(p => !p.read).length;
  updateBadge(unreadCount);

  // Notify for high-priority new papers
  if (newPapers.length > 0) {
    const highPriority = newPapers.filter(p => p.signalScore >= 70);
    if (highPriority.length > 0) {
      // Rich notification with top paper details
      const top = highPriority.sort((a, b) => (b.signalScore || 0) - (a.signalScore || 0))[0];
      const entities = [...new Set(highPriority.map(p => p.entity))];
      const entityText = entities.slice(0, 3).join(", ");
      const title = highPriority.length === 1
        ? `\u26A1${top.signalScore} — ${top.entity} in ${top.journal || "new paper"}`
        : `${highPriority.length} high-signal papers for ${entityText}`;
      const message = highPriority.length === 1
        ? top.title.slice(0, 100)
        : highPriority.slice(0, 3).map(p => `\u26A1${p.signalScore} ${p.title.slice(0, 50)}`).join("\n");
      browser.notifications.create("biokhoj-new-" + now, {
        type: "basic",
        iconUrl: "icons/icon128.png",
        title: title,
        message: message
      });
    }
  }

  // Also update citation counts for reading list papers
  await fetchCitationsForReadingList();
}

// Pick the watched entities to search this run. Oldest lastChecked goes first,
// so successive runs rotate through the whole watchlist; priority only breaks
// ties (for example among entities never checked). Sorting by priority first
// meant entities past the first batch were never checked.
function selectEntitiesToCheck(watchlist, limit) {
  return [...watchlist].sort((a, b) => {
    const tDiff = (a.lastChecked || 0) - (b.lastChecked || 0);
    if (tDiff !== 0) return tDiff;
    return (b.priority || 0) - (a.priority || 0);
  }).slice(0, limit);
}

// Download the recent bioRxiv window once. The details API pages by cursor
// (about 30 records a page, oldest first) and gives the window size in
// messages[0].total. A busy week runs to 50+ pages, so past the cap we take the
// newest pages: checks run every few hours, so those hold what is new. Single
// pages can take many seconds, so the rest are fetched a few at a time.
async function fetchRecentBioRxiv(end) {
  const start = new Date(end.getTime() - BIORXIV_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const fmt = d => d.toISOString().slice(0, 10);
  const base = `https://api.biorxiv.org/details/biorxiv/${fmt(start)}/${fmt(end)}`;
  const getPage = async (cursor) => {
    const resp = await fetch(`${base}/${cursor}/json`);
    if (!resp.ok) throw new Error("bioRxiv API error " + resp.status);
    return resp.json();
  };

  const first = await getPage(0);
  const records = [...(first.collection || [])];
  const pageSize = records.length;
  const total = Number(first.messages?.[0]?.total) || 0;
  if (pageSize === 0) return records;

  const cursors = [];
  for (let c = pageSize; c < total; c += pageSize) cursors.push(c);
  const wanted = cursors.slice(-(BIORXIV_MAX_PAGES - 1));
  for (let i = 0; i < wanted.length; i += BIORXIV_PARALLEL) {
    const pages = await Promise.allSettled(wanted.slice(i, i + BIORXIV_PARALLEL).map(getPage));
    // A failed page is skipped; the rest are kept in order
    for (const page of pages) {
      if (page.status === "fulfilled") records.push(...(page.value.collection || []));
    }
  }
  return records;
}

// Papers from the downloaded bioRxiv records that mention an entity in the
// title or abstract, newest first.
function matchBioRxiv(records, entityName, limit) {
  const query = (entityName || "").toLowerCase();
  if (!query) return [];
  const matches = [];
  for (let i = records.length - 1; i >= 0 && matches.length < limit; i--) {
    const p = records[i];
    if (!((p.title || "") + " " + (p.abstract || "")).toLowerCase().includes(query)) continue;
    matches.push({
      pmid: null,
      title: p.title || "Untitled",
      journal: "bioRxiv",
      date: p.date || "",
      authors: (p.authors || "").substring(0, 80),
      url: p.doi ? "https://doi.org/" + p.doi : "#",
      doi: p.doi || "",
      source: "biorxiv"
    });
  }
  return matches;
}

// ── Citation Tracker (OpenAlex) ─────────────────────────────────────

async function fetchCitationsForReadingList() {
  try {
    const data = await browser.storage.local.get(["biokhoj_reading_list", "biokhoj_citations"]);
    const readingList = data.biokhoj_reading_list || [];
    const citations = data.biokhoj_citations || {};
    const now = Date.now();

    // Only check papers that have a PMID and haven't been checked in 24h
    const toCheck = readingList.filter(p => {
      if (!p.pmid) return false;
      const entry = citations[p.pmid];
      if (entry && entry.lastChecked && (now - entry.lastChecked) < 24 * 60 * 60 * 1000) return false;
      return true;
    }).slice(0, 5); // max 5 per run to avoid rate limits

    for (const paper of toCheck) {
      try {
        // Try DOI first, fall back to PMID search
        let url = `https://api.openalex.org/works/pmid:${paper.pmid}`;
        const resp = await fetch(url, { headers: { "Accept": "application/json" } });
        if (resp.ok) {
          const work = await resp.json();
          const count = work.cited_by_count || 0;
          const entry = citations[paper.pmid] || { history: [] };
          entry.history.push({ count, date: now });
          // Keep last 12 data points
          if (entry.history.length > 12) entry.history = entry.history.slice(-12);
          entry.lastChecked = now;
          entry.currentCount = count;
          citations[paper.pmid] = entry;
        }
        await sleep(500); // rate limit courtesy
      } catch (e) {
        console.warn("BioKhoj: citation fetch failed for", paper.pmid, e);
      }
    }

    await browser.storage.local.set({ biokhoj_citations: citations });
  } catch (e) {
    console.warn("BioKhoj: citation tracker error:", e);
  }
}

function updateBadge(count) {
  browser.action.setBadgeText({ text: count > 0 ? String(count) : "" });
  browser.action.setBadgeBackgroundColor({
    color: count > 10 ? "#F4C430" : count > 0 ? "#7c3aed" : "#475569"
  });
}

// ── Context Menu ────────────────────────────────────────────────────

browser.contextMenus.onClicked.addListener(async (info, tab) => {
  // ── Lookup: show entity info in sidebar ──
  if (info.menuItemId === "biokhoj-lookup") {
    const text = (info.selectionText || "").trim();
    if (!text) return;
    const entity = classifyEntity(text);
    // Open sidebar first (must be in direct user gesture), then store data
    openSidebar(tab);
    browser.storage.session.set({ biokhoj_lookup: { term: entity.name, type: entity.type, ts: Date.now() } });
    return;
  }

  // ── Save link to reading list ──
  if (info.menuItemId === "biokhoj-save-link") {
    const url = info.linkUrl || "";
    if (!url) return;
    // Extract paper info from URL
    let pmid = null, title = url;
    const pubmedMatch = url.match(/pubmed\.ncbi\.nlm\.nih\.gov\/(\d+)/);
    if (pubmedMatch) pmid = pubmedMatch[1];
    const doiMatch = url.match(/doi\.org\/(.+)/);

    // Try to fetch metadata if it's a PubMed link
    if (pmid) {
      try {
        const papers = await searchPubMed(pmid, 1);
        if (papers.length > 0) {
          const paper = papers[0];
          const data = await browser.storage.local.get("biokhoj_papers");
          const existing = (data.biokhoj_papers || []);
          if (!existing.some(p => p.pmid === pmid)) {
            existing.unshift({
              ...paper,
              signalScore: computeSignalScore(paper),
              read: false,
              saved: true,
              savedAt: Date.now(),
              fetchedAt: Date.now()
            });
            await browser.storage.local.set({ biokhoj_papers: existing.slice(0, MAX_PAPERS) });
          }
          browser.notifications.create("biokhoj-saved-" + Date.now(), {
            type: "basic", iconUrl: "icons/icon128.png",
            title: "Saved to BioKhoj",
            message: paper.title.slice(0, 80)
          });
          notifySidebarRefresh();
          return;
        }
      } catch (e) { /* fall through */ }
    }

    // Fallback: save with URL as identifier
    browser.notifications.create("biokhoj-saved-" + Date.now(), {
      type: "basic", iconUrl: "icons/icon128.png",
      title: "BioKhoj",
      message: "Open BioKhoj to save this paper manually: " + url.slice(0, 60)
    });
    return;
  }

  // ── Watch selected text ──
  if (info.menuItemId !== "biokhoj-watch") return;

  const text = (info.selectionText || "").trim();
  if (!text) return;

  const entity = classifyEntity(text);
  if (!entity) return;

  // Open sidebar immediately (must be in direct user gesture context)
  openSidebar(tab);

  const data = await browser.storage.local.get("biokhoj_watchlist");
  const watchlist = data.biokhoj_watchlist || [];

  // Skip duplicates (case-insensitive, name only)
  if (watchlist.some(w => w.name.toLowerCase() === entity.name.toLowerCase())) {
    browser.notifications.create("biokhoj-dup-" + Date.now(), {
      type: "basic",
      iconUrl: "icons/icon128.png",
      title: "BioKhoj",
      message: `${entity.name} is already on your watchlist.`
    });
    return;
  }

  watchlist.push({
    name: entity.name,
    type: entity.type,
    priority: 5,
    addedAt: Date.now(),
    lastChecked: 0
  });

  await browser.storage.local.set({ biokhoj_watchlist: watchlist });

  browser.notifications.create("biokhoj-add-" + Date.now(), {
    type: "basic",
    iconUrl: "icons/icon128.png",
    title: "BioKhoj",
    message: `Now watching ${entity.name} (${entity.type})`
  });

  // Notify any open sidebar/popup to refresh
  notifySidebarRefresh();
});

// Broadcast refresh to all extension views (sidebar, popup)
function notifySidebarRefresh() {
  browser.runtime.sendMessage({ type: "watchlist-updated" }).catch(() => {});
}

// ── Message Handlers ────────────────────────────────────────────────

browser.runtime.onMessage.addListener((msg, sender, sendResponse) => {

  if (msg.type === "clear-papers") {
    // Clear all or selected papers by pmid list
    browser.storage.local.get("biokhoj_papers", (data) => {
      let papers = data.biokhoj_papers || [];
      if (msg.pmids && msg.pmids.length > 0) {
        const toRemove = new Set(msg.pmids);
        papers = papers.filter(p => !toRemove.has(p.pmid));
      } else {
        papers = [];
      }
      browser.storage.local.set({ biokhoj_papers: papers }, () => {
        updateBadge(papers.filter(p => !p.read).length);
        sendResponse({ ok: true, remaining: papers.length });
      });
    });
    return true;
  }

  if (msg.type === "get-watchlist") {
    browser.storage.local.get("biokhoj_watchlist", (data) => {
      sendResponse({ watchlist: data.biokhoj_watchlist || [] });
    });
    return true;
  }

  if (msg.type === "add-watch") {
    browser.storage.local.get("biokhoj_watchlist", (data) => {
      const watchlist = data.biokhoj_watchlist || [];
      const entity = msg.entity;
      if (!entity || !entity.name) { sendResponse({ ok: false }); return; }

      // Skip duplicates (case-insensitive, name only — type may vary)
      if (watchlist.some(w => w.name.toLowerCase() === entity.name.toLowerCase())) {
        sendResponse({ ok: false, reason: "duplicate" });
        return;
      }

      watchlist.push({
        name: entity.name,
        type: entity.type,
        priority: entity.priority || 5,
        addedAt: Date.now(),
        lastChecked: 0
      });

      browser.storage.local.set({ biokhoj_watchlist: watchlist }, () => {
        notifySidebarRefresh();
        sendResponse({ ok: true, watchlist });
      });
    });
    return true;
  }

  if (msg.type === "remove-watch") {
    browser.storage.local.get("biokhoj_watchlist", (data) => {
      const removeName = (msg.name || "").toLowerCase();
      const watchlist = (data.biokhoj_watchlist || []).filter(
        w => w.name.toLowerCase() !== removeName
      );
      browser.storage.local.set({ biokhoj_watchlist: watchlist }, () => {
        notifySidebarRefresh();
        sendResponse({ ok: true, watchlist });
      });
    });
    return true;
  }

  if (msg.type === "get-new-papers") {
    browser.storage.local.get("biokhoj_papers", (data) => {
      const papers = data.biokhoj_papers || [];
      const since = msg.since || 0;
      const filtered = since > 0 ? papers.filter(p => p.fetchedAt > since) : papers;
      sendResponse({ papers: filtered });
    });
    return true;
  }

  if (msg.type === "get-paper-count") {
    browser.storage.local.get("biokhoj_papers", (data) => {
      const papers = data.biokhoj_papers || [];
      const unread = papers.filter(p => !p.read).length;
      sendResponse({ total: papers.length, unread });
    });
    return true;
  }

  if (msg.type === "mark-read") {
    browser.storage.local.get("biokhoj_papers", (data) => {
      const papers = (data.biokhoj_papers || []).map(p => {
        if (p.pmid === msg.pmid) return { ...p, read: msg.read !== undefined ? msg.read : !p.read };
        return p;
      });
      browser.storage.local.set({ biokhoj_papers: papers }, () => {
        const unread = papers.filter(p => !p.read).length;
        updateBadge(unread);
        sendResponse({ ok: true });
      });
    });
    return true;
  }

  if (msg.type === "check-now") {
    runCheckShared().then(() => {
      sendResponse({ ok: true });
    }).catch((e) => {
      sendResponse({ ok: false, error: e.message });
    });
    return true;
  }

  if (msg.type === "get-citations") {
    browser.storage.local.get("biokhoj_citations", (data) => {
      sendResponse({ citations: data.biokhoj_citations || {} });
    });
    return true;
  }

  if (msg.type === "refresh-citations") {
    fetchCitationsForReadingList().then(() => {
      browser.storage.local.get("biokhoj_citations", (data) => {
        sendResponse({ ok: true, citations: data.biokhoj_citations || {} });
      });
    }).catch((e) => {
      sendResponse({ ok: false, error: e.message });
    });
    return true;
  }

  if (msg.type === "open-pwa") {
    browser.tabs.create({ url: "https://biolang.dev/biokhoj/" });
    sendResponse({ ok: true });
    return true;
  }

  // ── Discover: bioRxiv Trending ──────────────────────────────────
  if (msg.type === "discover-trending") {
    fetchAllTrending(msg.force).then(results => {
      sendResponse({ results });
    }).catch(e => {
      sendResponse({ results: {}, error: e.message });
    });
    return true;
  }

  // ── Discover: Unified Database Search ───────────────────────────
  if (msg.type === "discover-search") {
    runUnifiedSearch(msg.query).then(results => {
      sendResponse({ results });
    }).catch(e => {
      sendResponse({ results: null, error: e.message });
    });
    return true;
  }
});

// ── Discover: bioRxiv Trending (cached 6h) ──────────────────────────

let _trendingCache = null;
let _trendingCacheTime = 0;
const TRENDING_CACHE_TTL = 6 * 60 * 60 * 1000; // 6 hours

async function fetchTrendingBioRxiv(force) {
  const now = Date.now();
  if (!force && _trendingCache && (now - _trendingCacheTime) < TRENDING_CACHE_TTL) {
    return _trendingCache;
  }
  // Also check browser.storage cache
  if (!force) {
    try {
      const stored = await browser.storage.local.get("biokhoj_trending");
      if (stored.biokhoj_trending && stored.biokhoj_trending.papers &&
          (now - (stored.biokhoj_trending.ts || 0)) < TRENDING_CACHE_TTL) {
        _trendingCache = stored.biokhoj_trending.papers;
        _trendingCacheTime = stored.biokhoj_trending.ts;
        return _trendingCache;
      }
    } catch (e) { /* proceed to fetch */ }
  }

  // Compute date range: last 7 days
  const end = new Date();
  const start = new Date(end.getTime() - 7 * 24 * 60 * 60 * 1000);
  const fmt = d => d.toISOString().slice(0, 10);
  // The last path part is the response format, not a count; the API returns
  // about 30 records a page, so the list is trimmed below.
  const url = `https://api.biorxiv.org/details/biorxiv/${fmt(start)}/${fmt(end)}/0/json`;

  try {
    const resp = await fetch(url);
    if (!resp.ok) throw new Error("bioRxiv API error " + resp.status);
    const data = await resp.json();
    const collection = (data.collection || []).slice(0, 15);
    const papers = collection.map(p => ({
      title: p.title || "Untitled",
      category: p.category || "biology",
      date: p.date || "",
      doi: p.doi || "",
      authors: p.authors || ""
    }));
    _trendingCache = papers;
    _trendingCacheTime = now;
    await browser.storage.local.set({ biokhoj_trending: { papers, ts: now } });
    return papers;
  } catch (e) {
    console.warn("BioKhoj: bioRxiv trending fetch failed:", e);
    throw e;
  }
}

// ── Fetch medRxiv trending ──────────────────────────────────────────

async function fetchTrendingMedRxiv() {
  const end = new Date();
  const start = new Date(end.getTime() - 7 * 24 * 60 * 60 * 1000);
  const fmt = d => d.toISOString().slice(0, 10);
  const url = `https://api.biorxiv.org/details/medrxiv/${fmt(start)}/${fmt(end)}/0/json`;
  try {
    const resp = await fetch(url);
    if (!resp.ok) return [];
    const data = await resp.json();
    return (data.collection || []).slice(0, 10).map(p => ({
      title: p.title || "Untitled",
      category: p.category || "clinical",
      date: p.date || "",
      doi: p.doi || "",
      authors: p.authors || "",
      source: "medRxiv"
    }));
  } catch (e) { return []; }
}

// ── Fetch PubMed trending (most recent high-impact) ────────────────

async function fetchTrendingPubMed() {
  try {
    const searchResp = await fetch("https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&retmode=json&retmax=10&sort=relevance&term=genomics+OR+bioinformatics+OR+CRISPR+OR+cancer+genomics&datetype=pdat&reldate=7");
    if (!searchResp.ok) return [];
    const searchData = await searchResp.json();
    const ids = searchData.esearchresult && searchData.esearchresult.idlist;
    if (!ids || ids.length === 0) return [];

    await new Promise(r => setTimeout(r, 350));
    const summResp = await fetch("https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&retmode=json&id=" + ids.join(","));
    if (!summResp.ok) return [];
    const summData = await summResp.json();
    const result = summData.result || {};

    return ids.map(id => {
      const a = result[id];
      if (!a) return null;
      return {
        title: (a.title || "").replace(/<\/?[^>]+>/g, ""),
        category: a.fulljournalname || a.source || "",
        date: (a.pubdate || "").split(" ")[0] || "",
        doi: "",
        authors: (a.authors || []).slice(0, 2).map(au => au.name).join(", "),
        source: "PubMed",
        pmid: id
      };
    }).filter(Boolean);
  } catch (e) { return []; }
}

// ── Fetch from EuropePMC (open access preprints & papers) ──────────

async function fetchTrendingEuropePMC() {
  try {
    const resp = await fetch("https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=genomics+OR+bioinformatics&format=json&pageSize=10&sort=DATE_PUBLISHED+desc");
    if (!resp.ok) return [];
    const data = await resp.json();
    return (data.resultList && data.resultList.result || []).map(p => ({
      title: p.title || "Untitled",
      category: p.journalTitle || p.source || "",
      date: p.firstPublicationDate || "",
      doi: p.doi || "",
      authors: (p.authorString || "").substring(0, 60),
      source: "Europe PMC"
    }));
  } catch (e) { return []; }
}

// ── Fetch all trending sources ─────────────────────────────────────

let _allTrendingCache = null;
let _allTrendingCacheTime = 0;

async function fetchAllTrending(force) {
  const now = Date.now();
  if (!force && _allTrendingCache && (now - _allTrendingCacheTime) < TRENDING_CACHE_TTL) {
    return _allTrendingCache;
  }
  if (!force) {
    try {
      const stored = await browser.storage.local.get("biokhoj_all_trending");
      if (stored.biokhoj_all_trending && (now - (stored.biokhoj_all_trending.ts || 0)) < TRENDING_CACHE_TTL) {
        _allTrendingCache = stored.biokhoj_all_trending.results;
        _allTrendingCacheTime = stored.biokhoj_all_trending.ts;
        return _allTrendingCache;
      }
    } catch (e) {}
  }

  const [biorxiv, medrxiv, pubmed, europepmc] = await Promise.allSettled([
    fetchTrendingBioRxiv(true),
    fetchTrendingMedRxiv(),
    fetchTrendingPubMed(),
    fetchTrendingEuropePMC()
  ]);

  const results = {
    bioRxiv: (biorxiv.status === "fulfilled" ? biorxiv.value : []).map(p => ({ ...p, source: "bioRxiv" })),
    medRxiv: medrxiv.status === "fulfilled" ? medrxiv.value : [],
    PubMed: pubmed.status === "fulfilled" ? pubmed.value : [],
    "Europe PMC": europepmc.status === "fulfilled" ? europepmc.value : []
  };

  _allTrendingCache = results;
  _allTrendingCacheTime = now;
  await browser.storage.local.set({ biokhoj_all_trending: { results, ts: now } });
  return results;
}

// ── Discover: Unified Database Search ───────────────────────────────

async function runUnifiedSearch(query) {
  if (!query || !query.trim()) return {};
  const q = query.trim();
  const results = {};

  // Run all searches in parallel, with NCBI calls staggered by 350ms
  const [pubmedRes, clinTrialsRes, uniprotRes] = await Promise.allSettled([
    searchNCBISequential(q),
    searchClinicalTrials(q),
    searchUniProt(q)
  ]);

  // NCBI results (sequential within, but parallel with others)
  if (pubmedRes.status === "fulfilled" && pubmedRes.value) {
    Object.assign(results, pubmedRes.value);
  }
  if (clinTrialsRes.status === "fulfilled") results.clinicaltrials = clinTrialsRes.value || [];
  if (uniprotRes.status === "fulfilled") results.uniprot = uniprotRes.value || [];

  return results;
}

// NCBI databases share rate limit — query them sequentially with 350ms gaps
async function searchNCBISequential(query) {
  const results = {};
  const enc = encodeURIComponent(query);

  // PubMed (top 3)
  try {
    const sr = await fetch(`${PUBMED_BASE}/esearch.fcgi?db=pubmed&retmode=json&retmax=3&sort=date&term=${enc}`);
    if (sr.ok) {
      const sd = await sr.json();
      const ids = sd.esearchresult?.idlist || [];
      if (ids.length > 0) {
        await sleep(PUBMED_DELAY_MS);
        const smr = await fetch(`${PUBMED_BASE}/esummary.fcgi?db=pubmed&retmode=json&id=${ids.join(",")}`);
        if (smr.ok) {
          const smd = await smr.json();
          const r = smd.result || {};
          results.pubmed = ids.map(id => {
            const doc = r[id];
            if (!doc) return null;
            return {
              title: plainText(doc.title) || "Untitled",
              subtitle: `${doc.fulljournalname || doc.source || ""} - ${doc.pubdate || ""}`,
              url: `https://pubmed.ncbi.nlm.nih.gov/${id}/`,
              watchName: query
            };
          }).filter(Boolean);
        }
      }
    }
  } catch (e) { console.warn("BioKhoj discover: PubMed error", e); }

  await sleep(PUBMED_DELAY_MS);

  // NCBI Gene (top 2)
  try {
    const sr = await fetch(`${PUBMED_BASE}/esearch.fcgi?db=gene&retmode=json&retmax=2&term=${enc}`);
    if (sr.ok) {
      const sd = await sr.json();
      const ids = sd.esearchresult?.idlist || [];
      if (ids.length > 0) {
        await sleep(PUBMED_DELAY_MS);
        const smr = await fetch(`${PUBMED_BASE}/esummary.fcgi?db=gene&retmode=json&id=${ids.join(",")}`);
        if (smr.ok) {
          const smd = await smr.json();
          const r = smd.result || {};
          results.gene = ids.map(id => {
            const doc = r[id];
            if (!doc) return null;
            return {
              title: doc.name || doc.nomenclaturesymbol || "Unknown",
              subtitle: `${doc.description || doc.nomenclaturename || ""} - ${doc.organism?.scientificname || ""}`,
              url: `https://www.ncbi.nlm.nih.gov/gene/${id}`,
              watchName: doc.nomenclaturesymbol || doc.name || query
            };
          }).filter(Boolean);
        }
      }
    }
  } catch (e) { console.warn("BioKhoj discover: Gene error", e); }

  await sleep(PUBMED_DELAY_MS);

  // ClinVar (top 2)
  try {
    const sr = await fetch(`${PUBMED_BASE}/esearch.fcgi?db=clinvar&retmode=json&retmax=2&term=${enc}`);
    if (sr.ok) {
      const sd = await sr.json();
      const ids = sd.esearchresult?.idlist || [];
      if (ids.length > 0) {
        await sleep(PUBMED_DELAY_MS);
        const smr = await fetch(`${PUBMED_BASE}/esummary.fcgi?db=clinvar&retmode=json&id=${ids.join(",")}`);
        if (smr.ok) {
          const smd = await smr.json();
          const r = smd.result || {};
          results.clinvar = ids.map(id => {
            const doc = r[id];
            if (!doc) return null;
            const sig = doc.clinical_significance?.description || doc.germline_classification?.description || "";
            return {
              title: plainText(doc.title) || doc.variation_set?.[0]?.variation_name || "Variant",
              subtitle: sig ? `Clinical significance: ${sig}` : "",
              url: `https://www.ncbi.nlm.nih.gov/clinvar/variation/${id}/`,
              watchName: query
            };
          }).filter(Boolean);
        }
      }
    }
  } catch (e) { console.warn("BioKhoj discover: ClinVar error", e); }

  return results;
}

async function searchClinicalTrials(query) {
  try {
    const url = `https://clinicaltrials.gov/api/v2/studies?query.term=${encodeURIComponent(query)}&pageSize=2`;
    const resp = await fetch(url);
    if (!resp.ok) return [];
    const data = await resp.json();
    const studies = data.studies || [];
    return studies.map(s => {
      const proto = s.protocolSection || {};
      const id = proto.identificationModule || {};
      const status = proto.statusModule || {};
      const design = proto.designModule || {};
      const nctId = id.nctId || "";
      const phases = design.phases ? design.phases.join(", ") : "";
      return {
        title: id.briefTitle || id.officialTitle || "Untitled",
        subtitle: [status.overallStatus, phases].filter(Boolean).join(" - "),
        url: nctId ? `https://clinicaltrials.gov/study/${nctId}` : "",
        watchName: query
      };
    });
  } catch (e) {
    console.warn("BioKhoj discover: ClinicalTrials error", e);
    return [];
  }
}

async function searchUniProt(query) {
  try {
    const url = `https://rest.uniprot.org/uniprotkb/search?query=${encodeURIComponent(query)}&size=2&format=json`;
    const resp = await fetch(url);
    if (!resp.ok) return [];
    const data = await resp.json();
    const entries = data.results || [];
    return entries.map(e => {
      const recName = e.proteinDescription?.recommendedName?.fullName?.value || "";
      const org = e.organism?.scientificName || "";
      return {
        title: e.uniProtkbId || e.primaryAccession || "Unknown",
        subtitle: [recName, org].filter(Boolean).join(" - "),
        url: `https://www.uniprot.org/uniprotkb/${e.primaryAccession || ""}`,
        watchName: e.uniProtkbId || query
      };
    });
  } catch (e) {
    console.warn("BioKhoj discover: UniProt error", e);
    return [];
  }
}
