(function () {
  const DATA = window.__ARCH_EXPORT__ || { title: 'Arch Export', navGroups: [], files: [] };
  const fileMap = new Map();
  for (const f of DATA.files || []) {
    fileMap.set(f.path, f.content);
  }

  let currentPath = 'README.md';
  let showRaw = false;
  let searchQuery = '';
  let lbScale = 1;

  function escHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function slugify(text) {
    const clean = text.replace(/`([^`]+)`/g, '$1').replace(/\*+/g, '').trim().toLowerCase();
    return clean
      .replace(/[^\p{L}\p{N}_-]+/gu, '-')
      .replace(/^-+|-+$/g, '') || 'section';
  }

  function resolveRelativePath(baseFile, relUrl) {
    const [pathPart, hashPart] = relUrl.split('#');
    if (!pathPart) {
      return { path: baseFile, hash: hashPart ? decodeURIComponent(hashPart) : '' };
    }
    const baseParts = baseFile.split('/').slice(0, -1);
    const relParts = pathPart.split('/');
    const stack = baseParts.slice();
    for (const seg of relParts) {
      if (!seg || seg === '.') continue;
      if (seg === '..') {
        if (stack.length > 0) stack.pop();
      } else {
        stack.push(seg);
      }
    }
    return {
      path: stack.join('/'),
      hash: hashPart ? decodeURIComponent(hashPart) : '',
    };
  }

  function isExternalUrl(url) {
    return /^(https?:|mailto:)/i.test(url);
  }

  function isSafeUrl(url) {
    if (!url) return false;
    const trimmed = url.trim();
    if (/^(javascript:|data:|vbscript:)/i.test(trimmed)) return false;
    return true;
  }

  function renderInline(raw, baseFile) {
    // 1. Protect inline code spans first
    const codeTokens = [];
    let s = raw.replace(/`([^`]+)`/g, (_, code) => {
      const idx = codeTokens.length;
      codeTokens.push('<code>' + escHtml(code) + '</code>');
      return '\u0000CODE' + idx + '\u0000';
    });

    // 2. Escape remaining HTML
    s = escHtml(s);

    // 3. Images: ![alt](src)
    s = s.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, alt, srcRaw) => {
      const src = srcRaw.trim();
      if (!isSafeUrl(src)) return alt;
      let resolved = src;
      if (!isExternalUrl(src)) {
        const res = resolveRelativePath(baseFile, src);
        resolved = './' + res.path;
      }
      return (
        '<figure class="diagram-figure">' +
        '<img src="' + escHtml(resolved) + '" alt="' + alt + '" data-zoomable="1" onerror="this.closest(\'figure\').style.display=\'none\'" />' +
        '<figcaption class="diagram-hint">点击图片可全屏缩放查看</figcaption>' +
        '</figure>'
      );
    });

    // 4. Links: [label](href)
    s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, hrefRaw) => {
      const href = hrefRaw.trim();
      if (!isSafeUrl(href)) return label;
      if (isExternalUrl(href)) {
        return '<a href="' + escHtml(href) + '" target="_blank" rel="noopener noreferrer">' + label + '</a>';
      }
      const res = resolveRelativePath(baseFile, href);
      const dataAttr = ' data-doc-link="' + escHtml(res.path) + '" data-doc-hash="' + escHtml(res.hash) + '"';
      return '<a href="#' + encodeURI(res.path) + (res.hash ? '#' + encodeURIComponent(res.hash) : '') + '"' + dataAttr + '>' + label + '</a>';
    });

    // 5. Bold / Italic / Strikethrough
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    s = s.replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, '$1<em>$2</em>');

    // 6. Restore inline code tokens
    s = s.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeTokens[Number(idx)] || '');
    return s;
  }

  function splitTableRow(line) {
    let inner = line.trim();
    if (inner.startsWith('|')) inner = inner.slice(1);
    if (inner.endsWith('|') && !inner.endsWith('\\|')) inner = inner.slice(0, -1);
    const cells = [];
    let cur = '';
    for (let i = 0; i < inner.length; i++) {
      if (inner[i] === '\\' && i + 1 < inner.length && inner[i + 1] === '|') {
        cur += '|';
        i++;
      } else if (inner[i] === '|') {
        cells.push(cur.trim());
        cur = '';
      } else {
        cur += inner[i];
      }
    }
    cells.push(cur.trim());
    return cells;
  }

  function parseTableAlign(line) {
    const cells = splitTableRow(line);
    if (cells.length === 0) return null;
    const aligns = [];
    for (const c of cells) {
      if (!/^:?-{3,}:?$/.test(c)) return null;
      if (c.startsWith(':') && c.endsWith(':')) aligns.push('center');
      else if (c.endsWith(':')) aligns.push('right');
      else aligns.push('left');
    }
    return aligns;
  }

  function extractRowAnchor(firstCellRaw) {
    const m = firstCellRaw.match(/`([A-Za-z0-9_-]+)`/);
    return m ? m[1].toLowerCase() : '';
  }

  function renderMarkdown(md, baseFile) {
    const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
    const out = [];
    const toc = [];
    const usedIds = new Set();
    let i = 0;

    function uniqueId(base) {
      let id = base;
      let n = 2;
      while (usedIds.has(id)) {
        id = base + '-' + (n++);
      }
      usedIds.add(id);
      return id;
    }

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      if (!trimmed) { i++; continue; }

      // Fenced code block
      const fence = trimmed.match(/^```([\w-]*)/);
      if (fence) {
        const lang = fence[1] || '';
        const buf = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith('```')) {
          buf.push(lines[i]);
          i++;
        }
        i++;
        out.push('<pre><code class="lang-' + escHtml(lang) + '">' + escHtml(buf.join('\n')) + '</code></pre>');
        continue;
      }

      // Horizontal rule
      if (/^([-*_])\1{2,}$/.test(trimmed)) {
        out.push('<hr />');
        i++;
        continue;
      }

      // Heading
      const heading = line.match(/^(#{1,6})\s+(.+)$/);
      if (heading) {
        const level = heading[1].length;
        const text = heading[2].trim();
        const id = uniqueId(slugify(text));
        const codeIdMatch = text.match(/`([A-Za-z0-9_-]+)`/);
        const altAnchor = codeIdMatch ? ' data-anchor="' + escHtml(codeIdMatch[1].toLowerCase()) + '"' : '';
        if (level === 2 || level === 3) {
          toc.push({ level, id, text: text.replace(/`([^`]+)`/g, '$1') });
        }
        out.push('<h' + level + ' id="' + escHtml(id) + '"' + altAnchor + '>' + renderInline(text, baseFile) + '</h' + level + '>');
        i++;
        continue;
      }

      // Blockquote
      if (trimmed.startsWith('>')) {
        const qLines = [];
        while (i < lines.length && lines[i].trim().startsWith('>')) {
          qLines.push(lines[i].trim().replace(/^>\s?/, ''));
          i++;
        }
        const inner = renderMarkdown(qLines.join('\n'), baseFile).html;
        out.push('<blockquote>' + inner + '</blockquote>');
        continue;
      }

      // GFM Table
      if (trimmed.includes('|') && i + 1 < lines.length) {
        const aligns = parseTableAlign(lines[i + 1]);
        if (aligns) {
          const headers = splitTableRow(lines[i]);
          i += 2;
          const rows = [];
          while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
            rows.push(splitTableRow(lines[i]));
            i++;
          }
          let html = '<div class="table-wrap"><table><thead><tr>';
          headers.forEach((h, idx) => {
            const al = aligns[idx] || 'left';
            html += '<th style="text-align:' + al + '">' + renderInline(h, baseFile) + '</th>';
          });
          html += '</tr></thead><tbody>';
          for (const r of rows) {
            const rowAnchor = r.length > 0 ? extractRowAnchor(r[0]) : '';
            const trAttr = rowAnchor ? ' data-anchor="' + escHtml(rowAnchor) + '"' : '';
            html += '<tr' + trAttr + '>';
            headers.forEach((_, idx) => {
              const al = aligns[idx] || 'left';
              html += '<td style="text-align:' + al + '">' + renderInline(r[idx] || '', baseFile) + '</td>';
            });
            html += '</tr>';
          }
          html += '</tbody></table></div>';
          out.push(html);
          continue;
        }
      }

      // Unordered / Ordered list
      if (/^[-*+]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)) {
        const ordered = /^\d+\.\s+/.test(trimmed);
        const tag = ordered ? 'ol' : 'ul';
        const items = [];
        while (
          i < lines.length &&
          (ordered ? /^\d+\.\s+/.test(lines[i].trim()) : /^[-*+]\s+/.test(lines[i].trim()))
        ) {
          const content = lines[i].trim().replace(ordered ? /^\d+\.\s+/ : /^[-*+]\s+/, '');
          items.push('<li>' + renderInline(content, baseFile) + '</li>');
          i++;
        }
        out.push('<' + tag + '>' + items.join('') + '</' + tag + '>');
        continue;
      }

      // Paragraph
      const pLines = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^(#{1,6}\s|```|>|[-*+]\s|\d+\.\s|([-*_])\2{2,}$)/.test(lines[i].trim())
      ) {
        if (lines[i].includes('|') && i + 1 < lines.length && parseTableAlign(lines[i + 1])) {
          break;
        }
        pLines.push(lines[i].trim());
        i++;
      }
      const pText = pLines.join(' ');
      if (/^!\[[^\]]*\]\([^)]+\)$/.test(pText)) {
        out.push(renderInline(pText, baseFile));
      } else {
        out.push('<p>' + renderInline(pText, baseFile) + '</p>');
      }
    }

    return { html: out.join('\n'), toc };
  }

  const elNav = document.getElementById('nav-tree');
  const elFooter = document.getElementById('sidebar-footer');
  const elContent = document.getElementById('doc-content');
  const elPath = document.getElementById('doc-path');
  const elMeta = document.getElementById('doc-meta');
  const elToc = document.getElementById('toc');
  const elSearch = document.getElementById('search-input');
  const elRawBtn = document.getElementById('btn-raw');
  const elCopyBtn = document.getElementById('btn-copy');
  const elPrintBtn = document.getElementById('btn-print');
  const elSidebar = document.getElementById('sidebar');
  const elBackdrop = document.getElementById('backdrop');
  const elMenuBtn = document.getElementById('btn-menu');
  const elLightbox = document.getElementById('lightbox');
  const elLbImg = document.getElementById('lightbox-img');
  const elLbTitle = document.getElementById('lightbox-title');
  const elToast = document.getElementById('toast');

  let toastTimer = null;
  function showToast(msg) {
    elToast.textContent = msg;
    elToast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => elToast.classList.remove('show'), 2200);
  }

  function closeMobileSidebar() {
    elSidebar.classList.remove('open');
    elBackdrop.classList.remove('open');
  }

  function matchesSearch(item) {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    if (item.title.toLowerCase().includes(q) || item.path.toLowerCase().includes(q)) return true;
    const body = fileMap.get(item.path) || '';
    return body.toLowerCase().includes(q);
  }

  function renderNav() {
    const html = [];
    const overviewActive = currentPath === 'README.md';
    if (!searchQuery.trim() || matchesSearch({ title: '项目总览', path: 'README.md' })) {
      html.push(
        '<div class="nav-group">' +
          '<div class="nav-group-title">总览</div>' +
          '<button type="button" class="nav-item' + (overviewActive ? ' active' : '') + '" data-nav-path="README.md">' +
            '<span>项目总览与决策快照</span><span class="nav-badge">MD</span>' +
          '</button>' +
        '</div>'
      );
    }

    for (const grp of DATA.navGroups || []) {
      const visible = (grp.items || []).filter(matchesSearch);
      if (visible.length === 0) continue;
      html.push('<div class="nav-group"><div class="nav-group-title">' + escHtml(grp.title) + '</div>');
      for (const item of visible) {
        const active = currentPath === item.path;
        const badge = item.hasSvg ? 'SVG' : item.kind.toUpperCase();
        html.push(
          '<button type="button" class="nav-item' + (active ? ' active' : '') + '" data-nav-path="' + escHtml(item.path) + '">' +
            '<span>' + escHtml(item.title) + '</span>' +
            '<span class="nav-badge">' + escHtml(badge) + '</span>' +
          '</button>'
        );
      }
      html.push('</div>');
    }

    if (html.length === 0) {
      html.push('<div style="padding:16px 8px;color:#64748b;font-size:12.5px;">未找到匹配的文档</div>');
    }
    elNav.innerHTML = html.join('');
    elFooter.textContent = '共 ' + fileMap.size + ' 篇标准 Markdown · ' + (DATA.exportedAt || '');
  }

  function scrollToAnchor(anchor) {
    if (!anchor) {
      window.scrollTo({ top: 0, behavior: 'auto' });
      return;
    }
    const key = anchor.toLowerCase();
    let target = document.getElementById(anchor) || document.getElementById(key);
    if (!target) {
      target = elContent.querySelector('[data-anchor="' + CSS.escape(key) + '"]');
    }
    if (!target) {
      const headings = elContent.querySelectorAll('h1, h2, h3, h4');
      for (const h of headings) {
        if (h.id.toLowerCase().includes(key) || (h.textContent || '').toLowerCase().includes(key)) {
          target = h;
          break;
        }
      }
    }
    if (target) {
      const top = target.getBoundingClientRect().top + window.scrollY - 72;
      window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
      target.classList.remove('anchor-flash');
      void target.offsetWidth;
      target.classList.add('anchor-flash');
    }
  }

  function renderCurrent(anchor) {
    const raw = fileMap.get(currentPath);
    elPath.textContent = currentPath;
    elMeta.textContent = DATA.exportedAt ? '导出于 ' + DATA.exportedAt : '';
    elRawBtn.classList.toggle('active', showRaw);
    elRawBtn.textContent = showRaw ? '返回阅读' : '查看源码';

    if (raw === undefined) {
      elContent.innerHTML = '<p>未找到文档：<code>' + escHtml(currentPath) + '</code></p>';
      elToc.innerHTML = '';
      return;
    }

    if (showRaw) {
      elContent.innerHTML = '<pre class="raw-md">' + escHtml(raw) + '</pre>';
      elToc.innerHTML = '';
      window.scrollTo({ top: 0, behavior: 'auto' });
      return;
    }

    const rendered = renderMarkdown(raw, currentPath);
    elContent.innerHTML = rendered.html;

    if (rendered.toc.length > 0) {
      const tocHtml = ['<div class="toc-title">本页目录</div>'];
      for (const item of rendered.toc) {
        tocHtml.push(
          '<a class="toc-link lvl-' + item.level + '" href="#' + encodeURI(currentPath) + '#' + encodeURIComponent(item.id) + '" data-toc-id="' + escHtml(item.id) + '">' +
            escHtml(item.text) +
          '</a>'
        );
      }
      elToc.innerHTML = tocHtml.join('');
    } else {
      elToc.innerHTML = '';
    }

    renderNav();
    scrollToAnchor(anchor || '');
  }

  function navigateTo(docPath, anchor, pushHash) {
    const normalized = fileMap.has(docPath) ? docPath : 'README.md';
    currentPath = normalized;
    if (pushHash) {
      const hashStr = '#' + encodeURI(normalized) + (anchor ? '#' + encodeURIComponent(anchor) : '');
      if (window.location.hash !== hashStr) {
        window.history.pushState(null, '', hashStr);
      }
    }
    closeMobileSidebar();
    renderCurrent(anchor);
  }

  function parseLocationHash() {
    const raw = window.location.hash.replace(/^#/, '');
    if (!raw) return { path: 'README.md', anchor: '' };
    const idx = raw.indexOf('#');
    if (idx >= 0) {
      const p = decodeURI(raw.slice(0, idx));
      const a = decodeURIComponent(raw.slice(idx + 1));
      return { path: fileMap.has(p) ? p : 'README.md', anchor: a };
    }
    const decoded = decodeURI(raw);
    if (fileMap.has(decoded)) {
      return { path: decoded, anchor: '' };
    }
    return { path: currentPath, anchor: decodeURIComponent(raw) };
  }

  // Event bindings
  elNav.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-nav-path]');
    if (!btn) return;
    navigateTo(btn.getAttribute('data-nav-path'), '', true);
  });

  elContent.addEventListener('click', (ev) => {
    const img = ev.target.closest('img[data-zoomable]');
    if (img) {
      lbScale = 1;
      elLbImg.src = img.getAttribute('src') || '';
      elLbImg.alt = img.getAttribute('alt') || '';
      elLbImg.style.transform = 'scale(1)';
      elLbTitle.textContent = img.getAttribute('alt') || '图表预览';
      elLightbox.classList.add('open');
      return;
    }
    const link = ev.target.closest('a[data-doc-link]');
    if (!link) return;
    const targetPath = link.getAttribute('data-doc-link');
    const targetHash = link.getAttribute('data-doc-hash') || '';
    if (fileMap.has(targetPath)) {
      ev.preventDefault();
      showRaw = false;
      navigateTo(targetPath, targetHash, true);
    }
  });

  elToc.addEventListener('click', (ev) => {
    const a = ev.target.closest('[data-toc-id]');
    if (!a) return;
    ev.preventDefault();
    scrollToAnchor(a.getAttribute('data-toc-id') || '');
  });

  elSearch.addEventListener('input', () => {
    searchQuery = elSearch.value;
    renderNav();
  });

  elRawBtn.addEventListener('click', () => {
    showRaw = !showRaw;
    renderCurrent('');
  });

  elCopyBtn.addEventListener('click', async () => {
    const raw = fileMap.get(currentPath) || '';
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(raw);
      } else {
        const ta = document.createElement('textarea');
        ta.value = raw;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      showToast('已复制 ' + currentPath);
    } catch (_) {
      showToast('复制失败，请手动切换源码复制');
    }
  });

  elPrintBtn.addEventListener('click', () => window.print());

  elMenuBtn.addEventListener('click', () => {
    elSidebar.classList.toggle('open');
    elBackdrop.classList.toggle('open');
  });
  elBackdrop.addEventListener('click', closeMobileSidebar);

  function closeLightbox() { elLightbox.classList.remove('open'); }
  document.getElementById('lb-close').addEventListener('click', closeLightbox);
  document.getElementById('lb-zoom-in').addEventListener('click', () => {
    lbScale = Math.min(3, +(lbScale + 0.25).toFixed(2));
    elLbImg.style.transform = 'scale(' + lbScale + ')';
  });
  document.getElementById('lb-zoom-out').addEventListener('click', () => {
    lbScale = Math.max(0.5, +(lbScale - 0.25).toFixed(2));
    elLbImg.style.transform = 'scale(' + lbScale + ')';
  });
  document.getElementById('lb-zoom-reset').addEventListener('click', () => {
    lbScale = 1;
    elLbImg.style.transform = 'scale(1)';
  });
  elLightbox.addEventListener('click', (ev) => {
    if (ev.target === elLightbox || ev.target.classList.contains('lightbox-stage')) {
      closeLightbox();
    }
  });
  window.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') closeLightbox();
  });
  window.addEventListener('hashchange', () => {
    const parsed = parseLocationHash();
    navigateTo(parsed.path, parsed.anchor, false);
  });

  // Initial mount
  const init = parseLocationHash();
  navigateTo(init.path, init.anchor, false);
})();
