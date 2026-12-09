// The bank's rules: matching titles, bulk-adding new ones, and queueing Yes/No questions.
import { norm, similarity, normStatus, uid, nowIso, faviconFor, kindOf, KINDS, kindFromHost } from "./util.js";

const MAYBE_THRESHOLD = 0.82;
const SURE_THRESHOLD = 0.93; // while reading, near-identical names ("Omniscient Reader" / "Omniscient Readers") save without asking

export function emptyState() {
  return { series: [], sources: [], review: [], history: [], meta: { statuses: [], layouts: {}, columnMaps: {}, titleFixes: {} } };
}

function titleKeys(s) {
  return [s.title, ...(s.altTitles || [])].map(norm).filter(Boolean);
}

// Finds the bank entry an incoming item belongs to.
// pool limits fuzzy ("maybe") matching to entries that existed before this import.
// A novel and its comic adaptation share a name but are different entries: types never match across.
const sameKind = (s, item) => !item.kind || kindOf(s) === item.kind;

export function findMatch(state, item, pool = state.series, { sure = false } = {}) {
  for (const k of ["anilistId", "malId", "muId"]) {
    if (!item[k]) continue;
    const hit = state.series.find(s => s[k] && String(s[k]) === String(item[k]));
    if (hit) return { type: "exact", series: hit };
  }
  const keys = [item.title, ...(item.altTitles || [])].map(norm).filter(Boolean);
  const exact = state.series.find(s => sameKind(s, item) && titleKeys(s).some(k => keys.includes(k)));
  if (exact) return { type: "exact", series: exact };

  let best = null, bestScore = 0;
  for (const s of pool) {
    if (!sameKind(s, item)) continue;
    if ((s.notSame || []).includes(norm(item.title))) continue;
    for (const t of [s.title, ...(s.altTitles || [])]) {
      const sc = similarity(t, item.title);
      if (sc > bestScore) { bestScore = sc; best = s; }
    }
  }
  if (sure && best && bestScore >= SURE_THRESHOLD) return { type: "exact", series: best, score: bestScore };
  if (best && bestScore >= MAYBE_THRESHOLD) return { type: "maybe", series: best, score: bestScore };
  return { type: "none" };
}

export function ensureSource(state, host, patch = {}) {
  if (!host) return null;
  let src = state.sources.find(x => x.host === host);
  if (!src) {
    src = { host, name: host, icon: faviconFor(host), tracking: true, status: "Working", kind: kindFromHost(host),
            addedAt: nowIso(), lastImport: "", lastRead: "", lastChecked: "" };
    state.sources.push(src);
  }
  Object.assign(src, patch);
  return src;
}

function attachSource(series, host, url, chapter) {
  if (!host) return;
  series.sources = series.sources || [];
  let s = series.sources.find(x => x.host === host);
  if (!s) { s = { host, url: "", chapter: null, lastRead: "" }; series.sources.push(s); }
  if (url) s.url = url;
  if (chapter != null && !Number.isNaN(chapter)) s.chapter = chapter;
}

// Copies IDs, cover and alternate names that the bank doesn't have yet. Never asks.
function fillGaps(series, item) {
  for (const k of ["anilistId", "malId", "muId"]) if (item[k] && !series[k]) series[k] = String(item[k]);
  if (item.cover && !series.cover) series.cover = item.cover;
  const keys = titleKeys(series);
  for (const t of [item.title, ...(item.altTitles || [])]) {
    if (t && !keys.includes(norm(t))) { series.altTitles = [...(series.altTitles || []), t]; keys.push(norm(t)); }
  }
  if (item.total && (!series.total || item.total > series.total)) series.total = item.total;
}

function newSeries(item, host) {
  const t = nowIso();
  const s = {
    id: uid(), title: item.title.trim(), altTitles: (item.altTitles || []).filter(a => norm(a) !== norm(item.title)),
    status: normStatus(item.status) || "Reading",
    progress: item.progress ?? 0, total: item.total || null, cover: item.cover || "",
    anilistId: item.anilistId ? String(item.anilistId) : "", malId: item.malId ? String(item.malId) : "",
    muId: item.muId ? String(item.muId) : "", kind: KINDS.includes(item.kind) ? item.kind : "Manga", format: item.format || "",
    sources: [], addedAt: t, updatedAt: t, lastReadAt: item.lastReadAt || "", notes: "", notSame: []
  };
  attachSource(s, host, item.url, item.progress);
  return s;
}

