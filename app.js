// My Reading Bank: library, sources, review and settings. Same file runs in the extension and on the web.
import { Bank } from "./lib/sheets.js";
import { makeTokenGetter, signIn, signOut, captureRedirect, hasClientId, setClientId, rememberEmail, isExtension, SignInNeeded } from "./lib/auth.js";
import { resolveReview, mergeSeries, findDuplicates, addFromHistory, renameInHistory, lookupSeries, saveSingle, logHistory, mergeImport } from "./lib/merge.js";
import { STATUSES, faviconFor, nowIso, norm, KINDS, KIND_LABEL, kindOf, hostOf, kindFromHost } from "./lib/util.js";
import { CONFIG } from "./config.js";

const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const STATUS_COLOR = { "Reading": "--s-reading", "Plan to Read": "--s-plan", "Completed": "--s-completed", "On Hold": "--s-hold", "Dropped": "--s-dropped", "Re-reading": "--s-reread" };
const colorOf = st => `var(${STATUS_COLOR[st] || "--s-custom"})`;

const bank = new Bank(makeTokenGetter());
let state = null;
let ui = { kind: "All", status: "All", q: "", sort: "read", src: "", flag: "", view: "grid" };
try { Object.assign(ui, JSON.parse(localStorage.getItem("rlb.ui") || "{}"), { q: "" }); } catch {}
const saveUi = () => { try { localStorage.setItem("rlb.ui", JSON.stringify(ui)); } catch {} };

// ---------------------------------------------------------------- start
async function start() {
  const redirect = captureRedirect();
  if (!(await hasClientId())) {
    $("gateMsg").textContent = "Paste the Google client ID from the setup steps.";
    $("gateSetup").hidden = false;
    return;
  }
  try {
    const cached = isExtension ? (await chrome.storage.local.get("bankId")).bankId : localStorage.getItem("rlb.bankId");
    await bank.open(cached);
    if (isExtension) await chrome.storage.local.set({ bankId: bank.id });
    else localStorage.setItem("rlb.bankId", bank.id);
    state = await bank.load();
    showApp();
    loadAccount();
  } catch (e) {
    if (e instanceof SignInNeeded || e.code === "SIGN_IN") {
      $("gateMsg").textContent = redirect && redirect !== "ok" ? "Your sign-in expired. Sign in again to open your bank." : "Sign in with the Google account that holds your bank.";
      $("gateSignIn").hidden = false;
    } else {
      $("gateMsg").textContent = "Couldn't open your bank: " + (e.message || e);
      $("gateSignIn").hidden = false;
    }
  }
}

async function loadAccount() {
  try {
    const a = await bank.account();
    $("acct").textContent = `Signed in as ${a.emailAddress}`;
    await rememberEmail(a.emailAddress);
    if (isExtension) await chrome.storage.local.set({ email: a.emailAddress, signedIn: true });
  } catch {}
}

function showApp() {
  $("gate").hidden = true;
  $("app").hidden = false;
  $("sheetLink").href = bank.url();
  $("extTools").hidden = !isExtension;
  const bm = CONFIG.appUrl ? "javascript:(()=>{const a='" + CONFIG.appUrl + "';const s=document.createElement('script');s.src=a+'grab.js?v='+Date.now();s.onerror=()=>{location.href=a+'#add&d='+encodeURIComponent(JSON.stringify({url:location.href,pageTitle:document.title}))};document.body.appendChild(s)})()" : "";
  $("bmCode").value = bm;
  const bm2 = CONFIG.appUrl ? "javascript:(()=>{const a='" + CONFIG.appUrl + "';const s=document.createElement('script');s.src=a+'grab-list.js?v='+Date.now();s.onerror=()=>{location.href=a+'#addlist&blocked=1'};document.body.appendChild(s)})()" : "";
  $("bmCode2").value = bm2;
  $("bmCopy2").onclick = async () => { try { await navigator.clipboard.writeText(bm2); $("bmCopy2").textContent = "Copied ✓"; } catch { $("bmCode2").select(); } };
  $("bmCopy").onclick = async () => { try { await navigator.clipboard.writeText(bm); $("bmCopy").textContent = "Copied ✓"; } catch { $("bmCode").select(); } };
  $("phoneNote").innerHTML = CONFIG.appUrl
    ? `Open <a href="${esc(CONFIG.appUrl)}" target="_blank" rel="noopener">${esc(CONFIG.appUrl)}</a> in Safari, sign in, then tap Share → <b>Add to Home Screen</b>.`
    : "The phone link appears here once the app is hosted (setup step 6).";
  route();
}

// ---------------------------------------------------------------- saving
let syncing = 0;
function setSync(kind, text) {
  const b = $("syncBtn");
  b.classList.toggle("busy", kind === "busy");
  b.classList.toggle("err", kind === "err");
  $("syncText").textContent = text;
}
// Apply a change on screen right away, then save it to the bank (re-applied to the latest copy).
async function commit(fn, okMsg) {
  fn(state);
  render();
  syncing++; setSync("busy", "Saving…");
  try {
    const { state: fresh } = await bank.update(s => fn(s));
    state = fresh;
    if (isExtension) chrome.runtime.sendMessage({ type: "refresh" }).catch(() => {});
    setSync("ok", "Saved");
    if (okMsg) toast(okMsg);
  } catch (e) {
    setSync("err", "Not saved");
    toast("Couldn't save: " + (e.message || e).slice(0, 120));
  } finally { syncing--; render(); }
}

async function refresh(quiet) {
  if (syncing || !state) return;
  if (!quiet) setSync("busy", "Refreshing…");
  try {
    const fresh = await bank.load();
    if (JSON.stringify(fresh) !== JSON.stringify(state)) { state = fresh; if (!$("sheet").hidden) return; render(); }
    setSync("ok", "Synced");
  } catch (e) {
    if (e.code === "SIGN_IN") { setSync("err", "Sign in again"); return; }
    setSync("err", "Offline");
  }
}
setInterval(() => { if (!document.hidden) refresh(true); }, 30000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(true); });

// ---------------------------------------------------------------- routing
function route() {
  const r = (location.hash.slice(1) || "library").split(/[?&]/)[0];
  if ((location.hash || "").startsWith("#addlist")) { const h = location.hash; history.replaceState(null, "", location.pathname + "#library"); setTimeout(() => openAddList(h), 0); }
  else if ((location.hash || "").startsWith("#add")) { const h = location.hash; history.replaceState(null, "", location.pathname + "#library"); setTimeout(() => openAdd(h), 0); }
  const views = ["library", "history", "sources", "review", "settings"];
  const name = views.includes(r) ? r : "library";
  for (const v of views) $("v-" + v).hidden = v !== name;
  document.querySelectorAll("#tabs a").forEach(a => a.classList.toggle("on", a.dataset.route === name));
  render();
}
window.addEventListener("hashchange", route);

function render() {
  if (!state) return;
  const n = state.review.length;
  $("revBadge").hidden = !n; $("revBadge").textContent = n;
  const r = (location.hash.slice(1) || "library");
  if (r.startsWith("history")) renderHistory();
  else if (r.startsWith("sources")) renderSources();
  else if (r.startsWith("review")) renderReview();
  else if (r.startsWith("settings")) renderSettings();
  else renderLibrary();
}

