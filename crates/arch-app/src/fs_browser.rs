//! 服务端文件系统只读浏览与 ArchDSL 工作区自动发现模块。
//! 用于无头 Linux 服务端及远程 Web 访问场景替代 OS 原生目录选择器；
//! 严格遵循 `$HOME` / `ARCH_BROWSE_ROOTS` 路径边界（fail-closed），不提供文件写入或删除能力。

use serde::Serialize;
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

const MAX_DISCOVER_DEPTH: usize = 4;
const MAX_DISCOVER_VISITED_DIRS: usize = 2500;
const MAX_DISCOVER_RESULTS: usize = 80;

const IGNORED_DIR_NAMES: &[&str] = &[
    "node_modules",
    "target",
    "dist",
    "build",
    "vendor",
    "__pycache__",
    "venv",
    "Library",
    "Applications",
    "Pictures",
    "Movies",
    "Music",
    "Public",
];

/// 服务端目录浏览与原生选择器能力描述。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerCapabilities {
    pub native_picker: bool,
    pub platform: &'static str,
    pub home_dir: Option<String>,
    pub quick_roots: Vec<QuickRoot>,
}

/// 常用快捷根目录条目。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickRoot {
    pub label: String,
    pub path: String,
}

/// 单个子目录浏览条目。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FsDirEntry {
    pub name: String,
    pub path: String,
    pub has_arch: bool,
    pub arch_file_count: usize,
    pub workspace_title: Option<String>,
}

/// 目录列表接口响应结构。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FsListResponse {
    pub path: String,
    pub parent: Option<String>,
    pub can_go_up: bool,
    pub has_arch: bool,
    pub arch_file_count: usize,
    pub workspace_title: Option<String>,
    pub quick_roots: Vec<QuickRoot>,
    pub entries: Vec<FsDirEntry>,
}

/// 自动发现的 ArchDSL 工作区条目。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredWorkspace {
    pub path: String,
    pub display_path: String,
    pub title: String,
    pub arch_file_count: usize,
}

/// 返回当前运行平台标识。
pub fn current_platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else {
        "linux"
    }
}

/// 读取当前用户 `$HOME` 目录并规范化。
pub fn home_dir() -> Option<PathBuf> {
    std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .ok()
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .map(|p| fs::canonicalize(&p).unwrap_or(p))
}

/// 构建当前服务端允许浏览的根目录白名单（默认 `$HOME` + `ARCH_BROWSE_ROOTS` + 额外已知工作区根）。
pub fn allowed_browse_roots(extra_roots: &[PathBuf]) -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    let mut seen: BTreeSet<PathBuf> = BTreeSet::new();
    let mut push_root = |p: PathBuf| {
        if p.is_dir() {
            let canon = fs::canonicalize(&p).unwrap_or(p);
            if seen.insert(canon.clone()) {
                roots.push(canon);
            }
        }
    };

    if let Ok(env_roots) = std::env::var("ARCH_BROWSE_ROOTS") {
        for raw in env_roots.split([',', ':']) {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                push_root(expand_tilde_path(trimmed));
            }
        }
    }
    if let Some(h) = home_dir() {
        push_root(h);
    }
    for extra in extra_roots {
        push_root(extra.clone());
    }
    roots
}

/// 组装前端快捷跳转根目录列表（按实际存在过滤）。
pub fn build_quick_roots(extra_roots: &[PathBuf]) -> Vec<QuickRoot> {
    let mut items: Vec<QuickRoot> = Vec::new();
    let mut seen: BTreeSet<PathBuf> = BTreeSet::new();

    let mut push_item = |label: String, path: PathBuf| {
        if path.is_dir() {
            let canon = fs::canonicalize(&path).unwrap_or(path);
            if seen.insert(canon.clone()) {
                items.push(QuickRoot {
                    label,
                    path: canon.to_string_lossy().to_string(),
                });
            }
        }
    };

    if let Ok(env_roots) = std::env::var("ARCH_BROWSE_ROOTS") {
        for raw in env_roots.split([',', ':']) {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                let p = expand_tilde_path(trimmed);
                let label = p
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| trimmed.to_string());
                push_item(label, p);
            }
        }
    }

    if let Some(h) = home_dir() {
        push_item("~".into(), h);
    }

    for extra in extra_roots {
        if extra.is_dir() {
            let label = extra
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| extra.to_string_lossy().to_string());
            push_item(label, extra.clone());
        }
    }
    items
}

