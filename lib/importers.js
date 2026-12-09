// Reads export files from any site (CSV, TSV, JSON, MyAnimeList XML) and works out the columns.
import { parseChapter, idsFromText, normStatus, kindFrom } from "./util.js";

export const FIELDS = {
  title:     { label: "Title", required: true, hints: ["title", "name", "series", "manga", "series_title", "manga_title", "series name"] },
  progress:  { label: "Chapters read", hints: ["chapter", "chapters", "progress", "read", "chapters_read", "my_read_chapters", "last_chapter", "current_chapter", "last read", "chapter_read"] },
  total:     { label: "Total chapters", hints: ["total", "total_chapters", "chapters_total", "manga_chapters", "latest", "latest_chapter", "max_chapter"] },
  status:    { label: "Status", hints: ["status", "folder", "list", "state", "my_status", "reading_status", "category", "shelf"] },
  anilist:   { label: "AniList link/ID", hints: ["url_al", "anilist", "anilist_id", "al_id", "al"] },
  mal:       { label: "MyAnimeList link/ID", hints: ["url_mal", "mal", "mal_id", "myanimelist", "manga_mangadb_id", "series_mangadb_id"] },
  mu:        { label: "MangaUpdates link/ID", hints: ["url_mu", "mangaupdates", "mu", "mu_id"] },
  url:       { label: "Link on the site", hints: ["url", "link", "href", "source_url", "page"] },
  cover:     { label: "Cover image", hints: ["cover", "image", "thumbnail", "thumb", "poster", "img"] },
  type:      { label: "Type (manga / novel / comic)", hints: ["type", "format", "kind", "media_type", "series_type", "manga_type", "category_type"] },
  alt:       { label: "Alternate titles", hints: ["alt", "alt_titles", "alternative", "synonyms", "other_names", "aliases"] }
};

// --- parsing -------------------------------------------------------------

export function parseCsv(text) {
  const firstLine = text.split(/\r?\n/, 1)[0] || "";
  const delim = (firstLine.match(/\t/g) || []).length > (firstLine.match(/,/g) || []).length ? "\t"
              : (firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length ? ";" : ",";
  const rows = [];
  let row = [], field = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
    } else if (c === '"') q = true;
    else if (c === delim) { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some(v => v !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some(v => v !== "")) rows.push(row);
  if (!rows.length) return { columns: [], rows: [] };
  const columns = rows[0].map((h, i) => h.trim() || `Column ${i + 1}`);
  return { columns, rows: rows.slice(1).map(r => Object.fromEntries(columns.map((c, i) => [c, (r[i] ?? "").trim()]))) };
}

function flatten(obj, prefix = "", out = {}) {
  for (const [k, v] of Object.entries(obj || {})) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) flatten(v, key, out);
    else out[key] = Array.isArray(v) ? v.map(x => (typeof x === "object" ? JSON.stringify(x) : x)).join(" | ") : v;
  }
  return out;
}

export function parseJson(text) {
  const data = JSON.parse(text);
  // Our own backup file
  if (data && data.app === "reading-list-bank") return { backup: data };
  const arr = Array.isArray(data) ? data
    : Object.values(data).find(v => Array.isArray(v) && v.length && typeof v[0] === "object") || [];
  const rows = arr.map(o => flatten(o));
  const columns = [...new Set(rows.flatMap(r => Object.keys(r)))];
  return { columns, rows };
}

export function parseMalXml(text) {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  const list = [...doc.querySelectorAll("manga, anime")];
  const rows = list.map(el => Object.fromEntries([...el.children].map(c => [c.tagName, c.textContent.trim()])));
  const columns = [...new Set(rows.flatMap(r => Object.keys(r)))];
  return { columns, rows };
}

export function parseFile(name, text) {
  const lower = name.toLowerCase();
  const t = text.replace(/^﻿/, "");
  if (lower.endsWith(".json") || /^\s*[\[{]/.test(t)) return { format: "json", ...parseJson(t) };
  if (lower.endsWith(".xml") || /^\s*<\?xml|^\s*<myanimelist/i.test(t)) return { format: "xml", ...parseMalXml(t) };
  return { format: "csv", ...parseCsv(t) };
}

// --- column detection ----------------------------------------------------

const clean = s => String(s).toLowerCase().replace(/^.*\./, "").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

export function autoMap(columns, saved) {
  if (saved && saved.title && columns.includes(saved.title)) return { ...saved };
  const map = {};
  const used = new Set();
  for (const [field, def] of Object.entries(FIELDS)) {
    const hints = def.hints.map(clean);
    let col = columns.find(c => !used.has(c) && hints.includes(clean(c)));
    if (!col) col = columns.find(c => !used.has(c) && hints.some(h => clean(c).includes(h) && h.length > 2));
    if (col) { map[field] = col; used.add(col); }
  }
  return map;
}

// --- rows → items ----------------------------------------------------------

export function toItems(rows, map) {
  const get = (r, f) => (map[f] ? r[map[f]] : "");
  return rows.map(r => {
    const title = String(get(r, "title") || "").trim();
    if (!title) return null;
    const prog = parseChapter(get(r, "progress"));
    const totalRaw = get(r, "total");
    const total = totalRaw !== "" && totalRaw != null ? parseChapter(totalRaw).progress : prog.total;
    const ids = {
      ...idsFromText(get(r, "anilist")), ...idsFromText(get(r, "mal")), ...idsFromText(get(r, "mu")),
      ...idsFromText(get(r, "url"))
    };
    const bareId = (f, k) => { const v = String(get(r, f) || "").trim(); if (!ids[k] && /^\d+$/.test(v) && v !== "0") ids[k] = v; };
    bareId("anilist", "anilistId"); bareId("mal", "malId"); bareId("mu", "muId");
    const url = String(get(r, "url") || "");
    const isTrackerUrl = /anilist\.co|myanimelist\.net|mangaupdates\.com/i.test(url);
    const alt = String(get(r, "alt") || "").split(/\s*[|;]\s*/).filter(Boolean);
    return {
      title,
      altTitles: alt,
      progress: prog.progress ?? (map.progress ? 0 : null),
      total: total && total > 0 ? total : null,
      status: normStatus(get(r, "status")),
      cover: /^https?:/i.test(String(get(r, "cover") || "")) ? String(get(r, "cover")) : "",
      url: isTrackerUrl ? "" : url,
      kind: kindFrom(get(r, "type")),
      ...ids
    };
  }).filter(Boolean);
}

// Guess which site an export came from, from its columns.
export function guessHost(columns) {
  const c = columns.map(x => x.toLowerCase());
  if (c.includes("url_mal") && c.includes("url_al") && c.includes("folder")) return "mangafire.to";
  if (c.includes("my_read_chapters")) return "myanimelist.net";
  return "";
}