// ---------------------------------------------------------------- library
const allStatuses = () => [...STATUSES, ...(state.meta.statuses || []).filter(s => !STATUSES.includes(s))];
const left = s => (s.total ? Math.max(0, s.total - (s.progress || 0)) : 0);
const ts = v => Date.parse(v) || 0;

function filtered() {
  const q = norm(ui.q);
  const pending = new Set(state.review.map(r => r.seriesId));
  let list = state.series.filter(s =>
    (ui.kind === "All" || kindOf(s) === ui.kind) &&
    (ui.status === "All" || s.status === ui.status) &&
    (!ui.src || (s.sources || []).some(x => x.host === ui.src)) &&
    (!q || [s.title, ...(s.altTitles || [])].some(t => norm(t).includes(q))) &&
    (!ui.flag || (ui.flag === "unread" && left(s) > 0) || (ui.flag === "nocover" && !s.cover) ||
      (ui.flag === "review" && pending.has(s.id)) || (ui.flag === "onesource" && (s.sources || []).length <= 1)));
  const by = {
    read: (a, b) => ts(b.lastReadAt) - ts(a.lastReadAt) || ts(b.updatedAt) - ts(a.updatedAt),
    updated: (a, b) => ts(b.updatedAt) - ts(a.updatedAt),
    added: (a, b) => ts(b.addedAt) - ts(a.addedAt),
    title: (a, b) => a.title.localeCompare(b.title),
    left: (a, b) => left(b) - left(a),
    progress: (a, b) => (b.progress || 0) - (a.progress || 0)
  }[ui.sort] || (() => 0);
  return list.sort(by);
}

function placeholder(title) {
  let h = 0; for (const c of title) h = (h * 31 + c.charCodeAt(0)) % 360;
  const words = title.split(/\s+/).slice(0, 4).join(" ");
  return `<div class="ph" style="background:linear-gradient(150deg,hsl(${h} 55% 45%),hsl(${(h + 40) % 360} 60% 30%))">${esc(words)}</div>`;
}
function coverHtml(s) {
  return `<div class="cov">${placeholder(s.title)}${s.cover ? `<img src="${esc(s.cover)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-cover>` : ""}`;
}
function progText(s) {
  const p = s.progress || 0;
  if (s.status === "Plan to Read" && !p) return "Not started";
  return s.total ? `Ch. ${p} / ${s.total}` : `Ch. ${p}`;
}

function renderLibrary() {
  renderContinue();
  // type tabs
  const kc = { All: state.series.length };
  for (const s of state.series) kc[kindOf(s)] = (kc[kindOf(s)] || 0) + 1;
  $("kinds").innerHTML = ["All", ...KINDS].map(k => `<button class="kind ${ui.kind === k ? "on" : ""}" role="tab" aria-selected="${ui.kind === k}" data-kind="${k}">${k === "All" ? "All" : KIND_LABEL[k]}<i>${kc[k] || 0}</i></button>`).join("");
  // status chips (counted inside the chosen type)
  const inKind = state.series.filter(s => ui.kind === "All" || kindOf(s) === ui.kind);
  const counts = { All: inKind.length };
  for (const s of inKind) counts[s.status] = (counts[s.status] || 0) + 1;
  const chipList = ["All", ...allStatuses(), ...Object.keys(counts).filter(k => k !== "All" && !allStatuses().includes(k))];
  $("chips").innerHTML = chipList.map(c => `<button class="chip ${ui.status === c ? "on" : ""}" data-status="${esc(c)}">${c === "All" ? "" : `<span class="dot" style="background:${colorOf(c)}"></span>`}${esc(c)}<i>${counts[c] || 0}</i></button>`).join("");
  // sources select
  const hosts = state.sources.map(s => s.host).sort();
  $("src").innerHTML = `<option value="">All sources</option>` + hosts.map(h => `<option ${ui.src === h ? "selected" : ""} value="${esc(h)}">${esc(state.sources.find(s => s.host === h)?.name || h)}</option>`).join("");
  $("sort").value = ui.sort; $("flag").value = ui.flag;
  document.querySelectorAll(".viewtoggle button").forEach(b => b.classList.toggle("on", b.dataset.view === ui.view));

  const list = filtered();
  $("count").textContent = `${list.length} of ${state.series.length} series`;
  const g = $("grid");
  g.classList.toggle("list", ui.view === "list");
  $("empty").hidden = !!list.length;
  if (!state.series.length) $("empty").innerHTML = `<h3>Your bank is empty</h3><p>Use the Chrome extension to import a list or save one from a site.</p>`;
  else $("empty").innerHTML = `<h3>Nothing matches</h3><p>Try another status, source or search.</p>`;

  g.innerHTML = list.map(s => {
    const pct = s.total ? Math.min(100, Math.round(((s.progress || 0) / s.total) * 100)) : (s.status === "Completed" ? 100 : 0);
    const l = left(s);
    const srcs = (s.sources || []).slice(0, 3).map(x => `<img src="${esc(faviconFor(x.host))}" alt="${esc(x.host)}" title="${esc(x.host)}">`).join("");
    return `<button class="tile" data-id="${esc(s.id)}" style="--c:${colorOf(s.status)}">
      ${coverHtml(s)}<span class="pill">${esc(s.status)}</span>${l > 0 ? `<span class="unread">${l} new</span>` : ui.kind === "All" && kindOf(s) !== "Manga" ? `<span class="ktag">${esc(kindOf(s))}</span>` : ""}<span class="srcs">${srcs}</span></div>
      <div class="meta"><div class="tt">${esc(s.title)}</div>
        <div class="prog"><span>${esc(progText(s))}</span></div>
        <div class="bar"><b style="width:${pct}%"></b></div></div>
      <div class="side"><span class="spill" style="--c:${colorOf(s.status)}">${esc(s.status)}</span>${l > 0 ? `<span>${l} new</span>` : ""}<span>${(s.sources || []).length} source${(s.sources || []).length === 1 ? "" : "s"}</span></div>
    </button>`;
  }).join("");
}

// hide broken covers so the coloured title tile shows instead
document.addEventListener("error", e => { if (e.target.matches?.("img[data-cover]")) e.target.remove(); }, true);

$("kinds").addEventListener("click", e => { const b = e.target.closest(".kind"); if (!b) return; ui.kind = b.dataset.kind; ui.status = "All"; saveUi(); renderLibrary(); });
$("chips").addEventListener("click", e => { const b = e.target.closest(".chip"); if (!b) return; ui.status = b.dataset.status; saveUi(); renderLibrary(); });
$("q").addEventListener("input", e => { ui.q = e.target.value; renderLibrary(); });
$("sort").onchange = e => { ui.sort = e.target.value; saveUi(); renderLibrary(); };
$("src").onchange = e => { ui.src = e.target.value; saveUi(); renderLibrary(); };
$("flag").onchange = e => { ui.flag = e.target.value; saveUi(); renderLibrary(); };
document.querySelectorAll(".viewtoggle button").forEach(b => b.onclick = () => { ui.view = b.dataset.view; saveUi(); renderLibrary(); });
$("grid").addEventListener("click", e => { const t = e.target.closest(".tile"); if (t) openDetail(t.dataset.id); });
$("syncBtn").onclick = () => refresh(false);