/// 构建前端所需的能力探测信息。
pub fn build_capabilities(has_native_picker: bool, extra_roots: &[PathBuf]) -> ServerCapabilities {
    ServerCapabilities {
        native_picker: has_native_picker,
        platform: current_platform(),
        home_dir: home_dir().map(|p| p.to_string_lossy().to_string()),
        quick_roots: build_quick_roots(extra_roots),
    }
}

/// 将 `~/...` 展开为绝对路径。
pub fn expand_tilde_path(raw: &str) -> PathBuf {
    let trimmed = raw.trim();
    if trimmed == "~"
        && let Some(h) = home_dir()
    {
        return h;
    }
    if let Some(rest) = trimmed.strip_prefix("~/")
        && let Some(h) = home_dir()
    {
        return h.join(rest);
    }
    PathBuf::from(trimmed)
}

fn is_within_roots(candidate: &Path, roots: &[PathBuf]) -> bool {
    roots.iter().any(|root| candidate.starts_with(root))
}

/// 统计目录直属 `.arch` 文件数量并快速提取 `workspace.arch` 中的标题（不触发全量编译）。
fn inspect_arch_dir(dir: &Path) -> (usize, Option<String>) {
    let Ok(rd) = fs::read_dir(dir) else {
        return (0, None);
    };
    let mut count = 0usize;
    let mut has_workspace_file = false;
    for entry in rd.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if !ft.is_file() {
            continue;
        }
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str.ends_with(".arch") {
            count += 1;
            if name_str == "workspace.arch" {
                has_workspace_file = true;
            }
        }
    }
    if count == 0 {
        return (0, None);
    }
    let title = if has_workspace_file {
        extract_workspace_title(&dir.join("workspace.arch"))
    } else {
        None
    };
    (count, title)
}

fn extract_workspace_title(ws_file: &Path) -> Option<String> {
    let content = fs::read_to_string(ws_file).ok()?;
    for line in content.lines().take(24) {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("workspace") {
            // 匹配 `workspace "标题" {`
            if let Some(start) = rest.find('"') {
                let after = &rest[start + 1..];
                if let Some(end) = after.find('"') {
                    let t = after[..end].trim();
                    if !t.is_empty() {
                        return Some(t.to_string());
                    }
                }
            }
        }
        if let Some(rest) = trimmed.strip_prefix("title") {
            let rest = rest.trim_start();
            if let Some(after_colon) = rest.strip_prefix(':') {
                let val = after_colon.trim().trim_matches('"').trim();
                if !val.is_empty() {
                    return Some(val.to_string());
                }
            }
        }
    }
    None
}

