// Shared helpers used by the extension and the app.

export const STATUSES = ["Reading", "Plan to Read", "Completed", "On Hold", "Dropped", "Re-reading"];

const STATUS_ALIASES = {
  "reading": "Reading", "current": "Reading", "currently reading": "Reading", "watching": "Reading", "1": "Reading",
  "plan to read": "Plan to Read", "plan_to_read": "Plan to Read", "planning": "Plan to Read", "planned": "Plan to Read",
  "ptr": "Plan to Read", "want to read": "Plan to Read", "6": "Plan to Read",
  "completed": "Completed", "complete": "Completed", "finished": "Completed", "read": "Completed", "2": "Completed",
  "on hold": "On Hold", "on-hold": "On Hold", "onhold": "On Hold", "paused": "On Hold", "hold": "On Hold", "3": "On Hold",
  "dropped": "Dropped", "4": "Dropped",
  "re-reading": "Re-reading", "rereading": "Re-reading", "repeating": "Re-reading", "re reading": "Re-reading"
};

// Turns any site's status word into one of ours. Unknown words are kept as custom statuses.
export function normStatus(s) {
  if (s == null || s === "") return "";
  const k = String(s).trim().toLowerCase();
  return STATUS_ALIASES[k] || String(s).trim();
}

// Title key used for matching: lowercase letters and digits only.
export function norm(t) {
  return String(t || "")
    .toLowerCase()
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/\((?:webtoon|oneshot|official|pre-serialization|manhwa|manga)\)/g, "")
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "");
}

// Similarity 0..1 between two titles (Sørensen–Dice on letter pairs).
export function similarity(a, b) {
  a = norm(a); b = norm(b);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const pairs = new Map();
  for (let i = 0; i < a.length - 1; i++) {
    const p = a.slice(i, i + 2);
    pairs.set(p, (pairs.get(p) || 0) + 1);
  }
  let hit = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const p = b.slice(i, i + 2), n = pairs.get(p);
    if (n) { hit++; pairs.set(p, n - 1); }
  }
  return (2 * hit) / (a.length + b.length - 2);
}

// Reads "Chapter 120", "Ch. 120 / 230", "120/230", "Vol.3 Ch.45" → { progress, total }
export function parseChapter(text) {
  const s = String(text ?? "").replace(/,/g, "");
  const ofMatch = s.match(/(\d+(?:\.\d+)?)\s*(?:\/|of)\s*(\d+(?:\.\d+)?)/i);
  if (ofMatch) return { progress: Number(ofMatch[1]), total: Number(ofMatch[2]) };
  const ch = s.match(/(?:chapter|chap|ch|episode|ep)\.?\s*#?\s*(\d+(?:\.\d+)?)/i);
  if (ch) return { progress: Number(ch[1]), total: null };
  const any = s.match(/(\d+(?:\.\d+)?)/);
  return { progress: any ? Number(any[1]) : null, total: null };
}

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export function nowIso() {
  return new Date().toISOString();
}

export function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; }
}

export function faviconFor(host) {
  return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=64`;
}

// Pulls tracker IDs out of a link or value.
export function idsFromText(text) {
  const s = String(text || "");
  const out = {};
  let m;
  if ((m = s.match(/anilist\.co\/manga\/(\d+)/i))) out.anilistId = m[1];
  if ((m = s.match(/myanimelist\.net\/manga\/(\d+)/i))) out.malId = m[1];
  if ((m = s.match(/mangaupdates\.com\/series\/([a-z0-9]+)/i))) out.muId = m[1];
  if ((m = s.match(/mangaupdates\.com\/series\.html\?id=(\d+)/i))) out.muId = m[1];
  return out;
}

// ---------------- types: Manga (incl. manhwa, manhua, webtoons), Novel, Comic ----------------
export const KINDS = ["Manga", "Novel", "Comic"];
export const KIND_LABEL = { Manga: "Manga & Webtoons", Novel: "Novels", Comic: "Comics" };
const NOVEL_HOSTS = /(^|\.)(novelupdates|wuxiaworld|royalroad|webnovel|scribblehub|novelbin|lightnovelpub|lightnovelworld|ranobes|boxnovel|readlightnovel|novelfull|fanmtl|wtr-lab|chrysanthemumgarden|foxaholic|novelhi|novelhall|freewebnovel|readnovelfull|allnovel|novelcool|lnmtl|jnovel|j-novel|wattpad|ao3|archiveofourown|honeyfeed|tapread|ranobe|sakuranovel|kakuyomu|syosetu)\./i;
const COMIC_HOSTS = /(^|\.)(readcomiconline|readcomicsonline|comixology|marvel|dc|globalcomix|getcomics|readallcomics|comicextra|viewcomics|zipcomic|comicbookplus|comicpunch|xoxocomic|azcomix|comicsbox)\./i;
// Turns a database/site/page hint into one of KINDS. "" = no idea.
export function kindFrom(text) {
  const t = String(text || "").toLowerCase();
  if (!t) return "";
  if (/graphic novel/.test(t)) return "Comic";
  if (/\b(light ?novel|web ?novel|novel|\bln\b|\bwn\b)\b/.test(t)) return "Novel";
  if (/\b(manga|manhwa|manhua|webtoon|one[-_ ]?shot|doujinshi|oel)\b/.test(t)) return "Manga";
  if (/\b(comic|comics|western)\b/.test(t)) return "Comic";
  return "";
}
export function kindFromHost(host) {
  host = String(host || "") + ".";
  if (NOVEL_HOSTS.test(host)) return "Novel";
  if (COMIC_HOSTS.test(host)) return "Comic";
  return "";
}
export const kindOf = s => (s && KINDS.includes(s.kind) ? s.kind : "Manga");