// ---------------------------------------------------------------- detail editor
function openDetail(id) {
  const s = state.series.find(x => x.id === id);
  if (!s) return;
  const sources = (s.sources || []).map((x, i) => `<div class="s"><img src="${esc(faviconFor(x.host))}" alt=""><b>${esc(x.host)}</b>
      <span class="muted">${x.chapter != null ? "Ch. " + esc(x.chapter) : ""}</span>
      ${x.url ? `<a class="btn" href="${esc(x.url)}" target="_blank" rel="noopener">Continue ↗</a>` : ""}
      <button class="btn ghost" data-rmsrc="${i}" title="Remove this source">✕</button></div>`).join("") || `<p class="muted">No sources yet.</p>`;
  const links = [
    s.anilistId && `<a href="https://anilist.co/manga/${esc(s.anilistId)}" target="_blank" rel="noopener">AniList ↗</a>`,
    s.malId && `<a href="https://myanimelist.net/manga/${esc(s.malId)}" target="_blank" rel="noopener">MyAnimeList ↗</a>`,
    s.muId && `<a href="https://www.mangaupdates.com/series/${esc(s.muId)}" target="_blank" rel="noopener">MangaUpdates ↗</a>`
  ].filter(Boolean).join("");
  const opts = [...new Set([...allStatuses(), s.status])].map(st => `<option ${st === s.status ? "selected" : ""}>${esc(st)}</option>`).join("");
  const fmt = v => (v ? new Date(v).toLocaleDateString() : "—");
  $("sheetBody").innerHTML = `
    <div class="dhead"><h2>${esc(s.title)}</h2><button class="x" id="dClose" aria-label="Close">✕</button></div>
    <div class="detail">
      <div>${coverHtml(s)}</div></div>
      <div>
        <label class="field">Title<input id="dTitle" value="${esc(s.title)}"></label>
        <div class="two">
          <label class="field">Type<select id="dKind">${KINDS.map(k => `<option value="${k}" ${kindOf(s) === k ? "selected" : ""}>${k === "Manga" ? "Manga / webtoon" : k}</option>`).join("")}</select></label>
          <label class="field">Status<select id="dStatus">${opts}</select></label>
        </div>
        <div class="two">
          <label class="field">Chapters read<span class="stepper"><input id="dProg" type="number" inputmode="decimal" min="0" step="any" value="${esc(s.progress ?? 0)}"><button class="btn" id="dPlus" type="button">+1</button></span></label>
          <label class="field">Total chapters<input id="dTotal" type="number" inputmode="decimal" min="0" step="any" value="${esc(s.total ?? "")}" placeholder="unknown"></label>
        </div>
      </div>
      <div class="full">
        <h3>Sources</h3><div class="slist" id="dSources">${sources}</div>
        <label class="field">Alternate titles (one per line)<textarea id="dAlt" rows="2">${esc((s.altTitles || []).join("\n"))}</textarea></label>
        <label class="field">Cover image link<input id="dCover" value="${esc(s.cover || "")}" placeholder="https://…"></label>
        <label class="field">Notes<textarea id="dNotes" rows="2">${esc(s.notes || "")}</textarea></label>
        <div class="links">${links}</div>
        <p class="muted">Added ${fmt(s.addedAt)} · Updated ${fmt(s.updatedAt)} · Last read ${fmt(s.lastReadAt)}</p>
        <div class="row" style="justify-content:space-between">
          <div class="row"><button class="btn ghost" id="dDelete" style="color:var(--pink)">Delete from bank</button><button class="btn" id="dMerge">Merge with…</button></div>
          <div class="row"><button class="btn" id="dCancel">Cancel</button><button class="btn primary" id="dSave">Save</button></div>
        </div>
      </div>
    </div>`;
  $("sheet").hidden = false;
  const removed = new Set();
  $("dClose").onclick = $("dCancel").onclick = closeSheet;
  $("dPlus").onclick = () => { $("dProg").value = Math.floor(Number($("dProg").value || 0)) + 1; };
  $("dSources").onclick = e => { const b = e.target.closest("[data-rmsrc]"); if (!b) return; removed.add(Number(b.dataset.rmsrc)); b.closest(".s").style.opacity = .35; };
  $("dDelete").onclick = async () => {
    if (!(await ask(`Delete “${s.title}” from your bank? This can't be undone (except from a backup).`, "Delete"))) return;
    closeSheet();
    commit(st => { st.series = st.series.filter(x => x.id !== id); st.review = st.review.filter(r => r.seriesId !== id); }, "Deleted");
  };
  $("dMerge").onclick = () => openMerge(id);
  $("dSave").onclick = () => {
    const v = {
      title: $("dTitle").value.trim() || s.title, status: $("dStatus").value, kind: $("dKind").value,
      progress: Number($("dProg").value || 0), total: $("dTotal").value === "" ? null : Number($("dTotal").value),
      altTitles: $("dAlt").value.split("\n").map(x => x.trim()).filter(Boolean),
      cover: $("dCover").value.trim(), notes: $("dNotes").value.trim()
    };
    closeSheet();
    commit(st => {
      const x = st.series.find(y => y.id === id); if (!x) return;
      const changed = v.progress !== x.progress || v.status !== x.status || v.total !== x.total;
      Object.assign(x, v);
      x.sources = (x.sources || []).filter((_, i) => !removed.has(i));
      if (changed) x.updatedAt = nowIso();
    }, "Saved");
  };
}
// Pick another entry that's the same series (e.g. a different translated name) and combine them.
function openMerge(id) {
  const s = state.series.find(x => x.id === id);
  $("sheetBody").innerHTML = `
    <div class="dhead"><h2>Merge “${esc(s.title)}” with…</h2><button class="x" id="mClose" aria-label="Close">✕</button></div>
    <p class="muted">Pick the other entry for the same series. They become one: the higher chapter is kept, and every source and name is combined.</p>
    <input id="mQ" type="search" placeholder="Search your bank" style="width:100%" autocomplete="off">
    <div id="mList" class="slist" style="max-height:50vh;overflow:auto;margin-top:10px"></div>`;
  const paint = () => {
    const q = norm($("mQ").value);
    const list = state.series.filter(x => x.id !== id && (!q || [x.title, ...(x.altTitles || [])].some(t => norm(t).includes(q)))).slice(0, 40);
    $("mList").innerHTML = list.map(x => `<button class="s btn" style="justify-content:flex-start;text-align:left" data-pick="${esc(x.id)}"><b>${esc(x.title)}</b><span class="muted">Ch. ${esc(x.progress ?? 0)} · ${esc(x.status)}</span></button>`).join("") || `<p class="muted">No matches.</p>`;
  };
  $("mQ").oninput = paint; paint(); $("mQ").focus();
  $("mClose").onclick = closeSheet;
  $("mList").onclick = async e => {
    const b = e.target.closest("[data-pick]"); if (!b) return;
    const o = state.series.find(x => x.id === b.dataset.pick);
    if (!(await ask(`Merge “${s.title}” and “${o.title}” into one entry? This keeps the higher chapter and every source and name.`, "Merge"))) return;
    closeSheet();
    commit(st => { mergeSeries(st, id, o.id); }, "Merged");
  };
}