// What would change if this item replaced the bank entry. null = nothing to ask.
export function diffFor(series, item) {
  const out = {};
  if (item.progress != null && Number(item.progress) !== Number(series.progress || 0)) {
    out.progress = { from: series.progress || 0, to: item.progress };
  }
  const st = normStatus(item.status);
  if (st && st !== series.status) out.status = { from: series.status, to: st };
  if (!Object.keys(out).length) return null;
  if (item.total && item.total !== series.total) out.total = { from: series.total, to: item.total };
  const flags = [];
  if (out.progress && out.progress.to < out.progress.from) {
    flags.push("lower");
    const drop = out.progress.from - out.progress.to;
    if (drop > 10 && out.progress.to < out.progress.from * 0.6) flags.push("numbering");
  }
  out.flags = flags;
  return out;
}

export function queueReview(state, review) {
  // One open question per series and kind: a newer one replaces the older one.
  state.review = state.review.filter(r => !(r.seriesId === review.seriesId && r.kind === review.kind && norm(r.incoming.title) === norm(review.incoming.title)));
  state.review.push({ id: uid(), createdAt: nowIso(), ...review });
}

// Bulk import from a list. New titles go straight in; changes become Yes/No questions.
export function mergeImport(state, items, host) {
  const summary = { added: 0, unchanged: 0, toReview: 0, maybeSame: 0, skipped: 0, total: items.length };
  const pool = [...state.series];
  const src = ensureSource(state, host, { lastImport: nowIso() });
  const siteKind = src?.kind || kindFromHost(host) || "";

  for (const raw of items) {
    if (!raw || !raw.title || !String(raw.title).trim()) { summary.skipped++; continue; }
    const item = { ...raw, title: String(raw.title).trim() };
    if (!KINDS.includes(item.kind)) item.kind = siteKind;
    const m = findMatch(state, item, pool);

    if (m.type === "none") {
      state.series.push(newSeries(item, host));
      summary.added++;
      continue;
    }
    if (m.type === "maybe") {
      queueReview(state, { kind: "match", seriesId: m.series.id, host, incoming: item, score: Math.round(m.score * 100) });
      summary.maybeSame++;
      continue;
    }
    const s = m.series;
    fillGaps(s, item);
    attachSource(s, host, item.url, item.progress);
    const d = diffFor(s, item);
    if (!d) { summary.unchanged++; continue; }
    queueReview(state, { kind: "update", seriesId: s.id, host, incoming: item, diff: d });
    summary.toReview++;
  }
  return summary;
}

// A chapter you just read on a site. Applied automatically; never lowers progress.
// Titles already in your bank update on ANY site. New titles are only added on sites set to "add new series".
export function applyRead(state, ev) {
  const src = state.sources.find(x => x.host === ev.host);
  if (src?.blocked) return "ignored";
  const allowNew = !!src?.tracking;
  const item = { title: ev.title, progress: ev.chapter, url: ev.url, cover: ev.cover || "", kind: ev.kind || src?.kind || kindFromHost(ev.host) || "" };
  const m = findMatch(state, item, state.series, { sure: true });
  const r = applyReadInner(state, ev, src, allowNew, item, m);
  const sid = r === "ignored" ? "" : (m.series?.id || state.series.find(x => titleKeys(x).includes(norm(ev.title)))?.id || "");
  logHistory(state, ev, r === "ignored" ? "not saved" : r === "asked" ? "asked" : r === "added" ? "added" : "saved", sid);
  return r;
}

