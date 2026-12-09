// Reading List Bank: "Save to my bank" bookmark for phones.
// Reads the page with the same code the Chrome extension uses, then opens your bank with a Save form.
(() => {
// Shared list-reading logic. Used on the live page and on extra pages fetched or opened in the background.
(() => {
  if (window.__rlbExtract) return;

  const noisy = c => /active|hover|selected|focus|open|show|hidden|lazy|loaded|odd|even|first|last|\d/.test(c);
  const sig = el => el.tagName.toLowerCase() + [...el.classList].filter(c => !noisy(c)).sort().map(c => "." + CSS.escape(c)).join("");
  const CH_TEXT = /(?:chapter|chap|ch|episode|ep)\.?\s*#?\s*\d+(?:\.\d+)?|\b\d+(?:\.\d+)?\s*(?:\/|of)\s*\d+/i;
  const CH_LINK = /(?:chapter|chap|ch|episode|ep)[-_/=.]?\d+/i;

  function parseChapter(text) {
    const s = String(text || "").replace(/,/g, "");
    const of = s.match(/(\d+(?:\.\d+)?)\s*(?:\/|of)\s*(\d+(?:\.\d+)?)/i);
    if (of) return { progress: Number(of[1]), total: Number(of[2]) };
    const ch = s.match(/(?:chapter|chap|ch|episode|ep)\.?\s*#?\s*(\d+(?:\.\d+)?)/i);
    if (ch) return { progress: Number(ch[1]), total: null };
    const any = s.match(/(\d+(?:\.\d+)?)/);
    return { progress: any ? Number(any[1]) : null, total: null };
  }

  // ---- learning ----
  function sameSiblings(el) {
    if (!el.parentElement) return 0;
    const s = sig(el);
    return [...el.parentElement.children].filter(c => sig(c) === s).length;
  }
  function commonAncestor(a, b) {
    const set = new Set(); for (let x = a; x; x = x.parentElement) set.add(x);
    for (let x = b; x; x = x.parentElement) if (set.has(x)) return x;
    return a.ownerDocument.body;
  }
  function pathFrom(row, el) {
    const steps = [];
    for (let x = el; x && x !== row; x = x.parentElement) steps.unshift(sig(x));
    return steps.join(" > ");
  }
  // Turns a link like /manga/one-piece.dkw into a pattern ^/manga/[^/]+/?$
  function hrefPattern(href, base) {
    let u; try { u = new URL(href, base); } catch { return ""; }
    const segs = u.pathname.split("/").filter(Boolean);
    if (!segs.length) return "";
    const parts = segs.map((s, i) => (i < segs.length - 1 && /^[a-z][a-z-]{0,24}$/i.test(s) ? s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : "[^/]+"));
    if (parts.every(p => p === "[^/]+") && segs.length < 2) return ""; // too vague
    return `^/${parts.join("/")}/?$`;
  }

  function learn(titleEl, chapEl) {
    let row = commonAncestor(titleEl, chapEl || titleEl);
    if (row === titleEl || row === chapEl) row = row.parentElement;
    while (row && row !== row.ownerDocument.body && sameSiblings(row) < 2) row = row.parentElement;
    const link = titleEl.closest("a") || (row && row !== row?.ownerDocument.body ? row.querySelector("a[href]") : null);
    const chapLink = chapEl?.closest("a");
    const layout = {
      row: row && row !== row.ownerDocument.body ? `${sig(row.parentElement)} > ${sig(row)}` : "",
      title: row && row !== row.ownerDocument.body ? pathFrom(row, titleEl) : "",
      chapter: chapEl && row && row !== row.ownerDocument.body ? pathFrom(row, chapEl) : "",
      link: link ? hrefPattern(link.href, location.href) : "",
      chapterLink: chapLink && CH_LINK.test(chapLink.href) ? "1" : "",
      example: (titleEl.textContent || "").trim().slice(0, 120),
      version: 2,
      learnedAt: new Date().toISOString()
    };
    if (!layout.row && !layout.link) return null;
    return layout;
  }

  // ---- extraction ----
  function q(row, sel) { if (!sel) return null; try { return row.querySelector(sel); } catch { return null; } }
  function abs(u, base) { try { return new URL(u, base).href; } catch { return ""; } }
  function coverIn(row, base, live) {
    const img = row.querySelector("img");
    if (img) {
      const src = img.getAttribute("data-src") || img.getAttribute("data-original") || img.getAttribute("data-lazy-src") ||
                  (img.getAttribute("srcset") || "").split(/\s+/)[0] || img.getAttribute("src") || "";
      const a = abs(src, base);
      if (/^https?:/.test(a)) return a;
    }
    for (const e of row.querySelectorAll("[style*='background']")) {
      const m = (e.getAttribute("style") || "").match(/url\(["']?([^"')]+)/);
      if (m) { const a = abs(m[1], base); if (/^https?:/.test(a)) return a; }
    }
    if (live) {
      const bg = [...row.querySelectorAll("*")].slice(0, 40).map(e => getComputedStyle(e).backgroundImage).find(b => b && b.startsWith("url("));
      const m = bg && bg.match(/url\(["']?(https?:[^"')]+)/);
      if (m) return m[1];
    }
    return "";
  }
  function chapterIn(row, layout) {
    if (layout.chapter) {
      const el = q(row, layout.chapter);
      if (el) return parseChapter(el.textContent);
    }
    const links = [...row.querySelectorAll("a[href]")].filter(a => CH_LINK.test(a.getAttribute("href")));
    if (links.length) {
      const nums = links.map(a => parseChapter(a.textContent).progress ?? Number((a.getAttribute("href").match(/(\d+(?:\.\d+)?)(?!.*\d)/) || [])[1]));
      const n = nums.filter(Number.isFinite);
      if (n.length) return { progress: Math.max(...n), total: null };
    }
    const walker = row.ownerDocument.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      if (CH_TEXT.test(t.nodeValue)) return parseChapter(t.nodeValue.match(CH_TEXT)[0]);
    }
    return { progress: null, total: null };
  }
  function cleanTitle(s) { return String(s || "").replace(/\s+/g, " ").trim(); }

  // Method 1: by the list's look (classes).
  function byLook(layout, doc, base, live) {
    if (!layout.row) return [];
    let rows = []; try { rows = [...doc.querySelectorAll(layout.row)]; } catch {}
    return rows.map(row => {
      const tEl = q(row, layout.title) || row.querySelector("a");
      if (!tEl) return null;
      const title = cleanTitle(tEl.getAttribute("title") || tEl.textContent);
      const ch = chapterIn(row, layout);
      return { title, progress: ch.progress, total: ch.total, url: abs(tEl.closest("a")?.getAttribute("href") || row.querySelector("a")?.getAttribute("href") || "", base), cover: coverIn(row, base, live) };
    }).filter(Boolean);
  }

  // Method 2: by the series link pattern (survives redesigns).
  function byLinks(layout, doc, base, live) {
    if (!layout.link) return [];
    let re; try { re = new RegExp(layout.link); } catch { return []; }
    const match = a => { try { return re.test(new URL(a.getAttribute("href"), base).pathname); } catch { return false; } };
    const key = a => { try { const u = new URL(a.getAttribute("href"), base); return u.pathname.replace(/\/$/, ""); } catch { return ""; } };
    const anchors = [...doc.querySelectorAll("a[href]")].filter(match);
    const groups = new Map();
    for (const a of anchors) { const k = key(a); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(a); }
    const out = [];
    for (const [, as] of groups) {
      let row = as[0];
      while (row.parentElement && row.parentElement !== doc.body) {
        const keys = new Set([...row.parentElement.querySelectorAll("a[href]")].filter(match).map(key));
        if (keys.size > 1) break;
        row = row.parentElement;
      }
      const texts = as.map(a => cleanTitle(a.textContent)).filter(t => t && !CH_TEXT.test(t) || t.length > 30);
      const title = texts.sort((x, y) => y.length - x.length)[0] || cleanTitle(as[0].getAttribute("title")) || cleanTitle(as[0].querySelector("img")?.getAttribute("alt"));
      if (!title) continue;
      const ch = chapterIn(row, layout);
      out.push({ title, progress: ch.progress, total: ch.total, url: abs(as[0].getAttribute("href"), base), cover: coverIn(row, base, live) });
    }
    return out;
  }

  function extract(layout, doc = document, base = location.href) {
    const live = doc === document;
    const a = byLook(layout, doc, base, live);
    const b = byLinks(layout, doc, base, live);
    const hasExample = list => !layout.example || list.some(i => i.title.toLowerCase() === layout.example.toLowerCase());
    // Prefer the method that found more of the list; the link method wins ties when it includes the taught example.
    let best = a;
    if (b.length > a.length || (b.length && b.length === a.length && hasExample(b))) best = b;
    if (!best.length) best = a.length ? a : b;
    const seen = new Set();
    return best.filter(i => {
      const k = i.title.toLowerCase();
      if (!i.title || i.title.length > 300 || seen.has(k)) return false;
      seen.add(k); return true;
    });
  }

  // ---- pagination ----
  function findPages(doc = document, base = location.href) {
    const here = new URL(base);
    const sameSite = a => { try { const u = new URL(a.getAttribute("href"), base); return u.origin === here.origin && u.href.split("#")[0] !== here.href.split("#")[0]; } catch { return false; } };
    const anchors = [...doc.querySelectorAll("a[href]")].filter(sameSite);

    let next = doc.querySelector("a[rel~='next'][href], link[rel~='next'][href]")?.getAttribute("href") || "";
    if (!next) {
      const n = anchors.find(a => /^(next|next page|›|»|>|→|>>)$/i.test(a.textContent.trim()) || /next/i.test(a.getAttribute("aria-label") || ""));
      if (n) next = n.getAttribute("href");
    }
    next = next ? abs(next, base) : "";

    // Numbered page links: work out where the number sits in the address.
    const numbered = anchors.map(a => ({ n: Number(a.textContent.trim()), u: new URL(a.getAttribute("href"), base) }))
      .filter(x => Number.isInteger(x.n) && x.n >= 1 && x.n <= 500 && /^\d+$/.test(String(x.n)));
    let urls = [];
    if (numbered.length) {
      const max = Math.max(...numbered.map(x => x.n));
      const sample = numbered.find(x => x.n === max);
      let template = null;
      for (const [k, v] of sample.u.searchParams) if (v === String(max)) template = n => { const u = new URL(sample.u); u.searchParams.set(k, n); return u.href; };
      if (!template) {
        const segs = sample.u.pathname.split("/");
        const i = segs.lastIndexOf(String(max));
        if (i >= 0) template = n => { const u = new URL(sample.u); const s = [...segs]; s[i] = String(n); u.pathname = s.join("/"); return u.href; };
      }
      if (template && max >= 2) {
        let current = 1;
        for (const [, v] of here.searchParams) if (/^\d+$/.test(v) && template(Number(v)) === here.href) current = Number(v);
        for (let n = 1; n <= max; n++) if (n !== current) urls.push(template(n));
      }
    }
    return { urls, next };
  }

  // ---- button-style pagination (pages that change without a new address) ----
  const NEXT_TEXT = /^(next|next page|›|»|>|→|>>|⟩|❯|following)$/i;
  function visible(el) {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
  }
  function disabled(el) {
    return el.disabled || el.getAttribute("aria-disabled") === "true" || /\bdisabled\b/i.test(el.className) ||
      /\bdisabled\b/i.test(el.parentElement?.className || "");
  }
  const clickable = "a, button, [role=button], li, span, div";
  // The site's "Next" control, if any: a saved one for this site first, then common patterns.
  function findNextControl(layout, doc = document) {
    if (layout?.next) {
      let els = []; try { els = [...doc.querySelectorAll(layout.next.sel)]; } catch {}
      const hit = els.find(e => visible(e) && !disabled(e) && (!layout.next.text || e.textContent.trim() === layout.next.text)) ||
                  els.find(e => visible(e) && !disabled(e));
      if (hit) return hit;
    }
    const cands = [...doc.querySelectorAll(clickable)].filter(e => {
      if (e.children.length > 2) return false;
      const t = e.textContent.trim(), label = e.getAttribute("aria-label") || e.getAttribute("title") || "";
      return NEXT_TEXT.test(t) || (/next/i.test(label) && t.length < 12) || (/(^|[-_ ])next($|[-_ ])/i.test(e.className) && t.length < 12);
    }).filter(e => visible(e) && !disabled(e));
    const innermost = cands.filter(e => !cands.some(o => o !== e && e.contains(o)));
    return innermost.find(e => e.closest("a,button,[role=button]")) || innermost[0] || null;
  }
  // A numbered page control ("2", "3", …) for when there's no Next button.
  function findPageControl(n, doc = document) {
    const els = [...doc.querySelectorAll(clickable)].filter(e => e.children.length <= 1 && e.textContent.trim() === String(n) && visible(e) && !disabled(e));
    const innermost = els.filter(e => !els.some(o => o !== e && e.contains(o)));
    return innermost.find(e => e.closest("a,button,[role=button]")) || innermost[0] || null;
  }
  function controlInfo(el) {
    return { sel: sig(el), text: el.textContent.trim().slice(0, 20) };
  }

  // ---- one series page ("Save this title") ----
  const GENERIC = /^(manga|manhwa|manhua|comic|comics|webtoon|read|read online|home|chapter|chapters|series|novel|latest|bookmarks?|library)$/i;
  const cleanName = t => String(t || "").replace(/\s+/g, " ").replace(/^(read|watch)\s+/i, "")
    .replace(/\s+(?:(?:manga|manhwa|manhua|webtoon|comic)\s+)?(?:online|for free|free online|raw|english)\b.*$/i, "")
    .replace(/\s*[|–—-]\s*[^|–—-]*$/, m => (/manga|read|online|scan|comic|toon/i.test(m) ? "" : m)).trim();
  function jsonLd(doc) {
    const out = [];
    for (const sc of doc.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const walk = o => { if (!o || typeof o !== "object") return; if (Array.isArray(o)) return o.forEach(walk);
          if (o.name && /Book|ComicSeries|CreativeWork|Series|Manga/i.test([].concat(o["@type"] || "").join(" "))) out.push(o);
          if (o["@graph"]) walk(o["@graph"]); };
        walk(JSON.parse(sc.textContent));
      } catch {}
    }
    return out[0] || null;
  }
  function trackerIds(doc) {
    const ids = {};
    for (const a of doc.querySelectorAll("a[href]")) {
      const h = a.href; let m;
      if (!ids.anilistId && (m = h.match(/anilist\.co\/manga\/(\d+)/i))) ids.anilistId = m[1];
      if (!ids.malId && (m = h.match(/myanimelist\.net\/manga\/(\d+)/i))) ids.malId = m[1];
      if (!ids.muId && (m = h.match(/mangaupdates\.com\/series\/([a-z0-9]+)/i))) ids.muId = m[1];
    }
    return ids;
  }
  function bigCover(doc, near) {
    const og = doc.querySelector('meta[property="og:image"]')?.content;
    const imgs = [...doc.querySelectorAll("img")].map(i => ({ i, r: i.getBoundingClientRect() }))
      .filter(({ i, r }) => r.width >= 90 && r.height > r.width * 1.15 && /^https?:/.test(i.currentSrc || i.src))
      .sort((a, b) => {
        const d = x => near ? Math.hypot(x.r.left - near.left, x.r.top - near.top) : 0;
        return (b.r.width * b.r.height - d(b) * 40) - (a.r.width * a.r.height - d(a) * 40);
      });
    return imgs[0] ? (imgs[0].i.currentSrc || imgs[0].i.src) : (/^https?:/.test(og || "") ? og : "");
  }
  function altNamesNear(h) {
    if (!h) return [];
    const box = h.closest("section, article, header, main, div") || h.parentElement;
    const names = [];
    for (const el of box.querySelectorAll("p, div, span, li, h2, h3, small")) {
      if (el.children.length > 8) continue;
      const t = (el.textContent || "").trim();
      if (t.length < 6 || t.length > 600 || t === h.textContent.trim()) continue;
      const parts = t.split(/\s*[\/;｜|]\s*|\s+·\s+/).map(x => x.trim()).filter(x => x.length > 1 && x.length < 120);
      const credit = /^(story|art|author|authors|artist|by|writer|illustrat\w*|publisher|status|genres?|type|released?|year|rating)\b/i;
      if (parts.length >= 2 && parts.every(x => !/\d{3,}|follows|rank|chapter|views/i.test(x) && !credit.test(x))) { names.push(...parts); break; }
    }
    // "Alternative: …" / "Other names: …" labels anywhere on the page
    const label = [...h.ownerDocument.querySelectorAll("h4, h5, h6, b, strong, dt, th, span, div, label")]
      .find(e => e.children.length === 0 && /^(alt(ernative)?( titles?| names?)?|other names?|synonyms|associated names?|also known as)\s*:?$/i.test(e.textContent.trim()));
    if (label) {
      let t = "";
      const inline = label.parentElement.textContent.replace(label.textContent, "").trim();
      if (inline.length > 1 && inline.length < 600) t = inline;
      else { let e = label; while (e && !e.nextElementSibling) e = e.parentElement; t = e?.nextElementSibling?.textContent || ""; }
      names.push(...t.split(/\s*[\/;,|]\s*/).map(x => x.trim()).filter(x => x.length > 1 && x.length < 120));
    }
    return [...new Set(names.map(n => n.replace(/(\.\.\.|…)$/, "").trim()).filter(Boolean))].slice(0, 15);
  }
  // Highest chapter in the page's chapter list (ignores "Ch. 59" in sidebars like Recommended).
  // Rows of one list share the same structure, so they're grouped by the tags/classes above them.
  function latestChapter(doc) {
    const re = /(?:chapter|chap|ch|episode|ep)\.?\s*#?\s*(\d+(?:\.\d+)?)/i;
    const groups = new Map();
    const pathKey = el => { const k = []; for (let x = el, i = 0; x && i < 5; x = x.parentElement, i++) k.push(sig(x)); return k.join("<"); };
    for (const el of doc.querySelectorAll("a, li, div, span, td, p")) {
      if (el.children.length > 6) continue;
      const own = (el.textContent || "").trim();
      if (own.length > 160) continue;
      if ([...el.children].some(c => re.test(c.textContent || ""))) continue;
      let m = own.match(re);
      if (!m && el.tagName === "A" && CH_LINK.test(el.getAttribute("href") || "")) m = (el.getAttribute("href").match(/(\d+(?:\.\d+)?)(?!.*\d)/) || null);
      if (!m) continue;
      const n = Number(m[1]);
      if (!(n > 0 && n < 20000)) continue;
      const key = pathKey(el);
      const g = groups.get(key) || { count: 0, max: 0 };
      g.count++; g.max = Math.max(g.max, n);
      groups.set(key, g);
    }
    const best = [...groups.values()].sort((x, y) => y.count - x.count || y.max - x.max)[0];
    return best ? best.max : null;
  }
  // The biggest text near the top of the page: the title on sites that don't use a heading tag (e.g. MangaDex).
  function headline(doc) {
    const site = (doc.querySelector('meta[property="og:site_name"]')?.content || location.hostname.split(".").slice(-2, -1)[0] || "").toLowerCase();
    let best = null, bestSize = 0;
    for (const el of doc.querySelectorAll("h1, h2, h3, p, div, span, a")) {
      if (el.children.length > 2) continue;
      const t = (el.textContent || "").replace(/\s+/g, " ").trim();
      if (t.length < 3 || t.length > 250 || GENERIC.test(t) || t.toLowerCase() === site) continue;
      if (el.closest("nav, header nav, button, footer, [role=navigation], [role=button]")) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || r.top + scrollY > 1100) continue;
      const fs = parseFloat(getComputedStyle(el).fontSize) || 0;
      if (fs > bestSize + 0.5) { best = el; bestSize = fs; }
    }
    return bestSize >= 20 ? best : null;
  }
  // The line right under the title is usually the English or alternate title.
  function subtitleOf(el) {
    if (!el) return [];
    const box = el.parentElement;
    const kids = box ? [...box.children] : [];
    const after = kids.slice(kids.indexOf(el) + 1, kids.indexOf(el) + 3);
    const credit = /^(story|art|author|authors|artist|by|writer|illustrat\w*|publisher|status|genres?|type|released?|year|rating)\b/i;
    const out = [];
    for (const k of after) {
      const t = (k.textContent || "").replace(/\s+/g, " ").trim();
      const fs = parseFloat(getComputedStyle(k).fontSize) || 0;
      if (t.length > 3 && t.length < 200 && fs >= 14 && !credit.test(t) && !/\d{3,}|follows|views|rank/i.test(t) && !/,\s/.test(t) &&
          !/(?:chapter|chap|ch|episode|ep|vol|volume)\.?\s*#?\s*\d/i.test(t) && k.querySelectorAll("a").length < 2 &&
          !/\b(author|artist|creator|writer|info|by|illustrat\w*|subscribe|follow)\b/i.test(t) && !k.querySelector("a[href*='author'], a[href*='creator'], a[href*='artist']")) out.push(t);
      break;
    }
    return out;
  }
  const vis = el => (el ? (el.innerText || el.textContent || "") : "").replace(/\s+/g, " ").trim();
  function detectSeries(doc = document) {
    const ld = jsonLd(doc);
    const og = doc.querySelector('meta[property="og:title"]')?.content || "";
    const keyOf = t => String(t || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
    const anchor = keyOf(og + " " + doc.title);
    const heads = [...doc.querySelectorAll("h1, h2")].filter(h => { const r = h.getBoundingClientRect(); const t = vis(h); return r.width > 0 && t.length > 1 && t.length < 200 && !GENERIC.test(t); });
    const big = headline(doc);
    const strip = t => cleanName(String(t || "").split(/\s+(?:chapter|ch\.?|episode)\s*\d/i)[0]);
    // Score every candidate: the series name almost always also appears in the page's share/tab title,
    // while things like a genre label ("Romance") don't.
    const scored = [];
    const add = (t, base, el) => { t = strip(t); if (!t || t.length < 2 || GENERIC.test(t)) return;
      const k = keyOf(t); const inAnchor = k.length > 3 && anchor.includes(k);
      scored.push({ t, el, score: base + (inAnchor ? 5 : 0) + Math.min(k.length, 40) / 40 }); };
    if (ld?.name) add(ld.name, 6);
    heads.forEach(h => add(vis(h), h.tagName === "H1" ? 3 : 1, h));
    if (big) add(vis(big), 2, big);
    add(og, 2); add(doc.title, 1);
    scored.sort((a, b) => b.score - a.score);
    const candidates = scored.map(x => x.t);
    const head = scored.find(x => x.el)?.el || big || heads[0];
    const alts = [...new Set([...(ld?.alternateName ? [].concat(ld.alternateName) : []), ...subtitleOf(head), ...altNamesNear(head)])].filter(a => a !== candidates[0]);
    const ldImg = [].concat(ld?.image || [])[0];
    // Type from the page's own labels (a "Light Novel" / "Manhwa" tag near the title), or its address.
    let kind = "";
    const tag = [...doc.querySelectorAll("a, span, div, li, small, b, strong")].slice(0, 4000)
      .map(e => (e.children.length === 0 ? (e.textContent || "").trim() : ""))
      .find(t => /^(light novel|web novel|novel|manga|manhwa|manhua|webtoon|comic|comics)$/i.test(t));
    if (tag) kind = /novel/i.test(tag) ? "Novel" : /comic/i.test(tag) ? "Comic" : "Manga";
    if (!kind && /\bnovels?\b/i.test(location.hostname + location.pathname)) kind = "Novel";
    if (!kind && /\b(light|web)?\s?novel\b/i.test([].concat(ld?.genre || [], ld?.bookFormat || []).join(" "))) kind = "Novel";
    return {
      kind,
      title: candidates[0] || "",
      altTitles: alts,
      cover: (typeof ldImg === "string" ? ldImg : ldImg?.url) || bigCover(doc, head?.getBoundingClientRect()),
      total: latestChapter(doc),
      ...trackerIds(doc),
      url: location.href
    };
  }

  window.__rlbExtract = { learn, extract, findPages, parseChapter, findNextControl, findPageControl, controlInfo, detectSeries };
})();

const readChapter = (() => {
  const DWELL_MS = 0;
  const host = location.hostname.replace(/^www\./, "");
  // The number must stand on its own ("/chapter-12", "/ch/12/", "?chapter=12", "/chapter-12-title"),
  // never be part of a code like "/chapter/605000d" or "/chapter/5ab3".
  const CH_URL = /(?:chapter|chap|ch|episode|ep|capitulo|chapitre)[-_/=.]?(\d+(?:\.\d+)?)(?=$|[/?#&]|[-_][a-z])/i;
  const CH_TITLE = /(?:chapter|chap\.?|ch\.?|episode|ep\.?)\s*#?\s*(\d+(?:\.\d+)?)/i;

  // The part of the address that identifies the series (everything before the chapter part).
  function seriesPath() {
    const path = decodeURIComponent(location.pathname);
    const cut = path.match(/^(.*?)\/(?:chapters?|ch|episodes?|ep|viewer|reader)\/[^/]+\/?$/i);
    if (cut && cut[1]) return cut[1];
    const i = path.search(CH_URL);
    if (i <= 0) return location.pathname.replace(/\/$/, "");
    return path.slice(0, path.lastIndexOf("/", i)).replace(/\/$/, "") || "/";
  }

  function chapterInfo() {
    const path = decodeURIComponent(location.pathname + location.search);
    let m = path.match(CH_URL);
    let chapter = m ? Number(m[1]) : null;
    if (chapter == null) {
      const t = document.title.match(CH_TITLE) || (document.querySelector('meta[property="og:title"]')?.content || "").match(CH_TITLE);
      if (t) chapter = Number(t[1]);
    }
    if (chapter == null || !Number.isFinite(chapter)) return null;
    const title = seriesTitle();
    if (!title) return null;
    const novel = /\bnovels?\b/i.test(host + " " + location.pathname) || /\b(light|web)\s?novel\b/i.test(document.title);
    return { host, url: location.href, title, chapter, cover: coverImage(), seriesKey: seriesPath(), kind: novel ? "Novel" : "" };
  }

  // Words that are never a series name.
  const site = host.split(".").slice(-2, -1)[0] || host;
  const GENERIC = new Set(["manga", "manhwa", "manhua", "comic", "comics", "webtoon", "webtoons", "read", "readonline", "online",
    "home", "chapter", "chapters", "series", "novel", "novels", "mangaonline", "readmanga", "readmangaonline", "latest", "bookmark",
    "bookmarks", "library", "free", "readfree", "reader", "list", "all", "episode", "episodes", "title", "mangalist"]);
  const key = t => String(t || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  function isGeneric(t) {
    const k = key(t);
    return !k || k.length < 2 || GENERIC.has(k) || k === key(site) || k.includes(key(site)) && k.length < key(site).length + 6 ||
      /^(chapter|ch|ep|episode)\d/.test(k) || /^\d+$/.test(k);
  }
  function clean(t) {
    return String(t || "").replace(/\s+/g, " ")
      .replace(/^(read|watch)\s+/i, "")
      .replace(/\s+(?:(?:manga|manhwa|manhua|webtoon|comic)\s+)?(?:online|for free|free online|raw|english|eng)\b.*$/i, "")
      .replace(/\s+(?:manga|manhwa|manhua|webtoon|comic)$/i, "")
      .replace(/\s*[,:–—|-]\s*$/, "").trim();
  }
  function fromHeadline(raw) {
    // "Manga | Solo Leveling Chapter 201 - Site" → the words right before "Chapter 201"
    const segs = String(raw || "").split(/\s+[|–—-]\s+|\s*[|»›]\s*/).map(x => x.trim()).filter(Boolean);
    const at = segs.findIndex(x => CH_TITLE.test(x));
    const pick = [];
    if (at >= 0) {
      const before = clean(segs[at].split(CH_TITLE)[0]);
      if (before) pick.push(before);
      if (at > 0) pick.push(clean(segs[at - 1]));
    }
    pick.push(...segs.map(clean));
    return pick;
  }
  function fromSlug(path) {
    const segs = path.split("/").filter(Boolean);
    let last = segs.reverse().find(x => !/^(read|manga|manhwa|series|comic|comics|title|titles|webtoon|book|novel|m|s|r|\d+|[a-z]{2}(-[a-z]{2})?)$/i.test(x)) || "";
    last = last.replace(/^[a-z0-9]{4,6}-(?=[a-z])/i, m => (/\d/.test(m) ? "" : m)).replace(/\.[a-z0-9]{2,6}$/i, "").replace(/[-_](\d{3,}|[a-z0-9]{6,}\d[a-z0-9]*)$/i, "").replace(/[-_]+/g, " ").trim();
    return last ? last.replace(/\b\w/g, c => c.toUpperCase()) : "";
  }
  let titleFixes = {};

  function seriesTitle() {
    const sp = seriesPath();
    const fixed = titleFixes[sp];
    if (fixed) return fixed;
    const words = t => " " + String(t || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() + " ";
    const anchorText = words(document.title + " | " + (document.querySelector('meta[property="og:title"]')?.content || ""));
    const scored = [];
    const add = (t, base) => {
      t = clean(t);
      if (!t || t.length < 2 || t.length > 160 || isGeneric(t) || CH_TITLE.test(t)) return;
      const w = words(t), n = w.trim().split(" ").length;
      // whole-word match with the tab/share title (so "End of" doesn't match "Legend of")
      const agrees = w.trim().length > 3 && anchorText.includes(w);
      scored.push({ t, score: base + (agrees ? 6 : 0) + (n >= 2 ? 1 : 0) + Math.min(w.length, 40) / 80 });
    };
    // 1) the link back to this series' own page
    if (sp && sp !== "/") {
      for (const a of document.querySelectorAll("a[href]")) {
        let p; try { p = new URL(a.href, location.href); } catch { continue; }
        if (p.hostname.replace(/^www\./, "") !== host) continue;
        if (decodeURIComponent(p.pathname).replace(/\/$/, "") === sp) add(a.getAttribute("title") || a.textContent, 5);
      }
    }
    // 1b) a link to the series page under a different folder
    const slugSeg = sp.split("/").filter(x => x.length > 4 && /[a-z]/i.test(x) && !/^(read|manga|manhwa|series|comic|comics|title|webtoon)$/i.test(x))
      .sort((a, b) => b.length - a.length)[0];
    if (slugSeg) {
      for (const a of document.querySelectorAll("a[href]")) {
        let p; try { p = new URL(a.href, location.href); } catch { continue; }
        const path = decodeURIComponent(p.pathname);
        if (p.hostname.replace(/^www\./, "") !== host || !path.includes("/" + slugSeg) || /\/(chapters?|ch|episodes?|ep)\//i.test(path) || CH_URL.test(path)) continue;
        add(a.getAttribute("title") || a.textContent, 4);
      }
    }
    // 2) breadcrumbs
    for (const e of document.querySelectorAll("[class*='breadcrumb'] a, nav[aria-label*='read' i] a, [itemtype*='BreadcrumbList'] [itemprop='name']")) add(e.textContent, 4);
    // 3) tab and share titles (the words before "Chapter 12")
    for (const t of fromHeadline(document.querySelector('meta[property="og:title"]')?.content)) add(t, 3);
    for (const t of fromHeadline(document.title)) add(t, 3);
    // 4) headings on the page (weakest: readers often have headings like "End of Ch. 411")
    let i = 0;
    for (const h of document.querySelectorAll("h1, h2")) { if (i++ > 8) break; for (const t of fromHeadline(h.innerText || h.textContent)) add(t, 1); }
    // 5) the name in the web address
    add(fromSlug(sp), 1);
    scored.sort((a, b) => b.score - a.score);
    return scored[0]?.t || "";
  }

  function coverImage() {
    const og = document.querySelector('meta[property="og:image"]')?.content || "";
    return /^https?:/.test(og) ? og : "";
  }


  return chapterInfo;
})();
try {
  const X = window.__rlbExtract;
  const info = X.detectSeries();
  const ch = readChapter();
  // On a chapter page the visible "chapters" are just previous/next, so the total isn't taken from it.
  if (ch) { info.title = ch.title || info.title; info.chapter = ch.chapter; info.seriesKey = ch.seriesKey; info.altTitles = []; info.total = null; if (ch.kind) info.kind = ch.kind; }
  info.pageTitle = document.title;
  info.host = location.hostname.replace(/^www\./, "");
  info.url = location.href;
  const target = 'https://kattahuri.github.io/reading-bank/' + "#add&d=" + encodeURIComponent(JSON.stringify(info));
  location.href = target; // same tab: pop-up blockers can't stop it
} catch (e) {
  location.href = 'https://kattahuri.github.io/reading-bank/' + "#add&d=" + encodeURIComponent(JSON.stringify({ url: location.href, pageTitle: document.title }));
}
})();
