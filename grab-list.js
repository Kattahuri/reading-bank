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

// "Save my list to my bank" bookmark: finds the list on this page (and its other pages), then sends it to your bank.
// Uses window.__rlbExtract (the Chrome extension's list reader), included above this code.
const RLB_APP = "https://kattahuri.github.io/reading-bank/";
const X = window.__rlbExtract;
const host = location.hostname.replace(/^www\./, "");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const STATUSES = ["Reading", "Plan to Read", "Completed", "On Hold", "Dropped", "Re-reading"];
const LS_KEY = "rlb.listLayout";

// ---------- small panel at the bottom of the page ----------
document.getElementById("rlb-panel")?.remove();
const wrap = document.createElement("div");
wrap.id = "rlb-panel";
wrap.style.cssText = "all:initial;position:fixed;left:0;right:0;bottom:0;z-index:2147483647;pointer-events:none";
const root = wrap.attachShadow({ mode: "open" });
root.innerHTML = `<style>
  .bar{pointer-events:auto;font:15px/1.45 -apple-system,system-ui,sans-serif;color:#1d1b29;background:#fff;margin:10px;max-height:70vh;overflow:auto;
       border-radius:16px;box-shadow:0 -6px 40px rgba(20,10,60,.3);padding:16px;border-top:4px solid #5b3df5}
  h3{margin:0 0 6px;font-size:16px} p{margin:4px 0 10px;color:#4a4760}
  .row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
  button,select{font:inherit;border-radius:10px;padding:10px 14px;border:1px solid #d6d2ea;background:#fff;color:#1d1b29}
  .go{background:#5b3df5;color:#fff;border-color:#5b3df5;font-weight:600}
  ul{margin:6px 0 10px;padding:0;list-style:none;max-height:28vh;overflow:auto;border:1px solid #eee;border-radius:10px}
  li{display:flex;justify-content:space-between;gap:10px;padding:6px 10px;border-bottom:1px solid #f2f2f2;font-size:14px}
  li span:last-child{color:#5b3df5;white-space:nowrap}
  .track{height:6px;background:#eee;border-radius:6px;overflow:hidden;margin:8px 0}.track b{display:block;height:100%;background:#5b3df5}
</style><div class="bar" id="bar"></div>`;
document.documentElement.append(wrap);
const bar = root.getElementById("bar");
let stopped = false;
const show = html => (bar.innerHTML = html);
const on = (id, fn) => { const e = root.getElementById(id); if (e) e.onclick = fn; };
const close = () => { stopped = true; wrap.remove(); };

// ---------- finding the list without being taught ----------
function autoLayout() {
  const groups = new Map();
  for (const a of document.querySelectorAll("a[href]")) {
    if (a.closest("nav, header, footer, [role=navigation]")) continue;
    const t = (a.innerText || a.textContent || "").replace(/\s+/g, " ").trim();
    if (t.length < 3 || t.length > 150 || /^(chapter|ch\.?|ep\.?|episode|vol)\s*\d/i.test(t) || /^\d+$/.test(t)) continue;
    let u; try { u = new URL(a.href); } catch { continue; }
    if (u.hostname.replace(/^www\./, "") !== host || /(?:chapter|chap|ch|episode|ep)[-_/=.]?\d/i.test(u.pathname)) continue;
    const segs = u.pathname.split("/").filter(Boolean);
    if (!segs.length) continue;
    const key = segs.length + ":" + segs.slice(0, -1).join("/");
    const g = groups.get(key) || { anchors: [], paths: new Set() };
    g.anchors.push(a); g.paths.add(u.pathname);
    groups.set(key, g);
  }
  const best = [...groups.values()].filter(g => g.paths.size >= 3).sort((x, y) => y.paths.size - x.paths.size)[0];
  if (!best) return null;
  const sample = best.anchors.find(a => (a.innerText || "").trim().length > 3) || best.anchors[0];
  return X.learn(sample, null);
}

// ---------- reading every page ----------
async function loadEverything() {
  let last = -1, same = 0;
  for (let i = 0; i < 15 && same < 2 && !stopped; i++) {
    window.scrollTo(0, document.documentElement.scrollHeight);
    await sleep(700);
    const h = document.documentElement.scrollHeight; same = h === last ? same + 1 : 0; last = h;
  }
  window.scrollTo(0, 0);
}
function progress(text) { show(`<h3>Reading your list…</h3><p>${esc(text)}</p><div class="row"><button id="x">Stop</button></div>`); on("x", close); }