function applyReadInner(state, ev, src, allowNew, item, m) {
  if (m.type === "none" && !allowNew) return "ignored";
  ensureSource(state, ev.host, { lastRead: nowIso(), status: "Working", ...(src ? {} : { tracking: false }) });

  if (m.type === "maybe") {
    queueReview(state, { kind: "match", seriesId: m.series.id, host: ev.host, incoming: { ...item, status: "Reading" }, score: Math.round(m.score * 100) });
    return "asked";
  }
  if (m.type === "none") {
    const s = newSeries({ ...item, status: "Reading", lastReadAt: nowIso() }, ev.host);
    s.sources[0].lastRead = nowIso();
    state.series.push(s);
    return "added";
  }
  const s = m.series;
  fillGaps(s, item);
  attachSource(s, ev.host, ev.url, ev.chapter);
  const so = s.sources.find(x => x.host === ev.host);
  if (so) so.lastRead = nowIso();
  s.lastReadAt = nowIso();
  let changed = "seen";
  if (ev.chapter > (s.progress || 0)) {
    s.progress = ev.chapter;
    if (s.total && s.progress > s.total) s.total = s.progress;
    s.updatedAt = nowIso();
    changed = "updated";
  }
  if (["Plan to Read", "On Hold", "Dropped"].includes(s.status)) { s.status = "Reading"; s.updatedAt = nowIso(); changed = "updated"; }
  return changed;
}

// Answering a Yes/No question.
export function resolveReview(state, reviewId, yes) {
  const r = state.review.find(x => x.id === reviewId);
  if (!r) return;
  state.review = state.review.filter(x => x.id !== reviewId);
  const s = state.series.find(x => x.id === r.seriesId);

  if (r.kind === "update") {
    if (!yes || !s) return;
    const it = r.incoming;
    if (it.progress != null) s.progress = it.progress;
    const st = normStatus(it.status);
    if (st) s.status = st;
    if (it.total) s.total = it.total;
    s.updatedAt = nowIso();
    return;
  }

  if (r.kind === "duplicate") {
    const o = state.series.find(x => x.id === r.otherId);
    if (!s || !o) return;
    if (yes) mergeSeries(state, s.id, o.id);
    else {
      s.notSameIds = [...new Set([...(s.notSameIds || []), o.id])];
      o.notSameIds = [...new Set([...(o.notSameIds || []), s.id])];
    }
    return;
  }

  if (r.kind === "match") {
    if (!s) { state.series.push(newSeries(r.incoming, r.host)); return; }
    if (yes) {
      fillGaps(s, r.incoming);
      attachSource(s, r.host, r.incoming.url, r.incoming.progress);
      const d = diffFor(s, r.incoming);
      if (d) queueReview(state, { kind: "update", seriesId: s.id, host: r.host, incoming: r.incoming, diff: d });
    } else {
      s.notSame = [...(s.notSame || []), norm(r.incoming.title)];
      state.series.push(newSeries(r.incoming, r.host));
    }
  }
}

// Combines two entries for the same series (different translated names) into one.
// Keeps the higher chapter, every source and every name.
export function mergeSeries(state, aId, bId) {
  const a = state.series.find(x => x.id === aId), b = state.series.find(x => x.id === bId);
  if (!a || !b || a === b) return null;
  // keep the entry you're further along in (or the older one on a tie)
  const [keep, gone] = (b.progress || 0) > (a.progress || 0) || ((b.progress || 0) === (a.progress || 0) && Date.parse(b.addedAt) < Date.parse(a.addedAt)) ? [b, a] : [a, b];
  const names = [keep.title, ...(keep.altTitles || []), gone.title, ...(gone.altTitles || [])];
  const seen = new Set([norm(keep.title)]);
  keep.altTitles = names.slice(1).filter(t => t && !seen.has(norm(t)) && seen.add(norm(t)));
  if ((gone.progress || 0) > (keep.progress || 0)) keep.progress = gone.progress;
  if (gone.total && (!keep.total || gone.total > keep.total)) keep.total = gone.total;
  if (keep.status === "Plan to Read" && gone.status && gone.status !== "Plan to Read") keep.status = gone.status;
  for (const k of ["anilistId", "malId", "muId", "cover"]) if (!keep[k] && gone[k]) keep[k] = gone[k];
  for (const src of gone.sources || []) {
    const mine = (keep.sources || []).find(x => x.host === src.host);
    if (!mine) keep.sources = [...(keep.sources || []), src];
    else if ((src.chapter || 0) > (mine.chapter || 0)) Object.assign(mine, src);
  }
  if (gone.notes) keep.notes = [keep.notes, gone.notes].filter(Boolean).join("\n");
  keep.addedAt = [keep.addedAt, gone.addedAt].filter(Boolean).sort()[0] || keep.addedAt;
  keep.lastReadAt = [keep.lastReadAt, gone.lastReadAt].filter(Boolean).sort().pop() || "";
  keep.notSame = [...new Set([...(keep.notSame || []), ...(gone.notSame || [])])];
  keep.updatedAt = nowIso();
  state.series = state.series.filter(x => x !== gone);
  state.review = state.review
    .map(r => ({ ...r, seriesId: r.seriesId === gone.id ? keep.id : r.seriesId, otherId: r.otherId === gone.id ? keep.id : r.otherId }))
    .filter(r => !(r.kind === "duplicate" && r.seriesId === r.otherId));
  return keep.id;
}