function closeSheet() { $("sheet").hidden = true; render(); }
$("sheet").addEventListener("click", e => { if (e.target === $("sheet")) closeSheet(); });
document.addEventListener("keydown", e => { if (e.key === "Escape" && !$("sheet").hidden) closeSheet(); });

// ---------------------------------------------------------------- history & continue reading
function ago(iso) {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (!Number.isFinite(m)) return "";
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60); if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.round(h / 24); if (d < 30) return `${d} day${d === 1 ? "" : "s"} ago`;
  return new Date(iso).toLocaleDateString();
}
const inBank = h => !!(h.seriesId && state.series.find(x => x.id === h.seriesId));
// Newest entry per title (per series if it's in your bank).
function latestPerTitle() {
  const seen = new Map();
  for (const h of [...(state.history || [])].sort((a, b) => ts(b.at) - ts(a.at))) {
    const k = inBank(h) ? "s:" + h.seriesId : h.host + ":" + norm(h.title);
    if (!seen.has(k)) seen.set(k, h);
  }
  return [...seen.values()];
}
function histCover(h) {
  const s = inBank(h) ? state.series.find(x => x.id === h.seriesId) : null;
  return coverHtml({ title: s?.title || h.title, cover: s?.cover || h.cover });
}
function renderContinue() {
  const list = latestPerTitle().slice(0, 14);
  $("continueWrap").hidden = !list.length || !!ui.q;
  $("continue").innerHTML = list.map(h => {
    const s = inBank(h) ? state.series.find(x => x.id === h.seriesId) : null;
    return `<a class="cr" href="${esc(h.url || "#")}" target="_blank" rel="noopener" title="Continue ${esc(s?.title || h.title)}">
      ${histCover(h)}${inBank(h) ? "" : `<span class="tagns">Not saved</span>`}</div>
      <div class="tt">${esc(s?.title || h.title)}</div><div class="prog"><span>Ch. ${esc(h.chapter)} · ${esc(ago(h.at))}</span></div></a>`;
  }).join("");
}
function renderHistory() {
  const q = norm($("hq").value), mode = $("hmode").value, f = $("hfilter").value;
  let list = mode === "all" ? [...(state.history || [])].sort((a, b) => ts(b.at) - ts(a.at)) : latestPerTitle();
  list = list.filter(h => (!q || norm(h.title).includes(q) || norm(state.series.find(x => x.id === h.seriesId)?.title).includes(q)) &&
    (!f || (f === "saved") === inBank(h)));
  if (!list.length) { $("historyList").innerHTML = `<div class="empty"><h3>${state.history?.length ? "Nothing matches" : "No history yet"}</h3><p>${state.history?.length ? "Try another search or filter." : "Chapters you read show up here automatically."}</p></div>`; return; }
  const statusOpts = allStatuses().map(st => `<option>${esc(st)}</option>`).join("");
  $("historyList").innerHTML = list.slice(0, 400).map(h => {
    const s = inBank(h) ? state.series.find(x => x.id === h.seriesId) : null;
    const res = s ? `<span class="res in">In your bank</span>` : h.result === "asked" ? `<span class="res ask">Waiting in Review</span>` : `<span class="res out">Not saved</span>`;
    return `<div class="hrow">${histCover(h)}</div>
      <div><h3>${esc(s?.title || h.title)}</h3>
        <div class="facts"><span>Ch. ${esc(h.chapter)}</span><span><img src="${esc(faviconFor(h.host))}" alt=""> ${esc(h.host)}</span><span>${esc(ago(h.at))}</span>${res}</div></div>
      <div class="acts">
        ${h.url ? `<a class="btn primary" href="${esc(h.url)}" target="_blank" rel="noopener">Continue ↗</a>` : ""}
        ${s ? `<button class="btn" data-open="${esc(s.id)}">Open</button>` :
          `<select data-st="${esc(h.id)}" aria-label="Status">${statusOpts}</select><button class="btn" data-add="${esc(h.id)}">Add to bank</button>`}
        <button class="btn ghost" data-fix="${esc(h.id)}">Fix name</button>
      </div></div>`;
  }).join("");
}
$("hq").addEventListener("input", renderHistory);
$("hmode").onchange = renderHistory;
$("hfilter").onchange = renderHistory;
$("historyList").addEventListener("click", async e => {
  const b = e.target.closest("button"); if (!b) return;
  if (b.dataset.open) { openDetail(b.dataset.open); return; }
  if (b.dataset.add) {
    const id = b.dataset.add, st = $("historyList").querySelector(`select[data-st="${CSS.escape(id)}"]`)?.value || "Reading";
    commit(s => { addFromHistory(s, id, st); }, "Added to your bank");
    return;
  }
  if (b.dataset.fix) {
    const h = state.history.find(x => x.id === b.dataset.fix);
    const name = await askText(`The correct name for “${h.title}” (it'll be used for this series on ${h.host} from now on):`, h.title);
    if (!name || name === h.title) return;
    commit(s => { renameInHistory(s, h.id, name); }, "Name fixed");
  }
});

