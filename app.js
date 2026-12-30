/* "Is your site agent-ready?" checker by Wildcard: UI, fetching and fallbacks. Vanilla JS.
   Fetch order for each file:
     1) direct browser fetch (same-origin targets, or targets that send CORS headers)
     2) public CORS reader r.jina.ai (receives only the public URL)
     3) paste mode */
(function () {
  'use strict';
  var C = window.AEOCore;
  var SITE = 'https://trywildcard.ai';
  var AUDIT = 'https://cal.com/maverick-fraser-n7por2/30min';
  var $ = function (id) { return document.getElementById(id); };
  var MAX_TEXT = 4 * 1024 * 1024; // ignore anything past 4 MB (huge sitemaps)

  function normalizeUrl(raw) {
    var s = String(raw || '').trim();
    if (!s) return null;
    if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
    try { var u = new URL(s); if (!u.hostname || u.hostname.indexOf('.') < 0) return null; return u; } catch (e) { return null; }
  }

  function withTimeout(promiseFactory, ms) {
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var t = setTimeout(function () { if (ctrl) ctrl.abort(); }, ms);
    return promiseFactory(ctrl ? ctrl.signal : undefined).finally(function () { clearTimeout(t); });
  }

  function direct(url) {
    return withTimeout(function (signal) {
      return fetch(url, { method: 'GET', mode: 'cors', credentials: 'omit', redirect: 'follow', cache: 'no-store', signal: signal });
    }, 10000).then(function (r) {
      return r.text().then(function (text) { return { text: text.slice(0, MAX_TEXT), status: r.status, finalUrl: r.url || url, reader: 'direct' }; });
    }).catch(function (e) {
      return { unavailable: true, reason: e && e.name === 'AbortError' ? 'timeout' : 'cors-or-network' };
    });
  }

  function decodeEntities(s) {
    return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
  }
  function unwrapPre(body) {
    var m = /^\s*<html><head><meta name="color-scheme"[^>]*><\/head><body><pre[^>]*>([\s\S]*)<\/pre>\s*<\/body><\/html>\s*$/i.exec(body);
    return m ? decodeEntities(m[1]) : body;
  }

  var jinaLimitedUntil = 0;
  function viaJina(url) {
    if (Date.now() < jinaLimitedUntil) return Promise.resolve({ unavailable: true, reason: 'rate-limited' });
    return withTimeout(function (signal) {
      return fetch('https://r.jina.ai/' + url, { method: 'GET', mode: 'cors', credentials: 'omit', cache: 'no-store', signal: signal, headers: { 'X-Return-Format': 'html' } });
    }, 25000).then(function (r) {
      if (r.status === 429) {
        jinaLimitedUntil = Date.now() + 60000;
        return { unavailable: true, reason: 'rate-limited' };
      }
      if (!r.ok) return { unavailable: true, reason: 'proxy-' + r.status };
      return r.text().then(function (body) {
        var text = unwrapPre(body);
        if (/^\s*\{\s*"error"/i.test(text) && text.length < 500) return { unavailable: true, reason: 'proxy-error' };
        return { text: text.slice(0, MAX_TEXT), status: 200, finalUrl: url, reader: 'jina' };
      });
    }).catch(function () { return { unavailable: true, reason: 'proxy-failed' }; });
  }

  function get(url) {
    return direct(url).then(function (r) {
      if (!r.unavailable) return r;
      return viaJina(url);
    });
  }

  function setStatus(msg, isErr) { var s = $('status'); s.textContent = msg || ''; s.className = 'status' + (isErr ? ' err' : ''); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  async function checkUrl(raw) {
    var u = normalizeUrl(raw);
    if (!u) { setStatus('Please enter a valid website URL, for example https://yourcompany.com', true); return; }
    var origin = u.origin, path = u.pathname || '/';
    $('corsNotice').hidden = true;
    $('checkBtn').disabled = true;
    setStatus('Checking ' + u.href + ' … this usually takes a few seconds.');
    var pageUrl = u.href.split('#')[0];
    var res = await Promise.all([get(origin + '/robots.txt'), get(origin + '/llms.txt'), get(origin + '/sitemap.xml'), get(pageUrl)]);
    var robots = res[0], llms = res[1], sitemap = res[2], html = res[3];

    if (!sitemap.unavailable && (sitemap.status >= 400 || C.looksLikeHtml(sitemap.text))) {
      if (!robots.unavailable && robots.status < 400) {
        var parsed = C.parseRobots(robots.text);
        var declared = parsed.sitemaps[0];
        if (declared) {
          try {
            var dUrl = new URL(declared, origin);
            if (dUrl.origin === origin) { var alt = await get(dUrl.href); if (!alt.unavailable && alt.status < 400) { alt.via = dUrl.href; sitemap = alt; } }
            else { sitemap = { text: dUrl.href, status: 200, via: null, declaredOnly: true }; }
          } catch (e) { /* ignore bad Sitemap line */ }
        }
      }
    }
    $('checkBtn').disabled = false;

    // Bot walls: some sites answer automated readers with a challenge or "not found" page (HTTP 200).
    // Don't score that page as the site; mark page-derived checks unknown instead.
    var botWall = false;
    if (!html.unavailable && html.text != null) {
      var t = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html.text) || [])[1] || '';
      botWall = html.status === 403 || html.status === 429 || html.status === 503 ||
        /please enable js|enable javascript and cookies|just a moment\.\.\.|verify you are (a )?human|access denied|attention required|captcha-delivery|px-captcha|whoops, we couldn't find that/i.test(t + ' ' + html.text.slice(0, 20000)) && html.text.length < 60000;
      if (botWall) html = { unavailable: true, reason: 'bot-wall' };
    }

    var all = [robots, llms, sitemap, html];
    var unavailable = all.filter(function (r) { return r.unavailable; }).length;
    var limited = all.some(function (r) { return r.reason === 'rate-limited'; });
    if (unavailable === 4) {
      setStatus('');
      $('results').hidden = true;
      showCorsNotice(u, true, limited);
      prefillPaste(u);
      return;
    }
    var vias = all.filter(function (r) { return !r.unavailable && r.reader && r.reader !== 'direct'; }).map(function (r) { return r.reader; });
    vias = vias.filter(function (v, i) { return vias.indexOf(v) === i; }).map(function (v) { return v === 'jina' ? 'r.jina.ai' : v; });
    setStatus((unavailable ? 'Done, but ' + unavailable + ' file(s) could not be read.' : 'Done.') + (vias.length ? ' Read through ' + vias.join(', ') + '.' : ''));
    if (limited) {
      showCorsNotice(u, false, true);
      prefillPaste(u);
    } else if (botWall) {
      var n = $('corsNotice'); n.hidden = false;
      n.innerHTML = '<strong>' + esc(u.hostname) + ' answered the checker with a bot-check or error page instead of its homepage.</strong> Page checks (structured data, meta, semantic HTML, pricing, next step) are marked unknown and left out of the score. robots.txt, llms.txt and sitemap results are shown if they could be read. You can open the page, use View Source, and paste the HTML in paste mode.';
    } else if (unavailable) showCorsNotice(u, false, false);
    render(C.score({ url: u.href, path: path, robots: robots, llms: llms, sitemap: sitemap, html: html, mode: 'fetch' }), u.href, 'live');
  }

  function showCorsNotice(u, allBlocked, limited) {
    var o = u.origin;
    var n = $('corsNotice');
    n.hidden = false;
    n.innerHTML = (limited
      ? '<strong>Too many checks in a short time.</strong> The free public reader we use has reached its temporary limit, so ' + (allBlocked ? 'we could not read ' + esc(u.hostname) + '.' : 'we could only read some files on ' + esc(u.hostname) + '. Any files we could not read are left out of the score.') + ' Please wait about a minute and try again, or check your site now by pasting its files below. '
      : allBlocked
      ? '<strong>' + esc(u.hostname) + ' could not be read from your browser.</strong> The site may be down, block automated readers, or not allow cross-site reads. '
      : '<strong>Some files on ' + esc(u.hostname) + ' could not be read.</strong> ')
      + 'You can open each file in a new tab, copy its contents and paste it below: '
      + '<a href="' + esc(o + '/robots.txt') + '" target="_blank" rel="noopener">robots.txt</a> · '
      + '<a href="' + esc(o + '/llms.txt') + '" target="_blank" rel="noopener">llms.txt</a> · '
      + '<a href="' + esc(o + '/sitemap.xml') + '" target="_blank" rel="noopener">sitemap.xml</a> · '
      + '<a href="' + esc(u.href) + '" target="_blank" rel="noopener">page</a> (use View Source for the HTML).';
    $('pasteBox').open = true;
  }

  function prefillPaste(u) { $('pUrl').value = u.href; }
  function pasteVal(id) { var v = $(id).value; return v && v.trim() ? { text: v, status: 200 } : { text: null, status: 404 }; }

  function checkPaste() {
    var input = { robots: pasteVal('pRobots'), llms: pasteVal('pLlms'), sitemap: pasteVal('pSitemap'), html: pasteVal('pHtml'), mode: 'paste' };
    if ([input.robots, input.llms, input.sitemap, input.html].every(function (x) { return x.text == null; })) {
      setStatus('Paste at least one of robots.txt, llms.txt, sitemap.xml or HTML first.', true); return;
    }
    var u = normalizeUrl($('pUrl').value);
    input.path = u ? (u.pathname || '/') : '/';
    $('corsNotice').hidden = true;
    setStatus('Scored pasted content.');
    render(C.score(input), u ? u.href : ($('pUrl').value.trim() || 'pasted content'), 'paste');
  }

  var GROUP_OF = { robots: 'AI crawler access', agents: 'AI crawler access', llms: 'Machine-readable signals', sitemap: 'Machine-readable signals', jsonld: 'Machine-readable signals', canonical: 'Machine-readable signals', meta: 'Machine-readable signals', og: 'Machine-readable signals', lang: 'Machine-readable signals', semantic: 'Page structure & weight', weight: 'Page structure & weight', pricing: 'Agent-buyer journey', nextstep: 'Agent-buyer journey', contact: 'Agent-buyer journey' };
  var ORDER = ['robots', 'agents', 'llms', 'sitemap', 'jsonld', 'canonical', 'meta', 'og', 'lang', 'semantic', 'weight', 'pricing', 'nextstep', 'contact'];

  function checkerBase() {
    var base = location.href.split(/[?#]/)[0].replace(/index\.html$/, '');
    if (!/^https?:/.test(base)) base = 'https://maverickfraser39.github.io/agent-ready-checker/';
    return base;
  }

  function render(r, label, mode) {
    $('results').hidden = false;
    $('scoreNum').textContent = r.score;
    var ring = $('ring');
    ring.style.setProperty('--p', r.score);
    ring.style.setProperty('--ring', r.score >= 75 ? '#1F7A4D' : r.score >= 50 ? '#A8864F' : '#B3261E');
    $('grade').textContent = r.grade;
    var shown = r.checks.filter(function (c) { return c.id.indexOf('agent-') !== 0; });
    var fails = shown.filter(function (c) { return c.status === 'fail'; }).length;
    var warns = shown.filter(function (c) { return c.status === 'warn'; }).length;
    $('resultSummary').textContent = (fails || warns)
      ? fails + ' check(s) failed and ' + warns + ' need attention. Fix the items marked below to make your site easier for AI agents to reach, read and act on.'
      : 'Every check passed. Keep robots.txt, llms.txt, sitemap, structured data and your pricing and next-step links up to date.';
    var host = label; try { host = new URL(label).hostname.replace(/^www\./, ''); } catch (e) {}
    $('resultTitle').textContent = 'Agent-readiness score for ' + host;
    $('resultMeta').textContent = 'Checked: ' + label + (mode === 'paste' ? ' · paste mode' : '') + ' · ' + r.rawPoints + ' / ' + r.maxPoints + ' points' + (r.unknown ? ' · some signals unknown (unreadable or not provided); score is out of the ' + r.maxPoints + ' points that could be checked' : '');

    $('groups').innerHTML = (r.groups || []).map(function (g) {
      return '<div class="group"><div class="gl">' + esc(g.label) + '</div><div class="gv">' + (g.pct == null ? '–' : g.pct + '%') + '</div><div class="bar"><span style="width:' + (g.pct || 0) + '%"></span></div></div>';
    }).join('');

    var list = shown.slice().sort(function (a, b) { return ORDER.indexOf(a.id) - ORDER.indexOf(b.id); });
    var lastGroup = null, out = '';
    list.forEach(function (c) {
      var g = GROUP_OF[c.id];
      if (g && g !== lastGroup) { out += '<li class="grp">' + esc(g) + '</li>'; lastGroup = g; }
      out += '<li><span><span class="pill ' + c.status + '">' + (c.status === 'info' ? 'unknown' : c.status) + '</span></span>'
        + '<span><span class="t">' + esc(c.label) + '</span><div class="d">' + esc(c.detail) + '</div>'
        + (c.fix && c.status !== 'pass' ? '<div class="fix">Fix: ' + esc(c.fix) + '</div>' : '') + '</span>'
        + '<span class="pts">' + (c.max ? c.points + ' / ' + c.max : '') + '</span></li>';
    });
    $('checks').innerHTML = out;

    var rows = r.agents.map(function (a) {
      var st = a.allowed === null ? '<span class="pill info">unknown</span>' : a.allowed ? '<span class="pill pass">allowed</span>' : '<span class="pill fail">blocked</span>';
      return '<tr><td><code>' + esc(a.token) + '</code></td><td>' + esc(a.vendor) + '</td><td>' + esc(a.role) + '</td><td>' + st + '</td><td>' + esc(a.source) + (a.rule ? ' · ' + esc(a.rule) : '') + '</td></tr>';
    }).join('');
    $('agents').innerHTML = '<thead><tr><th>Token</th><th>Operator</th><th>Role</th><th>Access</th><th>Matched via</th></tr></thead><tbody>' + rows + '</tbody>';

    // Share
    var cli = normalizeUrl(label);
    var share = checkerBase() + (cli && mode === 'live' ? '?url=' + encodeURIComponent(cli.href) : '');
    $('shareUrl').value = share;
    var msg = host + ' scored ' + r.score + '/100 on Wildcard\'s "Is your site agent-ready?" checker.';
    $('shareX').href = 'https://x.com/intent/post?text=' + encodeURIComponent(msg) + '&url=' + encodeURIComponent(share);
    $('shareLi').href = 'https://www.linkedin.com/sharing/share-offsite/?url=' + encodeURIComponent(share);
    drawCard(r, host);

    // Badge
    var color = r.score >= 75 ? '1F7A4D' : r.score >= 50 ? 'A8864F' : 'B3261E';
    var badge = 'https://img.shields.io/badge/agent--ready-' + r.score + '%2F100-' + color + '?style=flat&labelColor=1B2A41';
    var link = checkerBase() + '?utm_source=badge&utm_medium=embed&utm_campaign=agent-ready-checker';
    $('badgeImg').src = badge;
    $('badgeImg').alt = 'Agent-ready: ' + r.score + '/100';
    $('badgeHtml').textContent = '<a href="' + link + '" target="_blank" rel="noopener" title="Agent-readiness checked by Wildcard">\n'
      + '  <img src="' + badge + '" alt="Agent-ready: ' + r.score + '/100 (checked by Wildcard)" height="28">\n'
      + '</a>';
    $('badgeMd').textContent = '[![Agent-ready: ' + r.score + '/100 (checked by Wildcard)](' + badge + ')](' + link + ')';

    $('cliCmd').textContent = 'git clone https://github.com/MaverickFraser39/llms-txt-aeo-kit.git\ncd llms-txt-aeo-kit\nnode check-aeo.mjs ' + (cli ? cli.href : 'https://yourcompany.com');

    try { history.replaceState(null, '', mode === 'live' && cli ? '?url=' + encodeURIComponent(cli.href) : location.pathname); } catch (e) {}
    $('results').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /* Result card: 1200x630 PNG drawn in the browser, no server needed. */
  function drawCard(r, host) {
    var cv = $('cardCanvas'); if (!cv || !cv.getContext) return;
    var x = cv.getContext('2d');
    var col = r.score >= 75 ? '#1F7A4D' : r.score >= 50 ? '#A8864F' : '#B3261E';
    x.fillStyle = '#F7F4EE'; x.fillRect(0, 0, 1200, 630);
    x.fillStyle = '#1B2A41'; x.fillRect(0, 0, 1200, 14);
    x.fillStyle = '#7B1E2B'; x.font = '600 26px -apple-system, Segoe UI, Helvetica, Arial, sans-serif';
    x.fillText('IS YOUR SITE AGENT-READY?', 70, 90);
    x.fillStyle = '#1B2A41'; x.font = '800 64px -apple-system, Segoe UI, Helvetica, Arial, sans-serif';
    var h = host.length > 26 ? host.slice(0, 25) + '…' : host;
    x.fillText(h, 70, 170);

    // ring
    var cx = 230, cy = 390, rad = 130;
    x.lineWidth = 30; x.strokeStyle = '#EAE4D9';
    x.beginPath(); x.arc(cx, cy, rad, 0, Math.PI * 2); x.stroke();
    x.strokeStyle = col; x.beginPath(); x.arc(cx, cy, rad, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * r.score / 100); x.stroke();
    x.fillStyle = '#1B2A41'; x.textAlign = 'center'; x.font = '800 92px -apple-system, Segoe UI, Helvetica, Arial, sans-serif';
    x.fillText(String(r.score), cx, cy + 18);
    x.fillStyle = '#5B6675'; x.font = '500 24px -apple-system, Segoe UI, Helvetica, Arial, sans-serif';
    x.fillText('out of 100', cx, cy + 56);
    x.textAlign = 'left';

    var y = 250;
    (r.groups || []).forEach(function (g) {
      x.fillStyle = '#1B2A41'; x.font = '600 28px -apple-system, Segoe UI, Helvetica, Arial, sans-serif';
      x.fillText(g.label, 450, y);
      x.textAlign = 'right'; x.fillText(g.pct == null ? '–' : g.pct + '%', 1130, y); x.textAlign = 'left';
      x.fillStyle = '#EAE4D9'; x.fillRect(450, y + 16, 680, 14);
      x.fillStyle = '#7B1E2B'; x.fillRect(450, y + 16, 680 * ((g.pct || 0) / 100), 14);
      y += 82;
    });
    x.fillStyle = '#3F4A5A'; x.font = '600 28px -apple-system, Segoe UI, Helvetica, Arial, sans-serif';
    x.fillText(r.grade, 70, 585);
    x.textAlign = 'right'; x.fillStyle = '#5B6675'; x.font = '500 24px -apple-system, Segoe UI, Helvetica, Arial, sans-serif';
    x.fillText('maverickfraser39.github.io/agent-ready-checker', 1130, 585); x.textAlign = 'left';
    cv.dataset.host = host;
  }

  function downloadCard() {
    var cv = $('cardCanvas');
    var a = document.createElement('a');
    a.download = 'agent-ready-' + (cv.dataset.host || 'result').replace(/[^a-z0-9.-]/gi, '_') + '.png';
    a.href = cv.toDataURL('image/png');
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
  }

  function copyText(text, btn) {
    var done = function () { var old = btn.textContent; btn.textContent = 'Copied'; setTimeout(function () { btn.textContent = old; }, 1500); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text); done(); });
    else { fallbackCopy(text); done(); }
  }
  function copyFrom(id, btn) { copyText($(id).textContent, btn); }
  function fallbackCopy(text) { var ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); } catch (e) {} document.body.removeChild(ta); }

  document.addEventListener('DOMContentLoaded', function () {
    $('urlForm').addEventListener('submit', function (e) { e.preventDefault(); checkUrl($('urlInput').value); });
    $('demoBtn').addEventListener('click', function () { $('urlInput').value = 'https://trywildcard.ai'; checkUrl('https://trywildcard.ai'); });
    $('pasteBtn').addEventListener('click', checkPaste);
    $('clearBtn').addEventListener('click', function () { ['pUrl', 'pRobots', 'pLlms', 'pSitemap', 'pHtml'].forEach(function (id) { $(id).value = ''; }); });
    document.querySelectorAll('[data-copy]').forEach(function (b) { b.addEventListener('click', function () { copyFrom(b.getAttribute('data-copy'), b); }); });
    $('copyShare').addEventListener('click', function () { copyText($('shareUrl').value, $('copyShare')); });
    $('downloadCard').addEventListener('click', downloadCard);
    var q = new URLSearchParams(location.search).get('url');
    if (q) { $('urlInput').value = q; checkUrl(q); }
  });

  window.AgentReadyChecker = { checkUrl: checkUrl, checkPaste: checkPaste, AUDIT: AUDIT };
})();