async function collect(layout) {
  progress("Loading every entry on this page.");
  await loadEverything();
  const all = [...X.extract(layout)];
  if (!all.length) return teach("I couldn't find your list on this page.");
  const add = items => { let n = 0; for (const i of items || []) if (!all.some(a => a.title.toLowerCase() === i.title.toLowerCase())) { all.push(i); n++; } return n; };
  let pages = 1;
  const p = X.findPages();
  const fetchPage = async url => {
    const r = await fetch(url, { credentials: "include" });
    const doc = new DOMParser().parseFromString(await r.text(), "text/html");
    return { items: X.extract(layout, doc, url), next: X.findPages(doc, url).next };
  };
  if (p.urls.length) {
    for (const u of p.urls) { if (stopped) return; progress(`Page ${pages + 1} of ${p.urls.length + 1} · ${all.length} found`); let r; try { r = await fetchPage(u); } catch { break; } if (!add(r.items)) break; pages++; await sleep(500); }
  } else if (p.next) {
    let u = p.next; const seen = new Set([location.href]);
    while (u && !seen.has(u) && pages < 100 && !stopped) { seen.add(u); progress(`Page ${pages + 1} · ${all.length} found`); let r; try { r = await fetchPage(u); } catch { break; } if (!add(r.items)) break; pages++; u = r.next; await sleep(500); }
  }
  if (pages === 1 && !stopped) {
    // pages that are buttons: click through them right here
    for (let i = 0; i < 100 && !stopped; i++) {
      let c = X.findNextControl(layout) || X.findPageControl(pages + 1);
      if (!c) break;
      c = c.closest("a,button,[role=button]") || c;
      const a = c.closest("a[href]"); if (a && !/^(#|javascript:)/i.test(a.getAttribute("href") || "#")) break;
      const before = X.extract(layout).slice(0, 3).map(x => x.title).join("|");
      progress(`Page ${pages + 1} · ${all.length} found`);
      c.click();
      let changed = false;
      for (let t = 0; t < 12000 && !stopped; t += 300) { await sleep(300); const now = X.extract(layout).slice(0, 3).map(x => x.title).join("|"); if (now && now !== before) { changed = true; break; } }
      if (!changed) break;
      await sleep(500);
      if (!add(X.extract(layout))) break;
      pages++;
    }
  }
  if (stopped) return;
  confirm(all, pages, layout);
}

function confirm(items, pages, layout) {
  show(`<h3>Found ${items.length} series${pages > 1 ? ` across ${pages} pages` : ""}</h3>
    <ul>${items.slice(0, 50).map(i => `<li><span>${esc(i.title)}</span><span>${i.progress != null ? "Ch. " + esc(i.progress) : ""}</span></li>`).join("")}</ul>
    <div class="row" style="margin-bottom:10px"><select id="st"><option value="">Keep current status (new → Reading)</option>${STATUSES.map(s => `<option>${s}</option>`).join("")}</select></div>
    <div class="row"><button class="go" id="send">Send to my bank</button><button id="re">Wrong list? Tap a title</button><button id="x">Cancel</button></div>`);
  on("x", close);
  on("re", () => teach("Tap the title of any series in your list."));
  on("send", () => {
    try { localStorage.setItem(LS_KEY, JSON.stringify(layout)); } catch {}
    const st = root.getElementById("st").value;
    const payload = { host, items: items.map(i => ({ title: i.title, progress: i.progress, total: i.total, url: i.url, cover: i.cover, status: st || undefined })) };
    send(payload);
  });
}

// Opens your bank in this tab with the list (titles, chapters and statuses) in the address.
function send(payload) {
  const small = { host: payload.host, items: payload.items.map(i => {
    const o = { title: i.title }; if (i.progress != null) o.progress = i.progress; if (i.total) o.total = i.total; if (i.status) o.status = i.status; return o; }) };
  show(`<h3>Opening your bank…</h3><p>Sign in there if it asks.</p>`);
  location.href = RLB_APP + "#addlist&d=" + encodeURIComponent(JSON.stringify(small));
}

// Fallback: you tap one title and it learns the list from that.
function teach(msg) {
  show(`<h3>Tap one series title</h3><p>${esc(msg)} Tap the <b>title of any series</b> in your list.</p><div class="row"><button id="x">Cancel</button></div>`);
  on("x", close);
  const pick = e => {
    if (e.composedPath().includes(wrap)) return;
    e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
    document.removeEventListener("click", pick, true);
    const layout = X.learn(e.target, null);
    if (!layout) return teach("That didn't look like part of a list.");
    collect(layout);
  };
  document.addEventListener("click", pick, true);
}

// ---------- start ----------
let saved = null; try { saved = JSON.parse(localStorage.getItem(LS_KEY) || "null"); } catch {}
const layout = (saved && X.extract(saved).length >= 2 && saved) || autoLayout();
if (layout) collect(layout); else teach("I couldn't find your list on my own.");

})();