/// 只读列出目标目录下的子目录及 `.arch` 识别标记（严格校验浏览根边界）。
pub fn list_directory(
    requested: Option<&str>,
    extra_roots: &[PathBuf],
) -> Result<FsListResponse, (u16, String)> {
    let roots = allowed_browse_roots(extra_roots);
    if roots.is_empty() {
        return Err((500, "No browsable root directory configured".into()));
    }

    let quick_roots = build_quick_roots(extra_roots);
    let target = match requested.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => expand_tilde_path(raw),
        None => quick_roots
            .first()
            .map(|q| PathBuf::from(&q.path))
            .unwrap_or_else(|| roots[0].clone()),
    };

    if !target.exists() {
        return Err((404, format!("目录不存在：{}", target.display())));
    }
    if !target.is_dir() {
        return Err((400, format!("目标不是目录：{}", target.display())));
    }

    let canon = fs::canonicalize(&target).map_err(|e| (400, e.to_string()))?;
    if !is_within_roots(&canon, &roots) {
        return Err((
            403,
            format!(
                "路径超出允许浏览范围（仅允许 $HOME 或 ARCH_BROWSE_ROOTS）：{}",
                canon.display()
            ),
        ));
    }

    let (arch_file_count, workspace_title) = inspect_arch_dir(&canon);
    let parent_path = canon.parent().map(Path::to_path_buf);
    let can_go_up = parent_path
        .as_deref()
        .is_some_and(|p| is_within_roots(p, &roots));
    let parent = if can_go_up {
        parent_path.map(|p| p.to_string_lossy().to_string())
    } else {
        None
    };

    let mut entries: Vec<FsDirEntry> = Vec::new();
    let rd = fs::read_dir(&canon).map_err(|e| (500, format!("无法读取目录：{e}")))?;
    for item in rd.flatten() {
        let name = item.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || IGNORED_DIR_NAMES.contains(&name.as_str()) {
            continue;
        }
        let path = item.path();
        // 使用 metadata 跟随符号链接，确保软链工作区也可被识别进入
        let Ok(meta) = fs::metadata(&path) else {
            continue;
        };
        if !meta.is_dir() {
            continue;
        }
        let entry_canon = fs::canonicalize(&path).unwrap_or(path);
        if !is_within_roots(&entry_canon, &roots) {
            continue;
        }
        let (child_arch_count, child_title) = inspect_arch_dir(&entry_canon);
        entries.push(FsDirEntry {
            name,
            path: entry_canon.to_string_lossy().to_string(),
            has_arch: child_arch_count > 0,
            arch_file_count: child_arch_count,
            workspace_title: child_title,
        });
    }

    // 含 .arch 文件的工作区置顶，其次按目录名不区分大小写升序
    entries.sort_by(|a, b| {
        b.has_arch
            .cmp(&a.has_arch)
            .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
    });

    Ok(FsListResponse {
        path: canon.to_string_lossy().to_string(),
        parent,
        can_go_up,
        has_arch: arch_file_count > 0,
        arch_file_count,
        workspace_title,
        quick_roots,
        entries,
    })
}

/// 浅层扫描常用工作区根目录，自动发现所有含 `.arch` 的方案目录。
pub fn discover_workspaces(extra_roots: &[PathBuf]) -> Vec<DiscoveredWorkspace> {
    let mut scan_roots: Vec<PathBuf> = Vec::new();
    let mut seen_roots: BTreeSet<PathBuf> = BTreeSet::new();
    let mut add_scan = |p: PathBuf| {
        if p.is_dir() {
            let canon = fs::canonicalize(&p).unwrap_or(p);
            if seen_roots.insert(canon.clone()) {
                scan_roots.push(canon);
            }
        }
    };

    if let Ok(env_roots) = std::env::var("ARCH_SCAN_ROOTS").or_else(|_| std::env::var("ARCH_BROWSE_ROOTS")) {
        for raw in env_roots.split([',', ':']) {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                add_scan(expand_tilde_path(trimmed));
            }
        }
    }
    for extra in extra_roots {
        add_scan(extra.clone());
    }
    drop(add_scan);
    if scan_roots.is_empty()
        && let Some(h) = home_dir()
    {
        scan_roots.push(h);
    }

    let home = home_dir();
    let mut results: Vec<DiscoveredWorkspace> = Vec::new();
    let mut found_paths: BTreeSet<PathBuf> = BTreeSet::new();
    let mut visited = 0usize;

    for root in scan_roots {
        let mut stack: Vec<(PathBuf, usize)> = vec![(root, 0)];
        while let Some((dir, depth)) = stack.pop() {
            if visited >= MAX_DISCOVER_VISITED_DIRS || results.len() >= MAX_DISCOVER_RESULTS {
                break;
            }
            visited += 1;

            let (arch_count, title_opt) = inspect_arch_dir(&dir);
            if arch_count > 0 && found_paths.insert(dir.clone()) {
                let fallback_title = dir
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| dir.to_string_lossy().to_string());
                let display_path = format_display_path(&dir, home.as_deref());
                results.push(DiscoveredWorkspace {
                    path: dir.to_string_lossy().to_string(),
                    display_path,
                    title: title_opt.unwrap_or(fallback_title),
                    arch_file_count: arch_count,
                });
                // 已定位到具体 Arch 工作区时不再继续深挖其子目录
                continue;
            }

            if depth >= MAX_DISCOVER_DEPTH {
                continue;
            }
            let Ok(rd) = fs::read_dir(&dir) else {
                continue;
            };
            let mut subdirs: Vec<PathBuf> = Vec::new();
            for item in rd.flatten() {
                let name = item.file_name().to_string_lossy().to_string();
                if name.starts_with('.') || IGNORED_DIR_NAMES.contains(&name.as_str()) {
                    continue;
                }
                let p = item.path();
                if let Ok(meta) = fs::symlink_metadata(&p)
                    && meta.is_dir()
                {
                    subdirs.push(p);
                }
            }
            subdirs.sort();
            for sub in subdirs.into_iter().rev() {
                stack.push((sub, depth + 1));
            }
        }
    }

    results.sort_by(|a, b| a.display_path.cmp(&b.display_path));
    results
}