// Finds entries that are the same series: same tracker ID, or one's name is listed among the other's names.
// Queues one "Merge?" question per pair. Returns how many new questions were added.
export function findDuplicates(state) {
  const pairs = new Map();
  const add = (a, b, why) => {
    if (a.id === b.id || (a.notSameIds || []).includes(b.id) || (b.notSameIds || []).includes(a.id)) return;
    if (kindOf(a) !== kindOf(b)) return;
    const key = [a.id, b.id].sort().join("|");
    if (!pairs.has(key)) pairs.set(key, { a, b, why });
  };
  for (const k of ["anilistId", "muId", "malId"]) {
    const by = new Map();
    for (const s of state.series) if (s[k]) { const v = String(s[k]); by.set(v, [...(by.get(v) || []), s]); }
    for (const group of by.values()) for (let i = 1; i < group.length; i++) add(group[0], group[i], k);
  }
  const byName = new Map();
  for (const s of state.series) for (const n of titleKeys(s)) byName.set(n, [...(byName.get(n) || []), s]);
  for (const group of byName.values()) for (let i = 1; i < group.length; i++) add(group[0], group[i], "name");
  let n = 0;
  for (const { a, b, why } of pairs.values()) {
    const open = state.review.some(r => r.kind === "duplicate" && [r.seriesId, r.otherId].sort().join("|") === [a.id, b.id].sort().join("|"));
    if (open) continue;
    state.review.push({ id: uid(), createdAt: nowIso(), kind: "duplicate", seriesId: a.id, otherId: b.id, host: "", why, incoming: { title: b.title } });
    n++;
  }
  return n;
}

// ---------------- reading history ----------------
const HISTORY_MAX = 1500;
export function logHistory(state, ev, result, seriesId) {
  state.history = state.history || [];
  const recent = state.history[state.history.length - 1];
  if (recent && recent.host === ev.host && norm(recent.title) === norm(ev.title) && recent.chapter === ev.chapter &&
      Date.now() - Date.parse(recent.at) < 30 * 60 * 1000) {
    Object.assign(recent, { at: nowIso(), result, seriesId: seriesId || recent.seriesId, url: ev.url || recent.url });
    return;
  }
  state.history.push({ id: uid(), at: nowIso(), host: ev.host, title: ev.title, chapter: ev.chapter, url: ev.url || "",
    cover: ev.cover || "", result, seriesId: seriesId || "", seriesKey: ev.seriesKey || "" });
  if (state.history.length > HISTORY_MAX) state.history = state.history.slice(-HISTORY_MAX);
}

// "Add to bank" from the history list.
export function addFromHistory(state, entryId, status = "Reading") {
  const h = (state.history || []).find(x => x.id === entryId);
  if (!h) return null;
  // use the furthest chapter you reached for this title on that site
  const same = state.history.filter(e => e.host === h.host && norm(e.title) === norm(h.title));
  const best = same.reduce((a, b) => ((b.chapter || 0) > (a.chapter || 0) ? b : a), h);
  const summary = mergeImport(state, [{ title: h.title, progress: best.chapter, url: best.url, cover: h.cover, status }], h.host);
  const s = state.series.find(x => titleKeys(x).includes(norm(h.title)));
  for (const e of state.history) if (e.host === h.host && norm(e.title) === norm(h.title)) {
    if (s) e.seriesId = s.id;
    if (e.result === "not saved") e.result = "added";
  }
  return summary;
}

