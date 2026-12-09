// Stores the bank in a Google Sheet called "Reading List Bank" in the signed-in user's Drive.
// Tabs: Library, Sources, Review, Settings. Every row is readable in Google Sheets too.
import { emptyState } from "./merge.js";

const SHEET_NAME = "Reading List Bank";
const API = "https://sheets.googleapis.com/v4/spreadsheets";

const LIB_COLS = [
  ["ID", "id"], ["Title", "title"], ["Type", "kind"], ["Status", "status"], ["Chapters Read", "progress"], ["Total Chapters", "total"],
  ["Last Read", "lastReadAt"], ["Updated", "updatedAt"], ["Added", "addedAt"], ["Alternate Titles", "altTitles"],
  ["Cover", "cover"], ["AniList ID", "anilistId"], ["MyAnimeList ID", "malId"], ["MangaUpdates ID", "muId"],
  ["Notes", "notes"], ["Sources", "sources"], ["Not The Same As", "notSame"], ["Info Checked", "checkedAt"],
  ["Names Checked", "namesAt"], ["Looked Up By Name", "idLookup"], ["Different From", "notSameIds"], ["Format", "format"]
];
const SRC_COLS = [
  ["Site", "host"], ["Name", "name"], ["Default Type", "kind"], ["Status", "status"], ["Add New Series", "tracking"], ["Paused", "blocked"], ["Last List Save", "lastImport"],
  ["Last Read", "lastRead"], ["Last Checked", "lastChecked"], ["Added", "addedAt"], ["Icon", "icon"]
];
const REV_COLS = [["ID", "id"], ["Type", "kind"], ["Created", "createdAt"], ["Series ID", "seriesId"], ["Site", "host"], ["Details", "data"]];
const HIS_COLS = [["When", "at"], ["Site", "host"], ["Title", "title"], ["Chapter", "chapter"], ["Link", "url"], ["Result", "result"],
  ["Series ID", "seriesId"], ["Series Path", "seriesKey"], ["Cover", "cover"], ["ID", "id"]];
const TABS = ["Library", "Sources", "Review", "Settings", "History"];

export class Bank {
  constructor(getToken) {
    this.getToken = getToken;
    this.id = null;
  }