// ---------------------------------------------------------------- "Save to my bank" (phone bookmark)
const keyOf = t => String(t || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "");
const CH_RE = /(?:chapter|chap\.?|ch\.?|episode|ep\.?)\s*#?\s*(\d+(?:\.\d+)?)/i;
// Backup when a site blocked the page reader: work out series + chapter from the page title alone.
function fromPageTitle(raw, host) {
  const site = keyOf((host || "").split(".").slice(-2, -1)[0]);
  const segs = String(raw || "").split(/\s+[|–—-]\s+|\s*[|»›]\s*/).map(x => x.trim()).filter(Boolean);
  const m = String(raw || "").match(CH_RE);
  const clean = t => t.replace(/^(read|watch)\s+/i, "").replace(/\s+(?:(?:manga|manhwa|manhua|webtoon|comic)\s+)?(?:online|for free|raw|english)\b.*$/i, "").replace(/\s*[,:–—-]\s*$/, "").trim();
  const at = segs.findIndex(x => CH_RE.test(x));
  const cands = [];
  if (at >= 0) { cands.push(clean(segs[at].split(CH_RE)[0])); if (at > 0) cands.push(clean(segs[at - 1])); }
  cands.push(...segs.map(clean));
  const title = cands.find(t => t && t.length > 1 && !/^(manga|manhwa|manhua|webtoon|comic|read|home|chapter)$/i.test(t) && !(site && keyOf(t).includes(site))) || "";
  return { title, chapter: m ? Number(m[1]) : null };
}
async function anilistSearch(q) {
  try {
    const r = await fetch("https://graphql.anilist.co", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query: `query($q:String){Page(perPage:8){media(search:$q,type:MANGA){id idMal chapters format startDate{year} coverImage{large} title{romaji english} synonyms}}}`, variables: { q } }) });
    const j = await r.json();
    return (j.data?.Page?.media || []).map(m => ({ kind: m.format === "NOVEL" ? "Novel" : "Manga", title: m.title.english || m.title.romaji,
      names: [m.title.english, m.title.romaji, ...(m.synonyms || [])].filter(Boolean), cover: m.coverImage?.large || "", total: m.chapters || null,
      year: m.startDate?.year || "", type: (m.format || "").replace("_", " ").toLowerCase(), ids: { anilistId: String(m.id), ...(m.idMal ? { malId: String(m.idMal) } : {}) } }));
  } catch { return []; }
}
function applyHit(info, r, keepTitle) {
  if (!keepTitle) { if (info.title && keyOf(info.title) !== keyOf(r.title)) info.altTitles = [...(info.altTitles || []), info.title]; info.title = r.title; }
  info.altTitles = [...new Set([...(info.altTitles || []), ...r.names])].filter(n => keyOf(n) !== keyOf(info.title));
  Object.assign(info, r.ids);
  if (r.cover) info.cover = r.cover;
  if (r.total && (!info.total || r.total > info.total)) info.total = r.total;
  if (r.kind) info.kind = r.kind;
}
async function openAdd(hash) {
  let d = {};
  try { d = JSON.parse(decodeURIComponent((hash.match(/[&?]d=(.*)$/) || [])[1] || "{}")); } catch {}
  const host = d.host || hostOf(d.url);
  const info = { ...d, host };
  if (!info.title || info.chapter == null) {
    const g = fromPageTitle(d.pageTitle, host);
    info.title = info.title || g.title;
    if (info.chapter == null) info.chapter = g.chapter;
  }
  const src = state.sources.find(x => x.host === host);
  info.kind = info.kind || src?.kind || kindFromHost(host) || "";
  if (info.title && !info.anilistId) {
    const want = new Set([info.title, ...(info.altTitles || [])].map(keyOf));
    const hit = (await anilistSearch(info.title)).find(r => (!info.kind || r.kind === info.kind) && r.names.some(n => want.has(keyOf(n))));
    if (hit) applyHit(info, hit, true);
  }
  paintAdd(info);
}
function paintAdd(info, keep) {
  const look = lookupSeries(state, info), s = look.series;
  const chapterHere = info.chapter ?? null;
  const prog = keep?.prog ?? chapterHere ?? (s ? s.progress : look.lastChapter ?? 0);
  const status = keep?.status ?? (s ? (chapterHere && ["Plan to Read", "On Hold", "Dropped"].includes(s.status) ? "Reading" : s.status) : (prog > 0 ? "Reading" : "Plan to Read"));
  const kind = keep?.kind ?? ((s && s.kind) || info.kind || "Manga");
  const linked = [info.anilistId && "AniList", info.malId && "MyAnimeList", info.muId && "MangaUpdates"].filter(Boolean);
  const match = look.match === "exact" ? `<div class="match">Already in your bank as <b>${esc(s.title)}</b> · Ch. ${esc(s.progress ?? 0)}${s.total ? " / " + esc(s.total) : ""} · ${esc(s.status)}</div>`
    : look.match === "maybe" ? `<div class="match">Might already be in your bank as <b>${esc(s.title)}</b> (Ch. ${esc(s.progress ?? 0)}).
        <label class="radio"><input type="radio" name="tgt" value="${esc(s.id)}" checked> Same series: update it</label>
        <label class="radio"><input type="radio" name="tgt" value=""> Different series: add as new</label></div>` : "";
  $("sheetBody").innerHTML = `
    <div class="dhead"><h2>Save to my bank</h2><button class="x" id="aClose" aria-label="Close">✕</button></div>
    <div class="detail">
      <div>${coverHtml({ title: info.title || "?", cover: info.cover || s?.cover })}</div></div>
      <div>
        <label class="field">Title<span class="stepper"><input id="aTitle" value="${esc(info.title || "")}"><button class="btn" id="aFind" type="button">Search</button></span></label>
        <p class="muted">${info.altTitles?.length ? "Also known as: " + esc(info.altTitles.slice(0, 3).join(" · ")) : ""}</p>
        <p class="muted">${esc(info.host || "")}${chapterHere != null ? " · on chapter " + esc(chapterHere) : ""}</p>
      </div>
      <div class="full">
        <div id="aSearch" hidden><div class="stepper"><input id="aQ" placeholder="Search by name"><button class="btn" id="aGo" type="button">Go</button></div><div id="aResults" class="slist" style="max-height:40vh;overflow:auto"></div></div>
        ${match}
        <div class="two">
          <label class="field">Type<select id="aKind">${KINDS.map(k => `<option value="${k}" ${kind === k ? "selected" : ""}>${k === "Manga" ? "Manga / webtoon" : k}</option>`).join("")}</select></label>
          <label class="field">Status<select id="aStatus">${allStatuses().map(st => `<option ${st === status ? "selected" : ""}>${esc(st)}</option>`).join("")}</select></label>
          <label class="field">Chapters read<input id="aProg" type="number" min="0" step="any" inputmode="decimal" value="${esc(prog ?? 0)}"></label>
          <label class="field">Total chapters<input id="aTotal" type="number" min="0" step="any" inputmode="decimal" value="${esc(info.total || s?.total || "")}" placeholder="unknown"></label>
        </div>
        <p class="muted">${linked.length ? "✓ Matched to " + esc(linked.join(", ")) : "Not matched to a database. If the title looks wrong, tap Search."}</p>
        <div class="row end"><button class="btn" id="aHist">Just add to Continue reading</button><button class="btn primary" id="aSave">${look.match === "exact" ? "Update in my bank" : "Save to my bank"}</button></div>
      </div>
    </div>`;
  $("sheet").hidden = false;
  const current = () => ({ prog: $("aProg").value, status: $("aStatus").value, kind: $("aKind").value });
  $("aClose").onclick = closeSheet;
  $("aProg").oninput = () => { if (Number($("aProg").value) > 0 && $("aStatus").value === "Plan to Read") $("aStatus").value = "Reading"; };
  const runSearch = async () => {
    const q = $("aQ").value.trim(); if (!q) return;
    $("aResults").innerHTML = `<p class="muted">Searching…</p>`;
    const res = await anilistSearch(q);
    $("aResults").innerHTML = res.length ? res.map((r, i) => `<button class="s btn" data-i="${i}" style="justify-content:flex-start;text-align:left"><b>${esc(r.title)}</b><span class="muted">${esc([r.type, r.year].filter(Boolean).join(" · "))}</span></button>`).join("") : `<p class="muted">Nothing found.</p>`;
    $("aResults").onclick = e => { const b = e.target.closest("[data-i]"); if (!b) return; const k = current(); applyHit(info, res[Number(b.dataset.i)]); paintAdd(info, { ...k, kind: info.kind || k.kind }); };
  };
  $("aFind").onclick = () => { $("aSearch").hidden = !$("aSearch").hidden; $("aQ").value = $("aTitle").value; if (!$("aSearch").hidden) runSearch(); };
  $("aGo").onclick = runSearch;
  const ev = () => ({ host: info.host, title: $("aTitle").value.trim() || info.title, chapter: Number($("aProg").value || 0), url: info.url, cover: info.cover, seriesKey: info.seriesKey || "" });
  $("aHist").onclick = () => {
    const e = ev(); if (!e.title) return;
    closeSheet();
    commit(st => { const m = lookupSeries(st, { ...info, title: e.title }); logHistory(st, e, m.match === "exact" ? "saved" : "not saved", m.match === "exact" ? m.series.id : ""); }, "Added to Continue reading");
  };
  $("aSave").onclick = () => {
    const title = $("aTitle").value.trim(); if (!title) { $("aTitle").focus(); return; }
    const target = look.match === "exact" ? s.id : look.match === "maybe" ? (document.querySelector('input[name="tgt"]:checked')?.value || "") : "";
    const payload = { ...info, title, kind: $("aKind").value, status: $("aStatus").value, progress: Number($("aProg").value || 0),
      total: $("aTotal").value === "" ? null : Number($("aTotal").value), altTitles: info.title && info.title !== title ? [...(info.altTitles || []), info.title] : info.altTitles };
    const e = ev();
    closeSheet();
    commit(st => {
      const r = saveSingle(st, payload, info.host, target);
      logHistory(st, { ...e, title }, r.result === "added" ? "added" : "saved", r.id);
    }, look.match === "exact" ? "Updated in your bank" : "Saved to your bank");
  };
}

