/* "Is your site agent-ready?" checker by Wildcard: pure analysis engine (no DOM needed).
   Extends the AEO Bot's 22 Dec 2026 AEO checker with agent-buyer checks (Open Graph,
   semantic HTML, page weight, pricing, next step, contact route, language).
   Same robots.txt semantics as Wildcard's open-source llms-txt-aeo-kit check-aeo.mjs:
   specific User-agent group if present, else User-agent: *, longest-match Allow/Disallow
   (Allow wins ties), with * and $ wildcards. Works in the browser and in Node. */
(function (root) {
  'use strict';

  var AGENTS = [
    { token: 'GPTBot', vendor: 'OpenAI', role: 'Training crawler', weight: 8 },
    { token: 'OAI-SearchBot', vendor: 'OpenAI', role: 'ChatGPT search index', weight: 6 },
    { token: 'ChatGPT-User', vendor: 'OpenAI', role: 'User-triggered fetcher', weight: 3 },
    { token: 'ClaudeBot', vendor: 'Anthropic', role: 'Crawler', weight: 8 },
    { token: 'Claude-SearchBot', vendor: 'Anthropic', role: 'Search crawler', weight: 2 },
    { token: 'Claude-User', vendor: 'Anthropic', role: 'User-triggered fetcher', weight: 2 },
    { token: 'PerplexityBot', vendor: 'Perplexity', role: 'Search crawler', weight: 8 },
    { token: 'Perplexity-User', vendor: 'Perplexity', role: 'User-triggered fetcher', weight: 1 },
    { token: 'Google-Extended', vendor: 'Google', role: 'Gemini / AI control token', weight: 6 },
    { token: 'Applebot-Extended', vendor: 'Apple', role: 'Apple Intelligence control token', weight: 1 }
  ];

  function looksLikeHtml(text) {
    return /^\s*(<!doctype\s+html|<html|<head|<body)/i.test(text || '');
  }

  /* ---------- robots.txt ---------- */
  function parseRobots(text) {
    var groups = [], sitemaps = [], current = null, lastWasAgent = false;
    String(text || '').replace(/^\uFEFF/, '').split(/\r\n|\r|\n/).forEach(function (raw) {
      var line = raw.replace(/#.*$/, '').trim();
      if (!line) return;
      var i = line.indexOf(':');
      if (i < 0) return;
      var field = line.slice(0, i).trim().toLowerCase();
      var value = line.slice(i + 1).trim();
      if (field === 'user-agent') {
        if (!current || !lastWasAgent) { current = { agents: [], rules: [] }; groups.push(current); }
        current.agents.push(value.toLowerCase());
        lastWasAgent = true;
        return;
      }
      lastWasAgent = false;
      if (field === 'sitemap') { if (value) sitemaps.push(value); return; }
      if ((field === 'allow' || field === 'disallow') && current) current.rules.push({ type: field, pattern: value });
    });
    return { groups: groups, sitemaps: sitemaps };
  }

  function groupsFor(parsed, token) {
    var t = token.toLowerCase();
    var specific = parsed.groups.filter(function (g) {
      return g.agents.some(function (a) { return a !== '*' && (a === t || (a.length >= 3 && t.indexOf(a) === 0)); });
    });
    if (specific.length) return { groups: specific, source: 'specific' };
    var star = parsed.groups.filter(function (g) { return g.agents.indexOf('*') >= 0; });
    if (star.length) return { groups: star, source: 'wildcard' };
    return { groups: [], source: 'none' };
  }

  function escapeRe(s) { return s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'); }

  function patternMatches(pattern, path) {
    if (pattern === '') return false; // empty Disallow means allow all; empty Allow matches nothing
    var anchored = pattern.charAt(pattern.length - 1) === '$';
    var body = anchored ? pattern.slice(0, -1) : pattern;
    var re = '^' + body.split('*').map(escapeRe).join('.*') + (anchored ? '$' : '');
    try { return new RegExp(re).test(path); } catch (e) { return path.indexOf(body) === 0; }
  }

  function specificity(pattern) { return pattern.replace(/[*$]/g, '').length + (pattern.slice(-1) === '$' ? 1 : 0); }

  function agentAccess(parsed, token, path) {
    var g = groupsFor(parsed, token);
    var best = null;
    g.groups.forEach(function (grp) {
      grp.rules.forEach(function (r) {
        if (!patternMatches(r.pattern, path)) return;
        var s = specificity(r.pattern);
        if (!best || s > best.s || (s === best.s && r.type === 'allow' && best.type === 'disallow')) {
          best = { s: s, type: r.type, pattern: r.pattern };
        }
      });
    });
    var allowed = !best || best.type === 'allow' || (best.type === 'disallow' && best.pattern === '');
    return { allowed: allowed, source: g.source, rule: best ? (best.type.charAt(0).toUpperCase() + best.type.slice(1) + ': ' + best.pattern) : null };
  }

  /* ---------- HTML ---------- */
  function attr(tag, name) {
    var re = new RegExp('\\s' + name + '\\s*=\\s*("([^"]*)"|\'([^\']*)\'|([^\\s"\'>]+))', 'i');
    var m = re.exec(tag);
    return m ? (m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4]) : null;
  }

  function collectTypes(node, out) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(function (n) { collectTypes(n, out); }); return; }
    var t = node['@type'];
    if (typeof t === 'string') out.push(t);
    else if (Array.isArray(t)) t.forEach(function (x) { if (typeof x === 'string') out.push(x); });
    Object.keys(node).forEach(function (k) { if (k !== '@type') collectTypes(node[k], out); });
  }

  function decodeEntities(s) {
    return String(s).replace(/&#(\d+);/g, function (_, n) { return String.fromCharCode(+n); }).replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
  }

  function analyzeHtml(html) {
    var h = String(html || '');
    var res = { title: null, metaDescription: null, canonical: null, noindex: false, jsonLd: { blocks: 0, invalid: 0, types: [] }, ogTitle: false };
    var t = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(h);
    if (t && t[1].trim()) res.title = decodeEntities(t[1].trim());
    var metas = h.match(/<meta\b[^>]*>/gi) || [];
    metas.forEach(function (m) {
      var name = (attr(m, 'name') || '').toLowerCase();
      var prop = (attr(m, 'property') || '').toLowerCase();
      var content = attr(m, 'content') || '';
      if (name === 'description' && content.trim()) res.metaDescription = content.trim();
      if ((name === 'robots' || name === 'googlebot') && /\bnoindex\b|\bnone\b/i.test(content)) res.noindex = true;
      if (prop === 'og:title') res.ogTitle = true;
    });
    (h.match(/<link\b[^>]*>/gi) || []).forEach(function (l) {
      var rel = (attr(l, 'rel') || '').toLowerCase().split(/\s+/);
      if (rel.indexOf('canonical') >= 0 && !res.canonical) res.canonical = attr(l, 'href');
    });
    var re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi, m;
    var types = [];
    while ((m = re.exec(h))) {
      var type = (attr(' ' + m[1], 'type') || '').toLowerCase();
      if (type !== 'application/ld+json') continue;
      res.jsonLd.blocks++;
      try { collectTypes(JSON.parse(m[2].trim()), types); } catch (e) { res.jsonLd.invalid++; }
    }
    res.jsonLd.types = types.filter(function (x, i) { return types.indexOf(x) === i; });
    return res;
  }


  /* ---------- agent-buyer signals (added 29 Dec 2026) ---------- */
  function stripTags(h) {
    return decodeEntities(String(h || '')
      .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ');
  }

  function anchors(h) {
    var out = [], re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi, m;
    while ((m = re.exec(h))) out.push({ href: attr(' ' + m[1], 'href') || '', text: stripTags(m[2]).trim() });
    (h.match(/<button\b[^>]*>[\s\S]*?<\/button>/gi) || []).forEach(function (b) { out.push({ href: '', text: stripTags(b).trim(), button: true }); });
    return out;
  }

  function analyzeAgentSignals(html) {
    var h = String(html || '');
    var r = { og: {}, lang: null, h1: 0, landmarks: [], headingSkips: 0, bytes: 0, scripts: 0, words: 0,
      textRatio: 0, pricing: { link: null, text: false, schema: false, amount: false },
      nextStep: { link: null, form: false }, contact: { link: null, schema: false },
      imgs: 0, imgsNoAlt: 0, llmsLink: false };
    r.bytes = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(h).length : h.length;
    r.scripts = (h.match(/<script\b/gi) || []).length;
    (h.match(/<meta\b[^>]*>/gi) || []).forEach(function (m) {
      var p = (attr(m, 'property') || attr(m, 'name') || '').toLowerCase();
      if (p.indexOf('og:') === 0 && (attr(m, 'content') || '').trim()) r.og[p.slice(3)] = true;
    });
    var htmlTag = /<html\b[^>]*>/i.exec(h);
    r.lang = htmlTag ? attr(htmlTag[0], 'lang') : null;
    r.h1 = (h.match(/<h1\b/gi) || []).length;
    ['main', 'nav', 'header', 'footer', 'article', 'section'].forEach(function (t) {
      if (new RegExp('<' + t + '\\b', 'i').test(h) || new RegExp('role\\s*=\\s*["\']?' + ({ main: 'main', nav: 'navigation', header: 'banner', footer: 'contentinfo' }[t] || t), 'i').test(h)) r.landmarks.push(t);
    });
    var levels = [], hre = /<h([1-6])\b/gi, hm;
    while ((hm = hre.exec(h))) levels.push(+hm[1]);
    for (var i = 1; i < levels.length; i++) if (levels[i] - levels[i - 1] > 1) r.headingSkips++;
    var text = stripTags(h);
    r.words = text ? text.split(' ').filter(Boolean).length : 0;
    r.textRatio = h.length ? Math.round((text.length / h.length) * 1000) / 10 : 0;
    var links = anchors(h);
    var priceRe = /\b(pricing|prices?|plans?( and|&)? pricing|plans)\b/i;
    var nextRe = /\b(sign[ -]?up|get started|start (a |your )?(free )?trial|free trial|try (it )?free|book (a )?(demo|call|meeting)|request (a )?(demo|quote|proposal)|get (a )?(demo|quote)|contact sales|talk to sales|schedule (a )?(demo|call)|buy now|create (an )?account|register)\b/i;
    var contactRe = /\b(contact( us| sales)?|support|help cent(er|re)|customer service|get in touch)\b/i;
    links.forEach(function (a) {
      var t = a.text, href = a.href;
      if (!r.pricing.link && (priceRe.test(t) || /\/(pricing|plans|prices)(\/|$|\?|#)/i.test(href))) r.pricing.link = (t || href).slice(0, 60);
      if (!r.nextStep.link && (nextRe.test(t) || /\/(signup|sign-up|register|get-started|trial|demo|book|contact-sales|request-demo|quote)(\/|$|\?|#)/i.test(href) || /^(mailto:|tel:)/i.test(href) && /sales|contact/i.test(t))) r.nextStep.link = (t || href).slice(0, 60);
      if (!r.contact.link && (contactRe.test(t) || /\/(contact|support|help)(\/|$|\?|#|-)/i.test(href) || /^mailto:/i.test(href))) r.contact.link = (t || href).slice(0, 60);
      if (/llms\.txt/i.test(href)) r.llmsLink = true;
    });
    r.pricing.text = /\bpricing\b|\bper (month|user|seat)\b|\/mo\b|\bstarting at\b|\bfrom \$/i.test(text);
    r.pricing.amount = /(?:[$€£]\s?\d[\d,.]*|\d[\d,.]*\s?(?:USD|EUR|GBP))/.test(text);
    r.nextStep.form = /<form\b/i.test(h);
    var types = (analyzeHtml(h).jsonLd.types || []).map(function (t) { return t.toLowerCase(); });
    r.pricing.schema = types.some(function (t) { return /^(offer|aggregateoffer|pricespecification|unitpricespecification|offerings)$/.test(t); }) || /"price"\s*:/i.test(h) && /application\/ld\+json/i.test(h);
    r.contact.schema = types.some(function (t) { return /^(contactpoint|postaladdress)$/.test(t); });
    var imgs = h.match(/<img\b[^>]*>/gi) || [];
    r.imgs = imgs.length;
    r.imgsNoAlt = imgs.filter(function (im) { return attr(im, 'alt') == null; }).length;
    return r;
  }

  /* ---------- llms.txt / sitemap ---------- */
  function analyzeLlms(text, status) {
    if (text == null || status === 404 || status === 410) return { state: 'missing' };
    var s = String(text).replace(/^\uFEFF/, '');
    if (!s.trim()) return { state: 'missing' };
    if (looksLikeHtml(s)) return { state: 'html' };
    var lines = s.split(/\r\n|\r|\n/);
    var first = lines.find(function (l) { return l.trim(); }) || '';
    var hasH1 = /^#\s+\S/.test(first.trim());
    var links = (s.match(/\[[^\]]+\]\(https?:\/\/[^)\s]+\)/g) || []).length;
    var hasSummary = lines.some(function (l) { return /^>\s*\S/.test(l.trim()); });
    return { state: 'present', hasH1: hasH1, links: links, hasSummary: hasSummary, title: hasH1 ? first.trim().replace(/^#\s+/, '') : null };
  }

  function analyzeSitemap(text, status, via) {
    if (text == null || status === 404 || status === 410) return { state: 'missing' };
    var s = String(text);
    if (/<sitemapindex[\s>]/i.test(s)) return { state: 'index', count: (s.match(/<sitemap[\s>]/gi) || []).length, via: via };
    if (/<urlset[\s>]/i.test(s)) return { state: 'urlset', count: (s.match(/<url[\s>]/gi) || []).length, via: via };
    if (/^\s*<\?xml/i.test(s) && /<(urlset|sitemapindex)/i.test(s)) return { state: 'urlset', count: 0, via: via };
    if (/\.xml(\.gz)?(\?|$)/i.test(s.trim()) && s.trim().length < 300) return { state: 'declared', via: s.trim() };
    if (looksLikeHtml(s)) return { state: 'html' };
    return { state: 'invalid' };
  }

  /* ---------- scoring ---------- */
  function check(id, label, status, points, max, detail, fix) {
    return { id: id, label: label, status: status, points: Math.round(points * 10) / 10, max: max, detail: detail, fix: fix || null };
  }

  /**
   * input = {
   *   url, path,
   *   robots:  { text, status } | { unavailable: true } | null (not provided),
   *   llms:    same,
   *   sitemap: same,
   *   html:    same,
   *   mode: 'fetch' | 'paste'
   * }
   */
  function score(input) {
    var checks = [], agents = [], path = input.path || '/';
    var robots = input.robots || { unavailable: true };
    var robotsOk = robots.text != null && !robots.unavailable && robots.status !== 404 && robots.status !== 410 && !looksLikeHtml(robots.text);
    var parsed = robotsOk ? parseRobots(robots.text) : { groups: [], sitemaps: [] };
    var robotsUnknown = !!robots.unavailable;

    AGENTS.forEach(function (a) {
      var r;
      if (robotsUnknown) r = { allowed: null, source: 'unknown', rule: null };
      else if (!robotsOk) r = { allowed: true, source: 'no robots.txt', rule: null };
      else r = agentAccess(parsed, a.token, path);
      agents.push({ token: a.token, vendor: a.vendor, role: a.role, allowed: r.allowed, source: r.source, rule: r.rule, weight: a.weight });
    });

    // 1. robots.txt (5)
    if (robotsUnknown) checks.push(check('robots', 'robots.txt readable', 'info', 0, 4, 'robots.txt could not be read.', 'Paste your robots.txt in paste mode.'));
    else if (robotsOk) checks.push(check('robots', 'robots.txt present', 'pass', 4, 4, 'robots.txt found with ' + parsed.groups.length + ' user-agent group(s).'));
    else if (robots.text != null && looksLikeHtml(robots.text)) checks.push(check('robots', 'robots.txt present', 'warn', 1.5, 4, '/robots.txt returns an HTML page instead of plain text.', 'Serve a plain-text robots.txt at /robots.txt.'));
    else checks.push(check('robots', 'robots.txt present', 'warn', 2.5, 4, 'No robots.txt found, so crawlers assume everything is allowed, but you cannot state AI-crawler policy explicitly.', 'Publish a robots.txt that names the AI crawlers you welcome.'));

    // 2. AI agents (45)
    var key = { GPTBot: 'GPTBot allowed', ClaudeBot: 'ClaudeBot allowed', PerplexityBot: 'PerplexityBot allowed', 'Google-Extended': 'Google-Extended allowed (Gemini AI features)' };
    var agentPts = 0, agentMax = 0;
    agents.forEach(function (a) {
      agentMax += a.weight;
      if (a.allowed === true) agentPts += a.weight; else if (a.allowed === null) agentPts += a.weight * 0.5;
    });
    ['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'PerplexityBot', 'Google-Extended'].forEach(function (tok) {
      var a = agents.filter(function (x) { return x.token === tok; })[0];
      var w = 0;
      var label = key[tok] || tok + ' allowed';
      if (a.allowed === null) checks.push(check('agent-' + tok, label, 'info', w * 0.5, w, 'Unknown: robots.txt could not be read.', 'Paste robots.txt in paste mode.'));
      else if (a.allowed) checks.push(check('agent-' + tok, label, 'pass', w, w, 'Allowed for ' + path + ' (' + a.source + (a.rule ? ', ' + a.rule : '') + ').'));
      else checks.push(check('agent-' + tok, label, 'fail', 0, w, 'Blocked for ' + path + ' (' + a.source + (a.rule ? ', ' + a.rule : '') + ').', 'Remove or narrow the Disallow rule for ' + tok + ' if you want AI assistants to read and cite these pages.'));
    });
    agentPts = agentPts * 26 / 45; agentMax = 26;
    var agentsTotal = { points: Math.round(agentPts * 10) / 10, max: agentMax };
    var blocked = agents.filter(function (a) { return a.allowed === false; }).map(function (a) { return a.token; });
    var unknownAgents = agents.filter(function (a) { return a.allowed === null; }).length;
    checks.push(check('agents', 'AI crawler access overall (10 agents, weighted)',
      unknownAgents ? 'info' : blocked.length === 0 ? 'pass' : blocked.length <= 3 ? 'warn' : 'fail',
      agentPts, agentMax,
      unknownAgents ? 'Unknown: robots.txt could not be read.' : blocked.length ? blocked.length + ' of ' + agents.length + ' AI agents/tokens blocked: ' + blocked.join(', ') + '.' : 'All ' + agents.length + ' AI agents and control tokens can access ' + path + '.',
      blocked.length ? 'Welcome the AI crawlers you want citing you (template: robots-ai-crawlers.txt in llms-txt-aeo-kit).' : null));

    // 3. llms.txt (15)
    var ll = input.llms || { unavailable: true };
    if (ll.unavailable) checks.push(check('llms', 'llms.txt published', 'info', 0, 10, 'llms.txt could not be read.', 'Paste your llms.txt in paste mode.'));
    else {
      var L = analyzeLlms(ll.text, ll.status);
      if (L.state === 'missing') checks.push(check('llms', 'llms.txt published', 'fail', 0, 10, 'No llms.txt found at /llms.txt.', 'Publish an llms.txt (see the template in llms-txt-aeo-kit).'));
      else if (L.state === 'html') checks.push(check('llms', 'llms.txt published', 'fail', 0, 10, '/llms.txt returns an HTML page, not a Markdown llms.txt.', 'Serve a Markdown llms.txt as plain text.'));
      else if (!L.hasH1) checks.push(check('llms', 'llms.txt published', 'warn', 5, 10, 'llms.txt exists but does not start with an "# Title" heading (' + L.links + ' link(s)).', 'Start llms.txt with "# Your Company".'));
      else if (L.links === 0) checks.push(check('llms', 'llms.txt published', 'warn', 7, 10, 'llms.txt "' + L.title + '" has no Markdown links.', 'Add curated links to product, docs, comparison and company pages.'));
      else checks.push(check('llms', 'llms.txt published', 'pass', 10, 10, 'llms.txt "' + L.title + '" found with ' + L.links + ' link(s)' + (L.hasSummary ? ' and a summary.' : '.')));
    }

    // 4. HTML-derived checks
    var html = input.html || { unavailable: true };
    var H = (!html.unavailable && html.text != null) ? analyzeHtml(html.text) : null;
    if (!H) {
      checks.push(check('jsonld', 'JSON-LD structured data', 'info', 0, 8, 'Homepage HTML could not be read.', 'Paste the homepage HTML in paste mode.'));
      checks.push(check('canonical', 'Canonical tag', 'info', 0, 4, 'Homepage HTML could not be read.', 'Paste the homepage HTML in paste mode.'));
      checks.push(check('meta', 'Title, meta description & indexability', 'info', 0, 4, 'Homepage HTML could not be read.', 'Paste the homepage HTML in paste mode.'));
    } else {
      var j = H.jsonLd;
      if (j.blocks === 0) checks.push(check('jsonld', 'JSON-LD structured data', 'fail', 0, 8, 'No JSON-LD found in the static HTML.', 'Add Organization, WebSite and SoftwareApplication JSON-LD (template in llms-txt-aeo-kit).'));
      else if (j.invalid === j.blocks) checks.push(check('jsonld', 'JSON-LD structured data', 'fail', 1, 8, j.blocks + ' JSON-LD block(s), all invalid JSON.', 'Fix the JSON syntax in your ld+json blocks.'));
      else if (j.invalid > 0) checks.push(check('jsonld', 'JSON-LD structured data', 'warn', 5, 8, j.blocks + ' JSON-LD block(s), ' + j.invalid + ' invalid; types: ' + (j.types.join(', ') || 'none') + '.', 'Fix the invalid JSON-LD block(s).'));
      else checks.push(check('jsonld', 'JSON-LD structured data', 'pass', 8, 8, j.blocks + ' valid JSON-LD block(s); types: ' + (j.types.join(', ') || 'none') + '.'));

      if (H.canonical) checks.push(check('canonical', 'Canonical tag', 'pass', 4, 4, 'Canonical: ' + H.canonical));
      else checks.push(check('canonical', 'Canonical tag', 'fail', 0, 4, 'No <link rel="canonical"> found.', 'Add a canonical tag pointing at the preferred URL.'));

      var mp = 0, bits = [];
      if (H.title) { mp += 1.5; bits.push('title "' + H.title.slice(0, 70) + '"'); } else bits.push('no <title>');
      if (H.metaDescription) { mp += 1.5; bits.push('meta description present'); } else bits.push('no meta description');
      if (!H.noindex) { mp += 1; bits.push('indexable'); } else bits.push('page is marked noindex');
      checks.push(check('meta', 'Title, meta description & indexability', H.noindex ? 'fail' : mp === 4 ? 'pass' : 'warn', mp, 4, bits.join(', ') + '.', mp < 5 ? 'Give the page a descriptive title and meta description, and remove noindex if AI search should cite it.' : null));
    }

    // 5. sitemap (10)
    var sm = input.sitemap || { unavailable: true };
    if (sm.unavailable) checks.push(check('sitemap', 'sitemap.xml available', 'info', 0, 7, 'sitemap.xml could not be read.', 'Paste your sitemap.xml in paste mode.'));
    else {
      var S = analyzeSitemap(sm.text, sm.status, sm.via);
      if (S.state === 'index' || S.state === 'urlset') checks.push(check('sitemap', 'sitemap.xml available', 'pass', 7, 7, (S.state === 'index' ? 'Sitemap index' : 'Sitemap') + ' found' + (S.via && /^https?:/.test(S.via) ? ' at ' + S.via : '') + (S.count ? ' with ' + S.count + ' entr' + (S.count === 1 ? 'y' : 'ies') : '') + '.'));
      else if (S.state === 'declared') checks.push(check('sitemap', 'sitemap.xml available', 'pass', 5.5, 7, 'Sitemap declared in robots.txt: ' + S.via + '.'));
      else checks.push(check('sitemap', 'sitemap.xml available', 'fail', 0, 7, S.state === 'html' ? 'The sitemap URL returns an HTML page.' : 'No sitemap.xml found.', 'Publish /sitemap.xml and reference it from robots.txt with a Sitemap: line.'));
    }


    // 6. Agent-buyer checks (37 points): can an agent read the page cleanly and find pricing and a next step?
    var A = (!html.unavailable && html.text != null) ? analyzeAgentSignals(html.text) : null;
    var buyerIds = ['og', 'semantic', 'weight', 'pricing', 'nextstep', 'contact', 'lang'];
    if (!A) {
      [['og', 'Open Graph tags', 3], ['semantic', 'Semantic HTML', 7], ['weight', 'Page weight & text content', 6],
       ['pricing', 'Pricing discoverable', 9], ['nextstep', 'Clear next step (sign up, demo, quote, contact)', 7],
       ['contact', 'Contact or support route', 3], ['lang', 'Page language declared', 2]].forEach(function (x) {
        checks.push(check(x[0], x[1], 'info', 0, x[2], 'Page HTML could not be read.', 'Paste the page HTML in paste mode.'));
      });
    } else {
      var ogHave = ['title', 'description', 'image'].filter(function (k) { return A.og[k]; });
      checks.push(check('og', 'Open Graph tags', ogHave.length === 3 ? 'pass' : ogHave.length ? 'warn' : 'fail', ogHave.length, 3,
        ogHave.length ? 'Present: ' + ogHave.map(function (k) { return 'og:' + k; }).join(', ') + '.' : 'No Open Graph tags found.',
        ogHave.length === 3 ? null : 'Add og:title, og:description and og:image so shared links (and link-preview fetchers agents use) show the right summary.'));

      var sem = 0, sb = [];
      if (A.h1 === 1) { sem += 2; sb.push('one H1'); } else if (A.h1 > 1) { sem += 1; sb.push(A.h1 + ' H1s'); } else sb.push('no H1');
      if (A.landmarks.indexOf('main') >= 0) { sem += 2; sb.push('<main> present'); } else sb.push('no <main> landmark');
      var others = ['nav', 'header', 'footer'].filter(function (t) { return A.landmarks.indexOf(t) >= 0; });
      sem += others.length >= 2 ? 2 : others.length;
      sb.push(others.length ? others.map(function (t) { return '<' + t + '>'; }).join(', ') : 'no <nav>/<header>/<footer>');
      if (A.headingSkips === 0) { sem += 1; sb.push('no skipped heading levels'); } else sb.push(A.headingSkips + ' skipped heading level(s)');
      checks.push(check('semantic', 'Semantic HTML', sem >= 6 ? 'pass' : sem >= 3 ? 'warn' : 'fail', sem, 7, sb.join(', ') + '.',
        sem >= 6 ? null : 'Use one H1, a <main> landmark, <nav>/<header>/<footer>, and headings in order so agents can tell content from chrome.'));

      var kb = Math.round(A.bytes / 1024), wp = 0, wb = ['HTML is ' + kb + ' KB', A.scripts + ' script tag(s)', A.words + ' words of visible text (' + A.textRatio + '% of HTML)'];
      wp += kb <= 150 ? 3 : kb <= 500 ? 2 : kb <= 1500 ? 1 : 0;
      wp += A.words >= 300 ? 2 : A.words >= 80 ? 1 : 0;
      wp += A.textRatio >= 10 ? 1 : 0;
      checks.push(check('weight', 'Page weight & text content', wp >= 5 ? 'pass' : wp >= 3 ? 'warn' : 'fail', wp, 6, wb.join(', ') + '.' + (A.words < 80 ? ' Very little text in the static HTML: content may be rendered by JavaScript, which many agents do not run.' : ''),
        wp >= 5 ? null : 'Keep the HTML lean and make sure the key copy (what you sell, pricing, next step) is in the server-rendered HTML.'));

      var pp = 0, pb = [];
      if (A.pricing.link) { pp += 4; pb.push('pricing link "' + A.pricing.link + '"'); }
      if (A.pricing.amount) { pp += 3; pb.push('a price is shown on the page'); } else if (A.pricing.text) { pp += 1.5; pb.push('pricing mentioned in text'); }
      if (A.pricing.schema) { pp += 2; pb.push('Offer/price in structured data'); }
      pp = Math.min(pp, 9);
      if (!pb.length) pb.push('no pricing link, price or Offer markup found on this page');
      checks.push(check('pricing', 'Pricing discoverable', pp >= 7 ? 'pass' : pp >= 3 ? 'warn' : 'fail', pp, 9, pb.join(', ') + '.',
        pp >= 7 ? null : 'Link to a pricing page from the homepage and put prices (or "pricing on request" and what a quote needs) in plain HTML. Add Offer markup if you publish prices.'));

      var np = 0, nb = [];
      if (A.nextStep.link) { np += 5; nb.push('next-step link or button "' + A.nextStep.link + '"'); }
      if (A.nextStep.form) { np += 2; nb.push('a <form> on the page'); }
      if (!nb.length) nb.push('no sign-up, demo, quote or contact action found');
      checks.push(check('nextstep', 'Clear next step (sign up, demo, quote, contact)', np >= 5 ? 'pass' : np >= 2 ? 'warn' : 'fail', np, 7, nb.join(', ') + '.',
        np >= 5 ? null : 'Give agents one obvious next step as a real link or button with descriptive text (e.g. "Start free trial", "Book a demo", "Request a quote").'));

      var cp = (A.contact.link ? 2 : 0) + (A.contact.schema ? 1 : 0);
      checks.push(check('contact', 'Contact or support route', cp >= 2 ? 'pass' : cp ? 'warn' : 'fail', cp, 3,
        (A.contact.link ? 'contact/support link "' + A.contact.link + '"' : 'no contact or support link') + (A.contact.schema ? ', ContactPoint/address in structured data' : '') + '.',
        cp >= 2 ? null : 'Link a contact or support page, and add ContactPoint to your Organization JSON-LD.'));

      checks.push(check('lang', 'Page language declared', A.lang ? 'pass' : 'fail', A.lang ? 2 : 0, 2, A.lang ? 'lang="' + A.lang + '" on <html>.' : 'No lang attribute on <html>.', A.lang ? null : 'Add lang="en" (or the right language) to <html>.'));
    }

    // Groups for the result card.
    var groups = [
      { id: 'access', label: 'AI crawler access', ids: ['robots', 'agents'] },
      { id: 'machine', label: 'Machine-readable signals', ids: ['llms', 'sitemap', 'jsonld', 'canonical', 'meta', 'og', 'lang'] },
      { id: 'page', label: 'Page structure & weight', ids: ['semantic', 'weight'] },
      { id: 'buyer', label: 'Agent-buyer journey', ids: ['pricing', 'nextstep', 'contact'] }
    ];

    // Per-agent rows (id "agent-*") are informational; the combined "agents" row carries the 45 points.
    var known = checks.filter(function (c) { return c.id.indexOf('agent-') !== 0 && c.status !== 'info'; });
    var maxTotal = known.reduce(function (s, c) { return s + c.max; }, 0);
    var total = known.reduce(function (s, c) { return s + c.points; }, 0);
    var pct = maxTotal ? Math.round((total / maxTotal) * 100) : 0;
    var unknown = checks.some(function (c) { return c.status === 'info'; });
    groups.forEach(function (g) {
      var cs = checks.filter(function (c) { return g.ids.indexOf(c.id) >= 0 && c.status !== 'info'; });
      var gm = cs.reduce(function (x, c) { return x + c.max; }, 0), gp = cs.reduce(function (x, c) { return x + c.points; }, 0);
      g.max = gm; g.points = Math.round(gp * 10) / 10; g.pct = gm ? Math.round((gp / gm) * 100) : null;
    });
    return { score: pct, rawPoints: Math.round(total * 10) / 10, maxPoints: maxTotal, grade: grade(pct), checks: checks, agents: agents, agentsTotal: agentsTotal, unknown: unknown, html: H, signals: A, groups: groups };
  }

  function grade(p) {
    if (p >= 90) return 'Agent-ready';
    if (p >= 75) return 'Good: a few gaps';
    if (p >= 50) return 'Partial: agents may miss key signals';
    return 'Weak: hard for AI agents to read and act on';
  }

  var api = { AGENTS: AGENTS, parseRobots: parseRobots, agentAccess: agentAccess, analyzeHtml: analyzeHtml, analyzeLlms: analyzeLlms, analyzeSitemap: analyzeSitemap, analyzeAgentSignals: analyzeAgentSignals, looksLikeHtml: looksLikeHtml, score: score, grade: grade };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.AEOCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
