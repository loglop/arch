use super::ExportNavGroup;
use serde::Serialize;

const SHELL_CSS: &str = include_str!("shell/shell.css");
const SHELL_JS: &str = include_str!("shell/shell.js");

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ShellPayload<'a> {
    title: &'a str,
    preset: Option<&'a str>,
    exported_at: &'a str,
    nav_groups: &'a [ExportNavGroup],
    files: Vec<ShellDocEntry<'a>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ShellDocEntry<'a> {
    path: &'a str,
    content: &'a str,
}

fn escape_html_text(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

pub(crate) fn render_html_shell(
    title: &str,
    preset: Option<&str>,
    exported_at: &str,
    nav_groups: &[ExportNavGroup],
    md_files: &[(String, String)],
) -> String {
    let payload = ShellPayload {
        title,
        preset,
        exported_at,
        nav_groups,
        files: md_files
            .iter()
            .map(|(p, c)| ShellDocEntry {
                path: p.as_str(),
                content: c.as_str(),
            })
            .collect(),
    };
    let raw_json = serde_json::to_string(&payload).unwrap_or_else(|_| "{}".into());
    // Prevent any `</script>` or `<!--` inside Markdown content from breaking inline script
    let safe_json = raw_json
        .replace("</", "<\\/")
        .replace("<!--", "<\\!--");

    let safe_title = escape_html_text(title);
    let preset_html = preset
        .map(|p| format!(r#"<span class="meta-pill">预设: {}</span>"#, escape_html_text(p)))
        .unwrap_or_default();

    format!(
        r##"<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%230f172a'/%3E%3Ctext x='16' y='21' text-anchor='middle' font-family='sans-serif' font-size='15' font-weight='700' fill='%23ffffff'%3Ea%3C/text%3E%3C/svg%3E" />
<title>{safe_title} — arch 离线文档</title>
<style>
{SHELL_CSS}
</style>
</head>
<body>
<header class="app-header">
  <div class="header-left">
    <button id="btn-menu" type="button" class="btn btn-icon mobile-only" aria-label="展开目录">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>
    </button>
    <span class="brand-mark">arch</span>
    <span class="project-title" title="{safe_title}">{safe_title}</span>
    {preset_html}
  </div>
  <div class="header-actions">
    <button id="btn-raw" type="button" class="btn">查看源码</button>
    <button id="btn-copy" type="button" class="btn">复制 Markdown</button>
    <button id="btn-print" type="button" class="btn">打印 / PDF</button>
  </div>
</header>

<div id="backdrop" class="sidebar-backdrop"></div>

<div class="layout">
  <aside id="sidebar" class="sidebar" aria-label="文档目录">
    <div class="sidebar-search">
      <input id="search-input" type="search" class="search-input" placeholder="搜索文档标题或正文..." aria-label="搜索文档" />
    </div>
    <nav id="nav-tree" class="nav-scroll"></nav>
    <div class="sidebar-footer" id="sidebar-footer"></div>
  </aside>

  <main class="main-wrap">
    <article class="doc-card">
      <div class="doc-breadcrumb">
        <span id="doc-path" class="doc-path">README.md</span>
        <span id="doc-meta"></span>
      </div>
      <div id="doc-content" class="md-body"></div>
    </article>
  </main>

  <aside id="toc" class="toc" aria-label="页内目录"></aside>
</div>

<div id="lightbox" class="lightbox" role="dialog" aria-modal="true" aria-label="图片放大预览">
  <div class="lightbox-bar">
    <span id="lightbox-title"></span>
    <div style="display:flex;gap:8px;align-items:center;">
      <button id="lb-zoom-out" type="button" class="btn">缩小</button>
      <button id="lb-zoom-reset" type="button" class="btn">100%</button>
      <button id="lb-zoom-in" type="button" class="btn">放大</button>
      <button id="lb-close" type="button" class="btn">关闭 (Esc)</button>
    </div>
  </div>
  <div class="lightbox-stage">
    <img id="lightbox-img" alt="" />
  </div>
</div>

<div id="toast" class="toast" role="status" aria-live="polite"></div>

<script>window.__ARCH_EXPORT__ = {safe_json};</script>
<script>
{SHELL_JS}
</script>
</body>
</html>
"##
    )
}