// ---------------------------------------------------------------- "Save my list to my bank" (phone bookmark)
async function openAddList(hash) {
  if (/blocked=1/.test(hash)) { toast("That site blocks bookmarks. Use the extension on your computer for it."); return; }
  let payload = null;
  const m = hash.match(/[&?]d=(.*)$/);
  if (m) { try { payload = JSON.parse(decodeURIComponent(m[1])); } catch {} }
  else if (window.opener) {
    payload = await new Promise(res => {
      const t = setTimeout(() => res(null), 20000);
      window.addEventListener("message", e => { if (e.data?.type === "rlb-list" && e.data.payload?.items) { clearTimeout(t); res(e.data.payload); } });
      try { window.opener.postMessage({ type: "rlb-ready" }, "*"); } catch { clearTimeout(t); res(null); }
    });
  }
  if (!payload?.items?.length) { toast("No list arrived. Go back to the site and tap the bookmark again."); return; }
  const items = payload.items.filter(i => i && i.title);
  $("sheetBody").innerHTML = `
    <div class="dhead"><h2>Import ${items.length} titles</h2><button class="x" id="lClose" aria-label="Close">✕</button></div>
    <p class="muted">From ${esc(payload.host || "a site")}. New titles are added. Titles already in your bank with different numbers go to Review, so nothing is overwritten without your Yes.</p>
    <div class="slist" style="max-height:45vh;overflow:auto">${items.slice(0, 80).map(i => `<div class="s"><b>${esc(i.title)}</b><span class="muted">${i.progress != null ? "Ch. " + esc(i.progress) : ""}</span></div>`).join("")}</div>
    <label class="field">These titles are<select id="lKind"><option value="">Detect</option>${KINDS.map(k => `<option value="${k}">${k === "Manga" ? "Manga & webtoons" : k + "s"}</option>`).join("")}</select></label>
    <div class="row end"><button class="btn" id="lCancel">Cancel</button><button class="btn primary" id="lGo">Import into my bank</button></div>`;
  $("sheet").hidden = false;
  $("lClose").onclick = $("lCancel").onclick = closeSheet;
  $("lGo").onclick = () => {
    const k = $("lKind").value;
    const list = items.map(i => (k ? { ...i, kind: k } : i));
    let sum = null;
    closeSheet();
    commit(st => { sum = mergeImport(st, list, payload.host || "unknown"); }).then(() => {
      if (!sum) return;
      const ask = sum.toReview + sum.maybeSame;
      toast(`${sum.added} added · ${sum.unchanged} unchanged${ask ? ` · ${ask} to review` : ""}`);
      if (ask) location.hash = "review";
    });
  };
}

// ---------------------------------------------------------------- sources
function renderSources() {
  const rows = state.sources.map(src => {
    const n = state.series.filter(s => (s.sources || []).some(x => x.host === src.host)).length;
    const st = src.status === "Down" ? ["down", "Down"] : ["up", "Working"];
    const mode = src.blocked ? "Paused" : src.tracking ? "Saves reads + adds new series" : "Saves reads of titles in your bank";
    const d = v => (v ? new Date(v).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "never");
    return `<div class="src">
      <img src="${esc(faviconFor(src.host))}" alt="">
      <div><h3>${esc(src.name || src.host)} <span class="state ${st[0]}">${st[1]}</span></h3>
        <div class="facts"><span>${esc(src.host)}</span><span>${esc(mode)}</span><span><b>${n}</b> titles</span><span>List saved: ${d(src.lastImport)}</span><span>Last read: ${d(src.lastRead)}</span><span>Checked: ${d(src.lastChecked)}</span></div></div>
      <div class="acts">
        <select data-kindsrc="${esc(src.host)}" aria-label="Default type for ${esc(src.host)}"><option value="">Type: detect</option>${KINDS.map(k => `<option value="${k}" ${src.kind === k ? "selected" : ""}>Type: ${k === "Manga" ? "Manga" : k + "s"}</option>`).join("")}</select>
        <button class="btn" data-view="${esc(src.host)}">View titles</button>
        <button class="btn" data-rename="${esc(src.host)}">Rename</button>
        <button class="btn" data-move="${esc(src.host)}">Moved address…</button>
        <button class="btn" data-track="${esc(src.host)}">${src.tracking ? "Stop adding new series" : "Add new series"}</button>
        <button class="btn" data-pause="${esc(src.host)}">${src.blocked ? "Resume" : "Pause"}</button>
      </div></div>`;
  }).join("");
  $("sourceList").innerHTML = rows || `<div class="empty"><h3>No sources yet</h3><p>They appear here when you import or save a list.</p></div>`;
}
$("sourceList").addEventListener("change", e => {
  const sel = e.target.closest("select[data-kindsrc]"); if (!sel) return;
  const h = sel.dataset.kindsrc, k = sel.value;
  commit(st => { const s = st.sources.find(x => x.host === h); if (s) s.kind = k; }, "Saved");
});
$("sourceList").addEventListener("click", async e => {
  const b = e.target.closest("button"); if (!b) return;
  if (b.dataset.view) { ui.src = b.dataset.view; ui.status = "All"; saveUi(); location.hash = "library"; return; }
  if (b.dataset.track) { const h = b.dataset.track; commit(st => { const s = st.sources.find(x => x.host === h); if (s) { s.tracking = !s.tracking; if (s.tracking) s.blocked = false; } }); return; }
  if (b.dataset.pause) { const h = b.dataset.pause; commit(st => { const s = st.sources.find(x => x.host === h); if (s) { s.blocked = !s.blocked; if (s.blocked) s.tracking = false; } }); return; }
  if (b.dataset.rename) {
    const h = b.dataset.rename; const cur = state.sources.find(x => x.host === h);
    const name = await askText(`New name for ${h}`, cur?.name || h); if (!name) return;
    commit(st => { const s = st.sources.find(x => x.host === h); if (s) s.name = name; }, "Renamed");
    return;
  }
  if (b.dataset.move) {
    const from = b.dataset.move;
    const to = (await askText(`New address for ${from} (example: newsite.com). All its titles move over.`, ""))?.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "").toLowerCase();
    if (!to || to === from) return;
    commit(st => {
      for (const s of st.series) for (const x of s.sources || []) if (x.host === from) {
        x.host = to;
        if (x.url) try { const u = new URL(x.url); u.hostname = to; x.url = u.href; } catch {}
      }
      for (const s of st.series) { const seen = new Set(); s.sources = (s.sources || []).filter(x => !seen.has(x.host) && seen.add(x.host)); }
      const old = st.sources.find(x => x.host === from);
      if (!st.sources.find(x => x.host === to)) st.sources.push({ ...old, host: to, name: to === old.name ? to : (old.name === from ? to : old.name), icon: faviconFor(to), status: "Working" });
      st.sources = st.sources.filter(x => x.host !== from);
      if (st.meta.layouts?.[from]) { st.meta.layouts[to] = st.meta.layouts[from]; delete st.meta.layouts[from]; }
    }, `Moved to ${to}`);
  }
});

