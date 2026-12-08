use crate::{SourceSpan, WorkspaceMeta};
use serde::{Deserialize, Serialize};

/// 默认 Git 代码托管主机（未在 `workspace` 中显式配置 `git_host` 时生效）。
pub const DEFAULT_GIT_HOST: &str = "https://github.com";

/// 代码仓库配置（支持 GitHub 与企业 GHE，用于将代码锚点解析为精确行号范围跳转链接）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoDef {
    /// 仓库别名（如 `backend`、`customer` 或单仓缺省 `default`）
    pub name: String,
    /// 标准化后的仓库基础地址（如 `https://github.com/org/repo` 或 `https://ghe.example.com/org/repo`）
    pub url: String,
    /// 默认分支 / Tag / Commit SHA（省略时默认 `"main"`）
    #[serde(rename = "ref", default = "default_repo_ref")]
    pub git_ref: String,
    /// 可选公共子目录前缀（如 `"src/main/java"`），拼接相对路径时自动补齐
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub root: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub span: Option<SourceSpan>,
}

fn default_repo_ref() -> String {
    "main".to_string()
}

/// 解析后的结构化代码锚点（统一服务于图谱、时序、ER、时间轴、表格、文档与看板）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodeAnchorIr {
    /// 原始声明字符串
    pub raw: String,
    /// 紧凑展示名称（通常为文件名或原始文本，如 `VAService.java`）
    pub label: String,
    /// 命中的仓库别名（直接 URL 或纯文本降级项为 `None`）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repo: Option<String>,
    /// 实际生效的分支 / Tag / Commit
    #[serde(rename = "ref", default, skip_serializing_if = "Option::is_none")]
    pub git_ref: Option<String>,
    /// 仓库内标准化相对路径（已拼接可选 `root` 前缀，不带前导 `/`）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    /// 起始行号（1-based）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_start: Option<u32>,
    /// 结束行号（1-based，仅区间存在时有值）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_end: Option<u32>,
    /// 生成的 GitHub / GHE 可跳转链接（`https://.../blob/{ref}/{path}#L{start}-L{end}`）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

impl CodeAnchorIr {
    /// 格式化行号范围短标（如 `L1851` 或 `L1851-L1983`）。
    pub fn line_badge(&self) -> Option<String> {
        match (self.line_start, self.line_end) {
            (Some(s), Some(e)) if e > s => Some(format!("L{s}-L{e}")),
            (Some(s), _) => Some(format!("L{s}")),
            _ => None,
        }
    }

    /// 组合紧凑显示标题（如 `VAService.java:L1851-L1983`）。
    pub fn display_with_lines(&self) -> String {
        match self.line_badge() {
            Some(lb) => format!("{}:{lb}", self.label),
            None => self.label.clone(),
        }
    }
}

/// 代码锚点校验诊断（由编译器转成带行列号的 `Diagnostic`）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CodeAnchorDiag {
    pub severity: &'static str,
    pub message: String,
}

/// 标准化 `git_host` 配置值（仅允许 `http://` / `https://`，去除尾部斜杠）。
pub fn normalize_git_host(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("git_host cannot be empty".into());
    }
    if trimmed.chars().any(char::is_whitespace) {
        return Err(format!("git_host '{trimmed}' must not contain whitespace"));
    }
    let lower = trimmed.to_ascii_lowercase();
    if !lower.starts_with("https://") && !lower.starts_with("http://") {
        return Err(format!(
            "git_host '{trimmed}' must start with https:// or http://"
        ));
    }
    let after_scheme = trimmed.split_once("://").map(|(_, rest)| rest).unwrap_or("");
    if after_scheme.is_empty() || after_scheme.starts_with('/') {
        return Err(format!("git_host '{trimmed}' is missing a valid hostname"));
    }
    Ok(trimmed.to_string())
}