  async call(url, opts = {}, retry = true) {
    const token = await this.getToken(false);
    const res = await fetch(url, {
      ...opts,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(opts.headers || {}) }
    });
    if (res.status === 401 && retry) {
      await this.getToken(true);
      return this.call(url, opts, false);
    }
    if (res.status === 429 || res.status >= 500) {
      if (retry) { await new Promise(r => setTimeout(r, 1500)); return this.call(url, opts, false); }
    }
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Google said ${res.status}: ${body.slice(0, 300)}`);
    }
    return res.status === 204 ? null : res.json();
  }

  async account() {
    const r = await this.call("https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName)");
    return r.user;
  }

  // Finds the user's bank sheet, or creates it the first time.
  async open(cachedId) {
    if (cachedId) {
      try { await this.ensureTabs(cachedId); this.id = cachedId; return this.id; } catch (e) { if (e.code === "SIGN_IN") throw e; }
    }
    const q = encodeURIComponent(`name='${SHEET_NAME}' and mimeType='application/vnd.google-apps.spreadsheet' and trashed=false`);
    const found = await this.call(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,createdTime)&orderBy=createdTime`);
    if (found.files && found.files.length) { this.id = found.files[0].id; await this.ensureTabs(this.id); return this.id; }
    const created = await this.call(API, {
      method: "POST",
      body: JSON.stringify({
        properties: { title: SHEET_NAME },
        sheets: TABS.map((t, i) => ({ properties: { title: t, index: i, gridProperties: { frozenRowCount: 1 } } }))
      })
    });
    this.id = created.spreadsheetId;
    await this.save(emptyState());
    await this.formatHeaders(created.sheets);
    return this.id;
  }

  // Adds tabs that newer versions use (e.g. History) to banks created by older versions.
  async ensureTabs(id) {
    const r = await this.call(`${API}/${id}?fields=sheets.properties.title`);
    const have = new Set((r.sheets || []).map(x => x.properties.title));
    const missing = TABS.filter(t => !have.has(t));
    if (!missing.length) return;
    await this.call(`${API}/${id}:batchUpdate`, { method: "POST", body: JSON.stringify({
      requests: missing.map(t => ({ addSheet: { properties: { title: t, gridProperties: { frozenRowCount: 1 } } } }))
    }) });
  }

  url() { return `https://docs.google.com/spreadsheets/d/${this.id}/edit`; }

  async formatHeaders(sheets) {
    const requests = sheets.map(s => ({
      repeatCell: {
        range: { sheetId: s.properties.sheetId, startRowIndex: 0, endRowIndex: 1 },
        cell: { userEnteredFormat: { textFormat: { bold: true }, backgroundColor: { red: 0.93, green: 0.93, blue: 0.96 } } },
        fields: "userEnteredFormat(textFormat,backgroundColor)"
      }
    }));
    await this.call(`${API}/${this.id}:batchUpdate`, { method: "POST", body: JSON.stringify({ requests }) });
  }

  async load() {
    const ranges = TABS.map(t => `ranges=${encodeURIComponent(t)}`).join("&");
    const r = await this.call(`${API}/${this.id}/values:batchGet?${ranges}&valueRenderOption=UNFORMATTED_VALUE`);
    const [lib, src, rev, set, his] = r.valueRanges.map(v => v.values || []);
    const state = emptyState();
    state.series = rowsToObjects(lib, LIB_COLS).map(o => ({
      ...o,
      progress: num(o.progress) ?? 0,
      total: num(o.total),
      altTitles: splitList(o.altTitles),
      sources: parseJson(o.sources, []),
      notSame: parseJson(o.notSame, []),
      notSameIds: parseJson(o.notSameIds, []),
      anilistId: str(o.anilistId), malId: str(o.malId), muId: str(o.muId),
      kind: ["Manga", "Novel", "Comic"].includes(o.kind) ? o.kind : "Manga"
    })).filter(o => o.id && o.title);
    state.sources = rowsToObjects(src, SRC_COLS).map(o => ({ ...o, tracking: o.tracking === true || o.tracking === "TRUE", blocked: o.blocked === true || o.blocked === "TRUE" })).filter(o => o.host);
    state.review = rowsToObjects(rev, REV_COLS).map(o => ({ ...parseJson(o.data, {}), id: o.id, kind: o.kind, createdAt: o.createdAt, seriesId: o.seriesId, host: o.host })).filter(o => o.id);
    state.history = rowsToObjects(his || [], HIS_COLS).map(o => ({ ...o, chapter: num(o.chapter) })).filter(o => o.id && o.title);
    const settings = Object.fromEntries(set.slice(1).filter(r => r[0]).map(r => [r[0], parseJson(r[1], r[1])]));
    state.meta = { ...state.meta, ...settings };
    return state;
  }

  async save(state) {
    const lib = [LIB_COLS.map(c => c[0]), ...state.series.map(s => LIB_COLS.map(([, k]) => cell(k, s[k])))];
    const src = [SRC_COLS.map(c => c[0]), ...state.sources.map(s => SRC_COLS.map(([, k]) => cell(k, s[k])))];
    const rev = [REV_COLS.map(c => c[0]), ...state.review.map(r => {
      const { id, kind, createdAt, seriesId, host, ...data } = r;
      return [id, kind, createdAt, seriesId, host || "", JSON.stringify(data)];
    })];
    const his = [HIS_COLS.map(c => c[0]), ...(state.history || []).map(h => HIS_COLS.map(([, k]) => cell(k, h[k])))];
    const set = [["Setting", "Value"], ...Object.entries(state.meta || {}).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)])];
    // Write first, then clear only the leftover rows below, so a failed save never wipes the bank.
    await this.call(`${API}/${this.id}/values:batchUpdate`, {
      method: "POST",
      body: JSON.stringify({
        valueInputOption: "RAW",
        data: [
          { range: "Library!A1", values: lib }, { range: "Sources!A1", values: src },
          { range: "Review!A1", values: rev }, { range: "Settings!A1", values: set }, { range: "History!A1", values: his }
        ]
      })
    });
    const tail = (tab, n) => `${tab}!A${n + 1}:Z`;
    await this.call(`${API}/${this.id}/values:batchClear`, {
      method: "POST",
      body: JSON.stringify({ ranges: [tail("Library", lib.length), tail("Sources", src.length), tail("Review", rev.length), tail("Settings", set.length), tail("History", his.length)] })
    });
  }

  // Load the latest bank, change it, save it. Use this for every change.
  async update(fn) {
    const state = await this.load();
    const result = await fn(state);
    state.meta.lastSaved = new Date().toISOString();
    await this.save(state);
    return { state, result };
  }
}

function cell(key, v) {
  if (v == null) return "";
  if (key === "altTitles") return (v || []).join(" | ");
  if (key === "sources" || key === "notSame" || key === "notSameIds") return JSON.stringify(v || []);
  if (typeof v === "boolean") return v;
  if (typeof v === "object") return JSON.stringify(v);
  const s = typeof v === "number" ? v : String(v);
  return typeof s === "string" && s.length > 49000 ? s.slice(0, 49000) : s;
}
function rowsToObjects(rows, cols) {
  if (!rows.length) return [];
  const header = rows[0];
  const LEGACY = { "Add New Series": "Tracking" }; // older bank sheets used this column name
  const idx = cols.map(([h, k]) => [k, header.indexOf(h) >= 0 ? header.indexOf(h) : header.indexOf(LEGACY[h])]);
  return rows.slice(1).map(r => Object.fromEntries(idx.map(([k, i]) => [k, i >= 0 ? (r[i] ?? "") : ""])));
}
function parseJson(v, d) { if (v === "" || v == null) return d; try { return JSON.parse(v); } catch { return d; } }
function num(v) { if (v === "" || v == null) return null; const n = Number(v); return Number.isFinite(n) ? n : null; }
function str(v) { return v === "" || v == null ? "" : String(v); }
function splitList(v) { return String(v || "").split(/\s*\|\s*/).filter(Boolean); }