// ---------------------------------------------------------------- review
function renderReview() {
  const list = [...state.review].sort((a, b) => ts(a.createdAt) - ts(b.createdAt));
  $("bulk").hidden = !list.length;
  if (!list.length) { $("reviewList").innerHTML = `<div class="empty"><h3>All caught up</h3><p>No changes are waiting for you.</p></div>`; return; }
  $("reviewList").innerHTML = list.map(r => {
    const s = state.series.find(x => x.id === r.seriesId) || { title: "(removed)", sources: [] };
    const from = `<div class="from"><img src="${esc(faviconFor(r.host || ""))}" alt="">from ${esc(r.host || "a site")}</div>`;
    if (r.kind === "duplicate") {
      const o = state.series.find(x => x.id === r.otherId) || { title: "(removed)", sources: [] };
      const facts = x => `Ch. ${esc(x.progress ?? 0)}${x.total ? " / " + esc(x.total) : ""} · ${esc(x.status)} · ${(x.sources || []).map(y => esc(y.host)).join(", ") || "no sources"}`;
      const why = { anilistId: "Both are the same AniList entry.", muId: "Both are the same MangaUpdates entry.", malId: "Both are the same MyAnimeList entry.", name: "One's name is listed as another name of the other." }[r.why] || "";
      return `<div class="rv dup"><div class="pair">${coverHtml(s)}</div>${coverHtml(o)}</div></div><div>
        <h3>Same series under two names?</h3>
        <div class="chg"><span><b>${esc(s.title)}</b> · ${facts(s)}</span><span><b>${esc(o.title)}</b> · ${facts(o)}</span></div>
        <div class="from">${esc(why)}</div>
        <div class="row" style="margin-top:8px"><button class="btn primary" data-yes="${esc(r.id)}">Yes, merge into one</button><button class="btn" data-no="${esc(r.id)}">No, they're different</button></div></div></div>`;
    }
    if (r.kind === "match") {
      return `<div class="rv">${coverHtml(s)}</div><div>
        <h3>Same series?</h3>
        <div class="chg"><span>“<b>${esc(r.incoming.title)}</b>” ${r.incoming.progress != null ? `(Ch. ${esc(r.incoming.progress)})` : ""}</span>
          <span>looks like “<b>${esc(s.title)}</b>” in your bank (Ch. ${esc(s.progress ?? 0)}) · ${esc(r.score || "")}% similar</span></div>
        ${from}
        <div class="row" style="margin-top:8px"><button class="btn primary" data-yes="${esc(r.id)}">Yes, same series</button><button class="btn" data-no="${esc(r.id)}">No, add separately</button></div></div></div>`;
    }
    const d = r.diff || {};
    const line = (label, x) => x ? `<span>${label}: ${esc(x.from ?? "—")} → <b>${esc(x.to ?? "—")}</b></span>` : "";
    const flags = (d.flags || []).map(f => f === "lower" ? `<span class="flag">Lower than your bank</span>` : `<span class="flag">Numbering may differ</span>`).join("");
    return `<div class="rv">${coverHtml(s)}</div><div>
      <h3>${esc(s.title)}</h3>
      <div class="chg">${line("Chapters read", d.progress)}${line("Total", d.total)}${line("Status", d.status)}</div>
      ${flags ? `<div>${flags}</div>` : ""}${from}
      <div class="row" style="margin-top:8px"><button class="btn primary" data-yes="${esc(r.id)}">Yes, replace</button><button class="btn" data-no="${esc(r.id)}">No, keep mine</button></div></div></div>`;
  }).join("");
}
$("reviewList").addEventListener("click", e => {
  const b = e.target.closest("button[data-yes],button[data-no]"); if (!b) return;
  const id = b.dataset.yes || b.dataset.no, yes = !!b.dataset.yes;
  commit(st => resolveReview(st, id, yes));
});
async function answerAll(yes) {
  const ids = state.review.map(r => r.id);
  if (!(await ask(`${yes ? "Accept" : "Reject"} all ${ids.length} changes?${yes ? " Lower numbers will replace higher ones too." : ""}`, yes ? "Yes to all" : "No to all"))) return;
  // "match" answers can create new update questions; those stay for you to see.
  commit(st => { for (const id of ids) resolveReview(st, id, yes); }, "Done");
}
$("yesAll").onclick = () => answerAll(true);
$("noAll").onclick = () => answerAll(false);

// ---------------------------------------------------------------- settings
function renderSettings() {
  const custom = state.meta.statuses || [];
  $("customStatuses").innerHTML = custom.map(s => `<span class="tag">${esc(s)}<button data-rmstatus="${esc(s)}" aria-label="Remove">×</button></span>`).join("") || `<span class="muted">None yet.</span>`;
}
$("addStatus").onclick = () => {
  const v = $("newStatus").value.trim(); if (!v) return;
  $("newStatus").value = "";
  commit(st => { st.meta.statuses = [...new Set([...(st.meta.statuses || []), v])]; }, "Status added");
};
$("customStatuses").addEventListener("click", e => {
  const b = e.target.closest("[data-rmstatus]"); if (!b) return;
  const v = b.dataset.rmstatus;
  commit(st => { st.meta.statuses = (st.meta.statuses || []).filter(x => x !== v); });
});
$("dupBtn").onclick = () => {
  let n = 0;
  commit(st => { n = findDuplicates(st); }, null).then(() => toast(n ? `Found ${n} possible duplicate${n === 1 ? "" : "s"}. See Review.` : "No duplicates found."));
};
$("signOutBtn").onclick = async () => { await signOut(); location.hash = ""; location.reload(); };
$("backupBtn").onclick = () => download(`reading-bank-backup-${new Date().toISOString().slice(0, 10)}.json`,
  JSON.stringify({ app: "reading-list-bank", version: 1, exportedAt: nowIso(), state }, null, 1), "application/json");