/// 将仓库声明值（完整 URL 或 `owner/repo` 简写）结合可选 `git_host` 标准化为仓库根 URL。
pub fn normalize_repo_url(raw_url: &str, git_host: Option<&str>) -> Result<String, String> {
    let trimmed = raw_url.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("Repository url cannot be empty".into());
    }
    if trimmed.chars().any(char::is_whitespace) {
        return Err(format!(
            "Repository url '{trimmed}' must not contain whitespace"
        ));
    }
    let stripped = trimmed.strip_suffix(".git").unwrap_or(trimmed).trim_end_matches('/');
    let lower = stripped.to_ascii_lowercase();

    if lower.starts_with("https://") || lower.starts_with("http://") {
        let after_scheme = stripped.split_once("://").map(|(_, rest)| rest).unwrap_or("");
        if after_scheme.is_empty() || !after_scheme.contains('/') {
            return Err(format!(
                "Repository url '{stripped}' must include host and repository path (e.g. https://github.com/org/repo)"
            ));
        }
        return Ok(stripped.to_string());
    }

    if stripped.contains("://") {
        return Err(format!(
            "Unsupported repository url scheme in '{stripped}'; only https:// and http:// are allowed"
        ));
    }

    let rel = stripped.trim_start_matches('/');
    if !rel.contains('/') || rel.split('/').any(|seg| seg.is_empty() || seg == "..") {
        return Err(format!(
            "Repository shorthand '{stripped}' must be in 'owner/repo' format or a full https:// URL"
        ));
    }
    let host = match git_host {
        Some(h) => normalize_git_host(h)?,
        None => DEFAULT_GIT_HOST.to_string(),
    };
    Ok(format!("{host}/{rel}"))
}

/// 标准化仓库内相对路径，拦截 `..` 路径穿越。
fn normalize_rel_path(raw: &str) -> Result<String, String> {
    let replaced = raw.trim().replace('\\', "/");
    let mut parts: Vec<&str> = Vec::new();
    for seg in replaced.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            return Err(format!("Code path '{raw}' must not contain '..' traversal"));
        }
        parts.push(seg);
    }
    if parts.is_empty() {
        return Err(format!("Code path '{raw}' resolved to an empty path"));
    }
    Ok(parts.join("/"))
}

/// 拼接仓库 `root` 前缀与相对路径。
fn join_repo_path(root: Option<&str>, rel: &str) -> Result<String, String> {
    let clean_rel = normalize_rel_path(rel)?;
    if let Some(r) = root {
        let trimmed_root = r.trim();
        if !trimmed_root.is_empty() {
            let clean_root = normalize_rel_path(trimmed_root)?;
            return Ok(format!("{clean_root}/{clean_rel}"));
        }
    }
    Ok(clean_rel)
}