fn format_display_path(path: &Path, home: Option<&Path>) -> String {
    if let Some(h) = home
        && let Ok(rel) = path.strip_prefix(h)
    {
        return format!("~/{}", rel.to_string_lossy());
    }
    path.to_string_lossy().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("arch-fs-browser-{tag}-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn 列出目录识别arch工作区并置顶排序且拦截越权路径() {
        let root = make_temp_dir("list");
        let plain = root.join("aaa-plain");
        let spec = root.join("zzz-spec");
        fs::create_dir_all(&plain).unwrap();
        fs::create_dir_all(&spec).unwrap();
        fs::write(
            spec.join("workspace.arch"),
            "workspace \"订单架构示范\" {\n}\n",
        )
        .unwrap();

        let roots = vec![root.clone()];
        let listed = list_directory(Some(root.to_str().unwrap()), &roots).expect("list root");
        assert_eq!(listed.entries.len(), 2);
        assert_eq!(listed.entries[0].name, "zzz-spec");
        assert!(listed.entries[0].has_arch);
        assert_eq!(
            listed.entries[0].workspace_title.as_deref(),
            Some("订单架构示范")
        );
        assert_eq!(listed.entries[1].name, "aaa-plain");
        assert!(!listed.entries[1].has_arch);

        // 越界访问根目录 / 必须被拒绝
        let err = list_directory(Some("/"), &roots).unwrap_err();
        assert_eq!(err.0, 403);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn 自动发现扫描嵌套arch工作区并跳过忽略目录() {
        let root = make_temp_dir("discover");
        let ws = root.join("team-a").join("payment-arch");
        let ignored = root.join("node_modules").join("fake-arch");
        fs::create_dir_all(&ws).unwrap();
        fs::create_dir_all(&ignored).unwrap();
        fs::write(ws.join("workspace.arch"), "workspace \"支付演进\" {}\n").unwrap();
        fs::write(ws.join("flow.arch"), "graph g \"G\" {}\n").unwrap();
        fs::write(ignored.join("workspace.arch"), "workspace \"Ignored\" {}\n").unwrap();

        let found = discover_workspaces(std::slice::from_ref(&root));
        let matched = found
            .iter()
            .find(|w| w.path.ends_with("payment-arch"))
            .expect("should discover payment-arch");
        assert_eq!(matched.title, "支付演进");
        assert_eq!(matched.arch_file_count, 2);
        assert!(found.iter().all(|w| !w.path.contains("node_modules")));

        let _ = fs::remove_dir_all(&root);
    }
}