// "Fix name": correct a title a site reported wrongly. Remembered for that series on that site.
export function renameInHistory(state, entryId, newTitle) {
  const h = (state.history || []).find(x => x.id === entryId);
  newTitle = String(newTitle || "").trim();
  if (!h || !newTitle) return;
  const old = h.title;
  for (const e of state.history) {
    if (e.host === h.host && ((h.seriesKey && e.seriesKey === h.seriesKey) || (!h.seriesKey && norm(e.title) === norm(old)))) {
      e.title = newTitle;
      // If it had been filed under the wrong entry (e.g. "Manga"), unlink it so it can be added under its real name.
      const s = state.series.find(x => x.id === e.seriesId);
      if (s && !titleKeys(s).includes(norm(newTitle))) { e.seriesId = ""; e.result = "not saved"; }
    }
  }
  // If the corrected name is already in your bank, link these reads to it and bring its chapter up to date.
  const m = findMatch(state, { title: newTitle });
  if (m.type === "exact") {
    for (const e of state.history) if (e.host === h.host && norm(e.title) === norm(newTitle)) {
      e.seriesId = m.series.id; e.result = "saved";
      if ((e.chapter || 0) > (m.series.progress || 0)) { m.series.progress = e.chapter; m.series.updatedAt = nowIso(); }
      attachSource(m.series, e.host, e.url, e.chapter);
    }
  }
  if (h.seriesKey) {
    state.meta.titleFixes = state.meta.titleFixes || {};
    state.meta.titleFixes[h.host] = { ...(state.meta.titleFixes[h.host] || {}), [h.seriesKey]: newTitle };
  }
}

// ---------------- "Save this title" (one series, from its page) ----------------
// What the bank already knows about the series on this page.
export function lookupSeries(state, info) {
  const m = findMatch(state, info, state.series, { sure: true });
  const keys = new Set([info.title, ...(info.altTitles || [])].map(norm));
  const reads = (state.history || []).filter(h => keys.has(norm(h.title)) || (m.series && h.seriesId === m.series.id));
  const lastRead = reads.reduce((a, b) => ((b.chapter || 0) > (a?.chapter || 0) ? b : a), null);
  const brief = s => s && { id: s.id, title: s.title, progress: s.progress, total: s.total, status: s.status, cover: s.cover, kind: kindOf(s) };
  return { match: m.type, series: brief(m.series), lastChapter: lastRead?.chapter ?? null, statuses: [...new Set([...STATUS_LIST, ...(state.meta.statuses || [])])] };
}
const STATUS_LIST = ["Reading", "Plan to Read", "Completed", "On Hold", "Dropped", "Re-reading"];

// targetId: the bank entry to update, or "" to add a new one. You confirmed every field, so it saves as entered.
export function saveSingle(state, info, host, targetId) {
  const existed = state.sources.some(x => x.host === host);
  ensureSource(state, host, existed ? {} : { tracking: false });
  const s = targetId && state.series.find(x => x.id === targetId);
  if (s) {
    fillGaps(s, info);
    attachSource(s, host, info.url, info.progress);
    if (info.status) s.status = normStatus(info.status);
    if (info.progress != null && info.progress !== "") s.progress = Number(info.progress);
    if (info.total) s.total = Number(info.total);
    if (info.cover && !s.cover) s.cover = info.cover;
    if (KINDS.includes(info.kind)) s.kind = info.kind;
    s.updatedAt = nowIso();
    return { result: "updated", id: s.id };
  }
  const n = newSeries({ ...info, progress: Number(info.progress || 0), total: info.total ? Number(info.total) : null }, host);
  state.series.push(n);
  return { result: "added", id: n.id };
}