/// 对 URL 路径片段执行轻量百分号编码（保留 `/`、`-`、`_`、`.`、`~` 与字母数字）。
fn encode_url_path(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    for b in path.bytes() {
        let keep = b.is_ascii_alphanumeric() || matches!(b, b'/' | b'-' | b'_' | b'.' | b'~');
        if keep {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

/// 构造 GitHub / 企业 GHE `blob` 精确行号跳转链接。
pub fn build_blob_url(
    repo_url: &str,
    git_ref: &str,
    rel_path: &str,
    line_start: Option<u32>,
    line_end: Option<u32>,
) -> String {
    let base = repo_url.trim().trim_end_matches('/');
    let encoded_ref = encode_url_path(git_ref.trim());
    let encoded_path = encode_url_path(rel_path.trim_start_matches('/'));
    let mut url = format!("{base}/blob/{encoded_ref}/{encoded_path}");
    match (line_start, line_end) {
        (Some(s), Some(e)) if e > s => url.push_str(&format!("#L{s}-L{e}")),
        (Some(s), _) => url.push_str(&format!("#L{s}")),
        _ => {}
    }
    url
}

/// 从字符串末尾剥离行号/行号范围后缀（支持 `:10`、`:10-25`、`:L10-L25`、`#L10`、`#L10-L25`、`#L10-25`）。
fn split_line_suffix(input: &str) -> (&str, Option<u32>, Option<u32>, Option<String>) {
    // 1. Check `#L...` / `#l...` fragment first
    if let Some(hash_idx) = input.rfind('#') {
        let frag = &input[hash_idx + 1..];
        if let Some(res) = parse_line_spec(frag, true) {
            return match res {
                Ok((s, e)) => (&input[..hash_idx], Some(s), e, None),
                Err(msg) => (&input[..hash_idx], None, None, Some(msg)),
            };
        }
    }

    // 2. Check trailing `:10` / `:10-25` / `:L10-L25`
    if let Some(colon_idx) = input.rfind(':') {
        let suffix = &input[colon_idx + 1..];
        if let Some(res) = parse_line_spec(suffix, false) {
            return match res {
                Ok((s, e)) => (&input[..colon_idx], Some(s), e, None),
                Err(msg) => (&input[..colon_idx], None, None, Some(msg)),
            };
        }
    }

    (input, None, None, None)
}

/// 若片段形如行号说明（纯数字或 `L` 前缀的单行/区间），返回 `Some(Ok((start, end)))` 或 `Some(Err(reason))`；
/// 否则返回 `None` 表示并非行号后缀。
fn parse_line_spec(spec: &str, require_l_prefix: bool) -> Option<Result<(u32, Option<u32>), String>> {
    if spec.is_empty() {
        return None;
    }
    let parse_one = |part: &str, must_have_l: bool| -> Option<Result<u32, String>> {
        let digits = if let Some(rest) = part.strip_prefix('L').or_else(|| part.strip_prefix('l')) {
            rest
        } else if must_have_l {
            return None;
        } else {
            part
        };
        if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        match digits.parse::<u32>() {
            Ok(0) => Some(Err("Line number must be >= 1".into())),
            Ok(n) => Some(Ok(n)),
            Err(_) => Some(Err(format!("Line number '{digits}' is out of range"))),
        }
    };

    if let Some((left, right)) = spec.split_once('-') {
        let start_res = parse_one(left, require_l_prefix)?;
        let end_res = parse_one(right, false)?;
        let start = match start_res {
            Ok(v) => v,
            Err(e) => return Some(Err(e)),
        };
        let end = match end_res {
            Ok(v) => v,
            Err(e) => return Some(Err(e)),
        };
        if end < start {
            return Some(Err(format!(
                "Invalid line range '{spec}': end line ({end}) must be >= start line ({start})"
            )));
        }
        let normalized_end = if end == start { None } else { Some(end) };
        Some(Ok((start, normalized_end)))
    } else {
        let start_res = parse_one(spec, require_l_prefix)?;
        Some(start_res.map(|s| (s, None)))
    }
}

fn is_valid_repo_alias(alias: &str) -> bool {
    !alias.is_empty()
        && alias
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn basename_of(path: &str) -> &str {
    path.rsplit('/').next().filter(|s| !s.is_empty()).unwrap_or(path)
}

/// 尝试将 `<alias>[@<ref>]:<rel_path>` 拆解为 `(alias, optional_ref, rel_path)`。
fn split_repo_prefix(base: &str) -> Option<(&str, Option<&str>, &str)> {
    let (lhs, rhs) = base.split_once(':')?;
    if rhs.is_empty() || rhs.chars().any(char::is_whitespace) {
        return None;
    }
    let (alias, opt_ref) = match lhs.split_once('@') {
        Some((a, r)) => {
            if r.is_empty() || r.chars().any(char::is_whitespace) {
                return None;
            }
            (a, Some(r))
        }
        None => (lhs, None),
    };
    if !is_valid_repo_alias(alias) {
        return None;
    }
    Some((alias, opt_ref, rhs))
}

/// 尝试从直接传入的 GitHub/GHE `blob` URL 中抽取 `(git_ref, rel_path)` 以便 UI 展示简洁文件名与路径。
fn extract_blob_info_from_url(url_no_hash: &str) -> (Option<String>, Option<String>, String) {
    let no_query = url_no_hash.split('?').next().unwrap_or(url_no_hash);
    if let Some((_, after_blob)) = no_query.split_once("/blob/")
        && let Some((git_ref, rel_path)) = after_blob.split_once('/')
        && !git_ref.is_empty()
        && !rel_path.is_empty()
    {
        let label = basename_of(rel_path).to_string();
        return (Some(git_ref.to_string()), Some(rel_path.to_string()), label);
    }
    let label = basename_of(no_query.trim_end_matches('/')).to_string();
    (None, None, label)
}

/// 将单条代码锚点字符串结合 `WorkspaceMeta.repos` 解析为 `CodeAnchorIr` 与静态校验诊断。
pub fn resolve_code_anchor(raw: &str, meta: &WorkspaceMeta) -> (CodeAnchorIr, Vec<CodeAnchorDiag>) {
    let trimmed = raw.trim();
    let mut diags: Vec<CodeAnchorDiag> = Vec::new();
    if trimmed.is_empty() {
        return (
            CodeAnchorIr {
                raw: raw.to_string(),
                label: String::new(),
                repo: None,
                git_ref: None,
                path: None,
                line_start: None,
                line_end: None,
                url: None,
            },
            diags,
        );
    }

    let lower = trimmed.to_ascii_lowercase();

    // 1. Block dangerous URL schemes (XSS / local file injection)
    if lower.starts_with("javascript:")
        || lower.starts_with("data:")
        || lower.starts_with("vbscript:")
        || lower.starts_with("file:")
    {
        diags.push(CodeAnchorDiag {
            severity: "error",
            message: format!(
                "Unsafe URL scheme in code anchor '{trimmed}'; only https:// and http:// URLs are allowed"
            ),
        });
        return (
            CodeAnchorIr {
                raw: trimmed.to_string(),
                label: trimmed.to_string(),
                repo: None,
                git_ref: None,
                path: None,
                line_start: None,
                line_end: None,
                url: None,
            },
            diags,
        );
    }

    // 2. Direct https:// or http:// URL passthrough
    if lower.starts_with("https://") || lower.starts_with("http://") {
        if trimmed.chars().any(char::is_whitespace) {
            diags.push(CodeAnchorDiag {
                severity: "error",
                message: format!("Code anchor URL '{trimmed}' must not contain whitespace"),
            });
            return (
                CodeAnchorIr {
                    raw: trimmed.to_string(),
                    label: trimmed.to_string(),
                    repo: None,
                    git_ref: None,
                    path: None,
                    line_start: None,
                    line_end: None,
                    url: None,
                },
                diags,
            );
        }
        let (url_no_hash, line_start, line_end, line_err) = if let Some(hash_idx) = trimmed.rfind('#') {
            let frag = &trimmed[hash_idx + 1..];
            match parse_line_spec(frag, true) {
                Some(Ok((s, e))) => (&trimmed[..hash_idx], Some(s), e, None),
                Some(Err(msg)) => (&trimmed[..hash_idx], None, None, Some(msg)),
                None => (trimmed, None, None, None),
            }
        } else {
            (trimmed, None, None, None)
        };
        if let Some(msg) = line_err {
            diags.push(CodeAnchorDiag {
                severity: "error",
                message: format!("Code anchor '{trimmed}': {msg}"),
            });
        }
        let (git_ref, path, label) = extract_blob_info_from_url(url_no_hash);
        return (
            CodeAnchorIr {
                raw: trimmed.to_string(),
                label,
                repo: None,
                git_ref,
                path,
                line_start,
                line_end,
                url: Some(trimmed.to_string()),
            },
            diags,
        );
    }

    // 3. Peel trailing line range (:10, :10-25, #L10, #L10-L25)
    let (base, line_start, line_end, line_err) = split_line_suffix(trimmed);
    if let Some(msg) = line_err {
        diags.push(CodeAnchorDiag {
            severity: "error",
            message: format!("Code anchor '{trimmed}': {msg}"),
        });
    }

    // 4. Explicit `<alias>[@<ref>]:<rel_path>`
    if let Some((alias, ref_override, rel_raw)) = split_repo_prefix(base) {
        if let Some(repo) = meta.repos.get(alias) {
            let git_ref = ref_override.unwrap_or(&repo.git_ref).to_string();
            match join_repo_path(repo.root.as_deref(), rel_raw) {
                Ok(full_path) => {
                    let url = build_blob_url(&repo.url, &git_ref, &full_path, line_start, line_end);
                    let label = basename_of(&full_path).to_string();
                    return (
                        CodeAnchorIr {
                            raw: trimmed.to_string(),
                            label,
                            repo: Some(alias.to_string()),
                            git_ref: Some(git_ref),
                            path: Some(full_path),
                            line_start,
                            line_end,
                            url: Some(url),
                        },
                        diags,
                    );
                }
                Err(msg) => {
                    diags.push(CodeAnchorDiag {
                        severity: "error",
                        message: msg,
                    });
                    return (
                        CodeAnchorIr {
                            raw: trimmed.to_string(),
                            label: basename_of(rel_raw).to_string(),
                            repo: Some(alias.to_string()),
                            git_ref: Some(git_ref),
                            path: Some(rel_raw.to_string()),
                            line_start,
                            line_end,
                            url: None,
                        },
                        diags,
                    );
                }
            }
        } else {
            diags.push(CodeAnchorDiag {
                severity: "warning",
                message: format!(
                    "Code anchor '{trimmed}' references unknown repo alias '{alias}'; declare 'repo {alias} ...' in workspace block"
                ),
            });
            return (
                CodeAnchorIr {
                    raw: trimmed.to_string(),
                    label: basename_of(rel_raw).to_string(),
                    repo: Some(alias.to_string()),
                    git_ref: ref_override.map(str::to_string),
                    path: Some(rel_raw.to_string()),
                    line_start,
                    line_end,
                    url: None,
                },
                diags,
            );
        }
    }

    // 5. Implicit default repo for relative paths containing `/` (and no leading `/` or whitespace)
    let default_repo = meta
        .repos
        .get("default")
        .or_else(|| (meta.repos.len() == 1).then(|| meta.repos.values().next()).flatten());

    let looks_like_rel_path = !base.is_empty()
        && !base.starts_with('/')
        && !base.chars().any(char::is_whitespace)
        && base.contains('/');

    if looks_like_rel_path && let Some(repo) = default_repo {
        match join_repo_path(repo.root.as_deref(), base) {
            Ok(full_path) => {
                let url = build_blob_url(&repo.url, &repo.git_ref, &full_path, line_start, line_end);
                let label = basename_of(&full_path).to_string();
                return (
                    CodeAnchorIr {
                        raw: trimmed.to_string(),
                        label,
                        repo: Some(repo.name.clone()),
                        git_ref: Some(repo.git_ref.clone()),
                        path: Some(full_path),
                        line_start,
                        line_end,
                        url: Some(url),
                    },
                    diags,
                );
            }
            Err(msg) => {
                diags.push(CodeAnchorDiag {
                    severity: "error",
                    message: msg,
                });
            }
        }
    }

    // 6. Plain local anchor (still preserves parsed line range when target has no whitespace, e.g. `VAService.java:1851-1983`)
    if line_start.is_some() && !base.is_empty() && !base.chars().any(char::is_whitespace) {
        return (
            CodeAnchorIr {
                raw: trimmed.to_string(),
                label: basename_of(base).to_string(),
                repo: None,
                git_ref: None,
                path: Some(base.to_string()),
                line_start,
                line_end,
                url: None,
            },
            diags,
        );
    }

    (
        CodeAnchorIr {
            raw: trimmed.to_string(),
            label: trimmed.to_string(),
            repo: None,
            git_ref: None,
            path: None,
            line_start: None,
            line_end: None,
            url: None,
        },
        diags,
    )
}

/// 在任意正文或单元格文本中定位所有内联 `@code(...)` 片段，返回 `(byte_start, byte_end, inner_raw)`。
pub fn find_inline_code_spans(text: &str) -> Vec<(usize, usize, String)> {
    let mut out = Vec::new();
    let bytes = text.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        let rest = &text[i..];
        if rest.starts_with("@code(") {
            let start_inner = i + 6;
            if let Some(end_paren) = find_matching_paren(text, start_inner) {
                let inner = unquote_code_arg(&text[start_inner..end_paren]);
                if !inner.is_empty() {
                    out.push((i, end_paren + 1, inner));
                }
                i = end_paren + 1;
                continue;
            }
        }
        if let Some(ch) = rest.chars().next() {
            i += ch.len_utf8();
        } else {
            break;
        }
    }
    out
}

/// 提取正文中的全部内联 `@code(...)` 原始锚点值。
pub fn parse_inline_code_refs(text: &str) -> Vec<String> {
    find_inline_code_spans(text)
        .into_iter()
        .map(|(_, _, raw)| raw)
        .collect()
}

/// 将单条 `CodeAnchorIr` 格式化为 Markdown 文本（有外链时输出可点击 `[label:L10-L20](url)`，无外链时输出反引号代码）。
pub fn format_code_anchor_markdown(anchor: &CodeAnchorIr) -> String {
    let display = anchor.display_with_lines().replace('`', "\\`");
    match &anchor.url {
        Some(url) => format!("[`{display}`]({url})"),
        None => format!("`{display}`"),
    }
}

/// 将正文或单元格中的内联 `@code(...)` 统一改写为 Markdown 链接或等宽代码片段（供离线导出使用）。
pub fn rewrite_inline_code_refs_markdown(text: &str, meta: &WorkspaceMeta) -> String {
    let spans = find_inline_code_spans(text);
    if spans.is_empty() {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len() + spans.len() * 32);
    let mut cursor = 0usize;
    for (start, end, raw) in spans {
        out.push_str(&text[cursor..start]);
        let (anchor, _) = resolve_code_anchor(&raw, meta);
        out.push_str(&format_code_anchor_markdown(&anchor));
        cursor = end;
    }
    out.push_str(&text[cursor..]);
    out
}

fn unquote_code_arg(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() >= 2
        && ((trimmed.starts_with('"') && trimmed.ends_with('"'))
            || (trimmed.starts_with('\'') && trimmed.ends_with('\'')))
    {
        return trimmed[1..trimmed.len() - 1].trim().to_string();
    }
    trimmed.to_string()
}

fn find_matching_paren(s: &str, start: usize) -> Option<usize> {
    let mut depth = 1usize;
    let mut in_quote: Option<char> = None;
    let mut escaped = false;
    for (rel, ch) in s[start..].char_indices() {
        if let Some(q) = in_quote {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == q {
                in_quote = None;
            }
            continue;
        }
        match ch {
            '"' | '\'' => in_quote = Some(ch),
            '(' => depth += 1,
            ')' => {
                depth -= 1;
                if depth == 0 {
                    return Some(start + rel);
                }
            }
            _ => {}
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_meta() -> WorkspaceMeta {
        let mut meta = WorkspaceMeta {
            title: "Demo".into(),
            theme: "light".into(),
            git_host: Some("https://ghe.example.internal".into()),
            ..Default::default()
        };
        meta.repos.insert(
            "orders".into(),
            RepoDef {
                name: "orders".into(),
                url: "https://ghe.example.internal/commerce/order-service".into(),
                git_ref: "main".into(),
                root: Some("src/main/java".into()),
                span: None,
            },
        );
        meta.repos.insert(
            "web".into(),
            RepoDef {
                name: "web".into(),
                url: "https://github.com/acme/storefront".into(),
                git_ref: "release/v2".into(),
                root: None,
                span: None,
            },
        );
        meta
    }

    #[test]
    fn resolves_ghe_repo_alias_with_root_and_line_range() {
        let meta = sample_meta();
        let (a, diags) = resolve_code_anchor("orders:com/acme/OrderService.java:120-168", &meta);
        assert!(diags.is_empty(), "diags: {:?}", diags);
        assert_eq!(a.label, "OrderService.java");
        assert_eq!(a.repo.as_deref(), Some("orders"));
        assert_eq!(a.git_ref.as_deref(), Some("main"));
        assert_eq!(a.path.as_deref(), Some("src/main/java/com/acme/OrderService.java"));
        assert_eq!(a.line_start, Some(120));
        assert_eq!(a.line_end, Some(168));
        assert_eq!(
            a.url.as_deref(),
            Some("https://ghe.example.internal/commerce/order-service/blob/main/src/main/java/com/acme/OrderService.java#L120-L168")
        );
    }

    #[test]
    fn resolves_ref_override_and_hash_line_syntax() {
        let meta = sample_meta();
        let (a, diags) = resolve_code_anchor("web@v2.4.0:src/pages/Cart.tsx#L42", &meta);
        assert!(diags.is_empty(), "diags: {:?}", diags);
        assert_eq!(a.label, "Cart.tsx");
        assert_eq!(a.git_ref.as_deref(), Some("v2.4.0"));
        assert_eq!(a.line_start, Some(42));
        assert_eq!(a.line_end, None);
        assert_eq!(
            a.url.as_deref(),
            Some("https://github.com/acme/storefront/blob/v2.4.0/src/pages/Cart.tsx#L42")
        );
    }

    #[test]
    fn preserves_legacy_non_path_entries_without_broken_links() {
        let mut meta = WorkspaceMeta::default();
        meta.repos.insert(
            "app".into(),
            RepoDef {
                name: "app".into(),
                url: "https://github.com/acme/app".into(),
                git_ref: "main".into(),
                root: None,
                span: None,
            },
        );
        let (a1, d1) = resolve_code_anchor("POST /ops/sync", &meta);
        assert!(d1.is_empty());
        assert_eq!(a1.url, None);
        assert_eq!(a1.label, "POST /ops/sync");

        let (a2, d2) = resolve_code_anchor("OrderService.java:40-65", &meta);
        assert!(d2.is_empty());
        assert_eq!(a2.url, None);
        assert_eq!(a2.label, "OrderService.java");
        assert_eq!(a2.line_start, Some(40));
        assert_eq!(a2.line_end, Some(65));

        let (a3, d3) = resolve_code_anchor("src/main.rs:10-20", &meta);
        assert!(d3.is_empty());
        assert_eq!(a3.repo.as_deref(), Some("app"));
        assert_eq!(
            a3.url.as_deref(),
            Some("https://github.com/acme/app/blob/main/src/main.rs#L10-L20")
        );
    }

    #[test]
    fn flags_invalid_line_ranges_and_unsafe_schemes() {
        let meta = sample_meta();
        let (_, d1) = resolve_code_anchor("orders:Foo.java:50-10", &meta);
        assert!(d1.iter().any(|d| d.severity == "error" && d.message.contains("end line")));

        let (a2, d2) = resolve_code_anchor("javascript:alert(1)", &meta);
        assert!(d2.iter().any(|d| d.severity == "error" && d.message.contains("Unsafe URL")));
        assert_eq!(a2.url, None);
    }

    #[test]
    fn rewrites_inline_code_refs_in_markdown() {
        let meta = sample_meta();
        let input = "详见 @code(\"orders:com/acme/OrderService.java:10-25\") 与 @code(web:README.md#L5)。";
        let md = rewrite_inline_code_refs_markdown(input, &meta);
        assert_eq!(
            md,
            "详见 [`OrderService.java:L10-L25`](https://ghe.example.internal/commerce/order-service/blob/main/src/main/java/com/acme/OrderService.java#L10-L25) 与 [`README.md:L5`](https://github.com/acme/storefront/blob/release/v2/README.md#L5)。"
        );
    }
}