$("restoreFile").onchange = async e => {
  const f = e.target.files[0]; e.target.value = ""; if (!f) return;
  let data; try { data = JSON.parse(await f.text()); } catch { toast("That isn't a backup file."); return; }
  if (data.app !== "reading-list-bank" || !data.state?.series) { toast("That isn't a Reading Bank backup."); return; }
  if (!(await ask(`Replace your bank (${state.series.length} series) with this backup (${data.state.series.length} series, saved ${new Date(data.exportedAt).toLocaleString()})?`, "Replace"))) return;
  commit(st => { st.series = data.state.series; st.sources = data.state.sources || []; st.review = data.state.review || []; st.meta = { ...st.meta, ...(data.state.meta || {}) }; }, "Backup restored");
};
$("enrichBtn").onclick = async () => { await chrome.runtime.sendMessage({ type: "enrich" }); $("maintNote").textContent = "Started. Covers appear over the next few minutes (refresh to see them)."; };
$("checkBtn").onclick = async () => {
  $("maintNote").textContent = "Checking sites…";
  const r = await chrome.runtime.sendMessage({ type: "checkSites" });
  $("maintNote").textContent = r?.ok ? "Done." : "Check failed.";
  refresh(true);
};

// ---------------------------------------------------------------- export
$("exportBtn").onclick = () => {
  const list = filtered();
  $("sheetBody").innerHTML = `
    <div class="dhead"><h2>Export</h2><button class="x" id="eClose" aria-label="Close">✕</button></div>
    <label class="field">What to export<select id="eScope"><option value="view">What's on screen now (${list.length})</option><option value="all">Everything (${state.series.length})</option></select></label>
    <div class="cards" style="margin-top:10px">
      <div class="card"><h3>Spreadsheet (CSV)</h3><p class="muted">Opens in Excel or Google Sheets.</p><button class="btn primary" data-fmt="csv">Download CSV</button></div>
      <div class="card"><h3>MyAnimeList XML</h3><p class="muted">Import into MyAnimeList, AniList and most tracker apps.</p><button class="btn primary" data-fmt="xml">Download XML</button></div>
      <div class="card"><h3>Full backup</h3><p class="muted">Everything, for restoring or giving to a friend.</p><button class="btn primary" data-fmt="json">Download backup</button></div>
    </div>`;
  $("sheet").hidden = false;
  $("eClose").onclick = closeSheet;
  $("sheetBody").querySelectorAll("[data-fmt]").forEach(b => b.onclick = () => {
    const items = $("eScope").value === "all" ? state.series : list;
    const day = new Date().toISOString().slice(0, 10);
    if (b.dataset.fmt === "csv") download(`reading-bank-${day}.csv`, toCsv(items), "text/csv");
    if (b.dataset.fmt === "xml") download(`reading-bank-mal-${day}.xml`, toMalXml(items), "application/xml");
    if (b.dataset.fmt === "json") $("backupBtn").click();
  });
};
function toCsv(items) {
  const q = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const head = ["Title", "Type", "Status", "Chapters Read", "Total Chapters", "Last Read", "Sources", "Continue Link", "AniList ID", "MyAnimeList ID", "MangaUpdates ID", "Alternate Titles", "Notes"];
  const rows = items.map(s => {
    const latest = [...(s.sources || [])].sort((a, b) => ts(b.lastRead) - ts(a.lastRead))[0];
    return [s.title, kindOf(s), s.status, s.progress, s.total ?? "", s.lastReadAt, (s.sources || []).map(x => x.host).join(" | "), latest?.url || "", s.anilistId, s.malId, s.muId, (s.altTitles || []).join(" | "), s.notes];
  });
  return "﻿" + [head, ...rows].map(r => r.map(q).join(",")).join("\r\n");
}
function toMalXml(items) {
  const map = { "Reading": "Reading", "Completed": "Completed", "On Hold": "On-Hold", "Dropped": "Dropped", "Plan to Read": "Plan to Read", "Re-reading": "Reading" };
  const cd = s => `<![CDATA[${String(s).replace(/]]>/g, "]]]]><![CDATA[>")}]]>`;
  const body = items.map(s => `  <manga>
    <manga_mangadb_id>${esc(s.malId || 0)}</manga_mangadb_id>
    <manga_title>${cd(s.title)}</manga_title>
    <manga_chapters>${esc(s.total || 0)}</manga_chapters>
    <my_read_chapters>${esc(Math.floor(s.progress || 0))}</my_read_chapters>
    <my_status>${map[s.status] || "Reading"}</my_status>
    <my_comments>${cd(s.notes || "")}</my_comments>
    <update_on_import>1</update_on_import>
  </manga>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<myanimelist>\n  <myinfo><user_export_type>2</user_export_type></myinfo>\n${body}\n</myanimelist>\n`;
}
function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  toast(`Downloaded ${name}`);
}

// ---------------------------------------------------------------- small dialogs
function ask(text, yesLabel = "OK") {
  return new Promise(res => {
    $("askText").textContent = text; $("askYes").textContent = yesLabel; $("ask").hidden = false;
    const done = v => { $("ask").hidden = true; res(v); };
    $("askYes").onclick = () => done(true); $("askNo").onclick = () => done(false);
  });
}
function askText(label, value) {
  return new Promise(res => {
    $("askText").innerHTML = `${esc(label)}<input id="askInput" style="width:100%;margin-top:10px" value="${esc(value)}">`;
    $("askYes").textContent = "Save"; $("ask").hidden = false;
    const inp = $("askInput"); inp.focus(); inp.select();
    const done = v => { $("ask").hidden = true; res(v); };
    $("askYes").onclick = () => done(inp.value.trim()); $("askNo").onclick = () => done(null);
    inp.onkeydown = e => { if (e.key === "Enter") done(inp.value.trim()); };
  });
}
let toastT;
function toast(t) { $("toast").textContent = t; $("toast").hidden = false; clearTimeout(toastT); toastT = setTimeout(() => ($("toast").hidden = true), 2600); }

// ---------------------------------------------------------------- gate buttons
$("gateSignIn").onclick = async () => {
  try { await signIn(); location.reload(); } catch (e) { $("gateMsg").textContent = String(e.message || e); }
};
$("gateSaveClient").onclick = async () => {
  const v = $("gateClient").value.trim();
  if (!/\.apps\.googleusercontent\.com$/.test(v)) { $("gateClient").focus(); return; }
  await setClientId(v); location.reload();
};

// Testing hook: lets a local preview render with sample data (never used in the real app).
if (location.search.includes("demo=1") && window.__RLB_DEMO__) {
  state = window.__RLB_DEMO__; bank.id = "demo"; bank.update = async fn => { fn(state); return { state }; }; bank.load = async () => state;
  showApp();
} else start();
