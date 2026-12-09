// Fills in covers, latest chapter counts and every known name (translations, alternate titles)
// from AniList and MangaUpdates. Both are free public databases.
import { norm } from "./util.js";

const sleep = ms => new Promise(r => setTimeout(r, ms));
const DAY = 24 * 3600 * 1000;
const now = () => new Date().toISOString();

async function anilist(query, variables) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, variables })
    });
    if (res.status === 429) { await sleep((Number(res.headers.get("Retry-After")) || 30) * 1000); continue; }
    if (!res.ok) throw new Error(`AniList ${res.status}`);
    return (await res.json()).data;
  }
  throw new Error("AniList busy");
}
const MEDIA = "id idMal chapters format coverImage{extraLarge large} title{romaji english native} synonyms";
const alNames = m => [m.title?.english, m.title?.romaji, ...(m.synonyms || [])].filter(Boolean);
const alCover = m => m.coverImage?.extraLarge || m.coverImage?.large || "";

function muNumericId(muId) {
  const s = String(muId);
  if (/^\d{6,}$/.test(s)) return s;
  const n = parseInt(s, 36);
  return Number.isFinite(n) ? String(n) : null;
}
async function muSeries(muId) {
  const id = muNumericId(muId);
  if (!id) return null;
  const res = await fetch(`https://api.mangaupdates.com/v1/series/${id}`);
  if (!res.ok) return null;
  const j = await res.json();
  return {
    cover: j.image?.url?.original || "",
    latest: Number(j.latest_chapter) || null,
    names: [j.title, ...(j.associated || []).map(a => a.title)].filter(Boolean)
  };
}
async function muSearch(title, kind) {
  const res = await fetch("https://api.mangaupdates.com/v1/series/search", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ search: title, perpage: 5 })
  });
  if (!res.ok) return [];
  return ((await res.json()).results || [])
    // a novel matches the novel's entry; anything else matches the comic, not the book it's based on
    .filter(r => { const isNovel = /novel/i.test(r.record?.type || "") || /\(novel\)/i.test(r.record?.title || ""); return kind === "Novel" ? isNovel : !isNovel; })
    .map(r => ({ id: String(r.record?.series_id || ""), title: r.record?.title || "", hit: r.hit_title || "" }));
}

// Returns { seriesId: patch } for the bank. Does not change the bank itself.
export async function findEnrichment(state, { maxMu = 150, maxLookups = 30 } = {}) {
  const patches = {};
  const patch = (id, p) => {
    const cur = patches[id] || {};
    patches[id] = { ...cur, ...p, names: [...(cur.names || []), ...(p.names || [])] };
  };
  const t = Date.now();
  const stale = (v, days) => !v || t - Date.parse(v) > days * DAY;

  // 1) AniList by ID, 50 at a time: covers, finished chapter counts, English/romaji names and synonyms.
  const byAl = state.series.filter(s => s.anilistId && (!s.cover || !s.total || stale(s.namesAt, 30)));
  for (let i = 0; i < byAl.length; i += 50) {
    const chunk = byAl.slice(i, i + 50);
    const d = await anilist(`query($ids:[Int]){Page(perPage:50){media(id_in:$ids,type:MANGA){${MEDIA}}}}`, { ids: chunk.map(s => Number(s.anilistId)) });
    for (const m of d.Page.media) for (const s of chunk.filter(x => String(x.anilistId) === String(m.id))) {
      patch(s.id, { cover: alCover(m), total: m.chapters || null, malId: m.idMal ? String(m.idMal) : "", names: alNames(m), namesAt: now() });
    }
    await sleep(800);
  }

  // 2) AniList by MyAnimeList ID for entries that only have that.
  const byMal = state.series.filter(s => !s.anilistId && s.malId && stale(s.namesAt, 30));
  for (let i = 0; i < byMal.length; i += 50) {
    const chunk = byMal.slice(i, i + 50);
    const d = await anilist(`query($ids:[Int]){Page(perPage:50){media(idMal_in:$ids,type:MANGA){${MEDIA}}}}`, { ids: chunk.map(s => Number(s.malId)) });
    for (const m of d.Page.media) for (const s of chunk.filter(x => String(x.malId) === String(m.idMal))) {
      patch(s.id, { anilistId: String(m.id), cover: alCover(m), total: m.chapters || null, names: alNames(m), namesAt: now() });
    }
    await sleep(800);
  }

  // 3) MangaUpdates: the fullest list of translated/alternate names, plus covers and latest chapter.
  const byMu = state.series
    .filter(s => s.muId && (stale(s.checkedAt, 3) || (!s.cover && !patches[s.id]?.cover)))
    .sort((a, b) => (Date.parse(a.checkedAt) || 0) - (Date.parse(b.checkedAt) || 0))
    .slice(0, maxMu);
  for (const s of byMu) {
    try {
      const mu = await muSeries(s.muId);
      patch(s.id, mu ? { cover: mu.cover, total: mu.latest, names: mu.names, checkedAt: now() } : { checkedAt: now() });
    } catch { /* next run */ }
    await sleep(1000);
  }

  // 4) No tracker link at all (e.g. a title first seen while reading): look it up by name.
  //    Only accepted when one of the database's names matches exactly, so nothing wrong gets attached.
  const loose = state.series.filter(s => !s.anilistId && !s.muId && stale(s.idLookup, 30)).slice(0, maxLookups);
  for (const s of loose) {
    const want = new Set([s.title, ...(s.altTitles || [])].map(norm));
    const p = { idLookup: now() };
    try {
      const d = await anilist(`query($q:String){Page(perPage:6){media(search:$q,type:MANGA){${MEDIA}}}}`, { q: s.title });
      const isNovel = s.kind === "Novel";
      const m = d.Page.media.find(x => (x.format === "NOVEL") === isNovel && [...alNames(x), x.title?.native].some(n => want.has(norm(n))));
      if (m) Object.assign(p, { anilistId: String(m.id), malId: m.idMal ? String(m.idMal) : "", cover: alCover(m), total: m.chapters || null, names: alNames(m), namesAt: now() });
      await sleep(900);
      const hits = await muSearch(s.title, s.kind);
      const h = hits.find(x => want.has(norm(x.hit)) || want.has(norm(x.title)));
      if (h?.id) {
        p.muId = h.id;
        const mu = await muSeries(h.id);
        if (mu) Object.assign(p, { cover: p.cover || mu.cover, total: Math.max(p.total || 0, mu.latest || 0) || null, names: [...(p.names || []), ...mu.names], checkedAt: now() });
      }
    } catch { /* next run */ }
    patch(s.id, p);
    await sleep(1000);
  }
  return patches;
}

// Applies patches without overwriting anything you set yourself.
export function applyEnrichment(state, patches) {
  let n = 0;
  for (const s of state.series) {
    const p = patches[s.id];
    if (!p) continue;
    if (p.cover && !s.cover) s.cover = p.cover;
    if (p.total && (!s.total || p.total > s.total)) s.total = p.total;
    for (const k of ["anilistId", "malId", "muId"]) if (p[k] && !s[k]) s[k] = p[k];
    if (p.names?.length) {
      const have = new Set([s.title, ...(s.altTitles || [])].map(norm));
      for (const name of p.names) {
        const k = norm(name);
        if (k && !have.has(k)) { s.altTitles = [...(s.altTitles || []), name]; have.add(k); }
      }
    }
    for (const k of ["checkedAt", "namesAt", "idLookup"]) if (p[k]) s[k] = p[k];
    n++;
  }
  return n;
}
