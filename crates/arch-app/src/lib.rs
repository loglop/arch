pub mod dsl_help;
pub mod fs_browser;
pub mod mcp;

use arch_ir::{media_mime_for_path, CommentTarget, DecisionValue, RefTarget, WorkspaceState};
use arch_runtime::{
    add_comment, add_issue, build_export_bundle_with_issues, delete_comment, delete_issue,
    effective_board_issues, enrich_comments, export_markdown_with_issues, export_zip_bytes,
    load_registry, load_workspace_bundle, register_workspace, save_registry, save_state,
    update_comment, update_issue, CreateIssueInput, ExportOptions, UpdateIssuePatch,
    WorkspaceBundle,
};
use base64::Engine as _;
use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use tokio::sync::broadcast;

pub type FolderPickerFn =
    Arc<dyn Fn() -> Pin<Box<dyn Future<Output = Option<PathBuf>> + Send>> + Send + Sync>;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DispatchResponse {
    pub status: u16,
    pub data: Value,
}

impl DispatchResponse {
    pub fn ok(data: Value) -> Self {
        Self { status: 200, data }
    }
    pub fn err(status: u16, msg: impl Into<String>) -> Self {
        Self {
            status,
            data: json!({ "error": msg.into() }),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AppEvent {
    WorkspaceUpdated { workspace: String, hash: String },
}

pub struct AppDispatcher {
    data_dir: PathBuf,
    active_workspace: Mutex<Option<PathBuf>>,
    watcher: Mutex<Option<RecommendedWatcher>>,
    folder_picker: Mutex<Option<FolderPickerFn>>,
    events_tx: broadcast::Sender<AppEvent>,
}

impl AppDispatcher {
    pub fn new(data_dir: PathBuf, initial_workspace: Option<PathBuf>) -> Arc<Self> {
        let (events_tx, _) = broadcast::channel(64);
        let reg = load_registry(&data_dir);
        let resolved = initial_workspace
            .or_else(|| reg.active.as_ref().map(PathBuf::from))
            .filter(|p| p.is_dir());

        let this = Arc::new(Self {
            data_dir,
            active_workspace: Mutex::new(resolved.clone()),
            watcher: Mutex::new(None),
            folder_picker: Mutex::new(None),
            events_tx,
        });

        if let Some(dir) = resolved {
            this.install_watcher(&dir);
        }
        this
    }

    pub fn set_folder_picker(&self, picker: FolderPickerFn) {
        if let Ok(mut guard) = self.folder_picker.lock() {
            *guard = Some(picker);
        }
    }

    pub fn subscribe_events(&self) -> broadcast::Receiver<AppEvent> {
        self.events_tx.subscribe()
    }

    /// 安全解析并读取工作区声明的受控只读静态媒体资产（仅允许已声明的 `asset <mount>` + 白名单媒体扩展名）。
    pub fn resolve_workspace_asset(
        &self,
        mount: &str,
        rel_path: &str,
    ) -> Result<(Vec<u8>, &'static str), (u16, String)> {
        self.resolve_workspace_asset_for(None, mount, rel_path)
    }

    /// 支持按调用显式指定工作区目录的受控媒体资产解析（供无状态/多会话 MCP App 使用）。
    pub fn resolve_workspace_asset_for(
        &self,
        workspace_override: Option<&Path>,
        mount: &str,
        rel_path: &str,
    ) -> Result<(Vec<u8>, &'static str), (u16, String)> {
        let Some(ws_dir) = workspace_override
            .map(Path::to_path_buf)
            .or_else(|| self.current_dir())
        else {
            return Err((400, "No active workspace".into()));
        };
        if mount.is_empty() || rel_path.is_empty() {
            return Err((400, "Missing 'mount' or 'path' query parameter".into()));
        }
        if rel_path.starts_with('/')
            || rel_path.contains('\\')
            || rel_path.split('/').any(|s| s == "..")
        {
            return Err((403, "Invalid relative asset path".into()));
        }
        let Some(mime) = media_mime_for_path(rel_path) else {
            return Err((403, format!("Unsupported media extension: {}", rel_path)));
        };

        let bundle = load_workspace_bundle(&ws_dir).map_err(|e| (500, e.to_string()))?;
        let Some(mount_rel) = bundle.ir.meta.assets.get(mount) else {
            return Err((404, format!("Undeclared asset mount '{}'", mount)));
        };

        let canon_mount = fs::canonicalize(ws_dir.join(mount_rel))
            .map_err(|_| (404, format!("Asset mount '{}' directory not found", mount)))?;
        let canon_target = fs::canonicalize(canon_mount.join(rel_path))
            .map_err(|_| (404, format!("Asset '{}' not found in mount '{}'", rel_path, mount)))?;
        if !canon_target.starts_with(&canon_mount) || !canon_target.is_file() {
            return Err((403, "Asset path escapes mount boundary".into()));
        }

        let meta = fs::metadata(&canon_target).map_err(|e| (500, e.to_string()))?;
        const MAX_ASSET_BYTES: u64 = 50 * 1024 * 1024;
        if meta.len() > MAX_ASSET_BYTES {
            return Err((413, "Asset exceeds 50 MiB streaming limit".into()));
        }
        let bytes = fs::read(&canon_target).map_err(|e| (500, e.to_string()))?;
        Ok((bytes, mime))
    }

    fn current_dir(&self) -> Option<PathBuf> {
        self.active_workspace.lock().ok().and_then(|g| g.clone())
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    pub fn active_workspace_dir(&self) -> Option<PathBuf> {
        self.current_dir()
    }

    fn has_native_picker(&self) -> bool {
        let has_injected = self
            .folder_picker
            .lock()
            .ok()
            .is_some_and(|g| g.is_some());
        has_injected || cfg!(target_os = "macos")
    }

    fn extra_browse_roots(&self) -> Vec<PathBuf> {
        self.current_dir().into_iter().collect()
    }

    fn install_watcher(&self, dir: &Path) {
        let tx = self.events_tx.clone();
        let watch_path = dir.to_path_buf();
        let ws_label = watch_path.to_string_lossy().to_string();
        let watcher = notify::recommended_watcher(move |res: Result<Event, notify::Error>| {
            if let Ok(ev) = res {
                let relevant = ev.paths.iter().any(|p| {
                    let s = p.to_string_lossy();
                    s.ends_with(".arch")
                        || s.ends_with("state.json")
                        || s.ends_with("comments.json")
                        || s.ends_with("issues.json")
                });
                if relevant {
                    let hash = arch_compiler::compile_workspace_dir(&watch_path)
                        .map(|ir| ir.hash)
                        .unwrap_or_default();
                    let _ = tx.send(AppEvent::WorkspaceUpdated {
                        workspace: ws_label.clone(),
                        hash,
                    });
                }
            }
        });
        if let Ok(mut w) = watcher {
            let _ = w.watch(dir, RecursiveMode::Recursive);
            if let Ok(mut guard) = self.watcher.lock() {
                *guard = Some(w);
            }
        }
    }

    fn switch_workspace(&self, dir: PathBuf) -> Result<WorkspaceBundle, String> {
        if !dir.is_dir() {
            return Err(format!("Directory does not exist: {}", dir.display()));
        }
        let canon = fs::canonicalize(&dir).unwrap_or(dir);
        let bundle = load_workspace_bundle(&canon).map_err(|e| e.to_string())?;
        let _ = register_workspace(&self.data_dir, &canon, &bundle.ir.meta.title);
        if let Ok(mut guard) = self.active_workspace.lock() {
            *guard = Some(canon.clone());
        }
        self.install_watcher(&canon);
        let _ = self.events_tx.send(AppEvent::WorkspaceUpdated {
            workspace: canon.to_string_lossy().to_string(),
            hash: bundle.ir.hash.clone(),
        });
        Ok(bundle)
    }

    fn open_workspace_isolated(&self, dir: PathBuf) -> Result<WorkspaceBundle, String> {
        if !dir.is_dir() {
            return Err(format!("Directory does not exist: {}", dir.display()));
        }
        let canon = fs::canonicalize(&dir).unwrap_or(dir);
        let bundle = load_workspace_bundle(&canon).map_err(|e| e.to_string())?;
        let _ = register_workspace(&self.data_dir, &canon, &bundle.ir.meta.title);
        Ok(bundle)
    }

    pub async fn dispatch(&self, method: &str, path_and_query: &str, body: Value) -> DispatchResponse {
        self.dispatch_scoped(None, false, method, path_and_query, body).await
    }

    /// 按需绑定单次调用工作区目录并选择是否隔离进程级 `active_workspace`（MCP App 多会话复用）。
    pub async fn dispatch_scoped(
        &self,
        workspace_override: Option<&Path>,
        isolated: bool,
        method: &str,
        path_and_query: &str,
        body: Value,
    ) -> DispatchResponse {
        let (path, query) = match path_and_query.split_once('?') {
            Some((p, q)) => (p, q),
            None => (path_and_query, ""),
        };
        let norm = path.trim_end_matches('/');
        let norm = if norm.is_empty() { "/" } else { norm };
        let scoped_dir = || -> Option<PathBuf> {
            workspace_override
                .map(Path::to_path_buf)
                .or_else(|| self.current_dir())
        };

        match (method, norm) {
            ("GET", "/api/health") => DispatchResponse::ok(json!({
                "ok": true,
                "service": "arch",
                "version": env!("CARGO_PKG_VERSION"),
                "platform": fs_browser::current_platform(),
                "nativePicker": self.has_native_picker(),
            })),
            ("GET", "/api/workspaces") => {
                let reg = load_registry(&self.data_dir);
                let active = scoped_dir().map(|p| p.to_string_lossy().to_string());
                let mut extra_roots = self.extra_browse_roots();
                if let Some(ov) = workspace_override
                    && !extra_roots.iter().any(|p| p == ov)
                {
                    extra_roots.push(ov.to_path_buf());
                }
                let capabilities =
                    fs_browser::build_capabilities(self.has_native_picker(), &extra_roots);
                DispatchResponse::ok(json!({
                    "active": active,
                    "recent": enrich_recent(&reg.recent),
                    "capabilities": capabilities,
                }))
            }
            ("GET", "/api/workspaces/discover") => {
                let mut extra = self.extra_browse_roots();
                if let Some(ov) = workspace_override
                    && !extra.iter().any(|p| p == ov)
                {
                    extra.push(ov.to_path_buf());
                }
                let found = tokio::task::spawn_blocking(move || {
                    fs_browser::discover_workspaces(&extra)
                })
                .await
                .unwrap_or_default();
                DispatchResponse::ok(json!({
                    "workspaces": found,
                }))
            }
            ("GET", "/api/fs/list") => {
                let target = query_param(query, "path");
                let mut extra = self.extra_browse_roots();
                if let Some(ov) = workspace_override
                    && !extra.iter().any(|p| p == ov)
                {
                    extra.push(ov.to_path_buf());
                }
                let listed = tokio::task::spawn_blocking(move || {
                    fs_browser::list_directory(target.as_deref(), &extra)
                })
                .await;
                match listed {
                    Ok(Ok(resp)) => DispatchResponse::ok(serde_json::to_value(resp).unwrap_or(Value::Null)),
                    Ok(Err((status, msg))) => DispatchResponse::err(status, msg),
                    Err(e) => DispatchResponse::err(500, e.to_string()),
                }
            }
            ("POST", "/api/workspaces/open") => {
                let Some(path_str) = body.get("path").and_then(|v| v.as_str()) else {
                    return DispatchResponse::err(400, "Missing 'path'");
                };
                let expanded = fs_browser::expand_tilde_path(path_str);
                let opened = if isolated {
                    self.open_workspace_isolated(expanded)
                } else {
                    self.switch_workspace(expanded)
                };
                match opened {
                    Ok(bundle) => DispatchResponse::ok(serde_json::to_value(bundle).unwrap_or(Value::Null)),
                    Err(e) => DispatchResponse::err(400, e),
                }
            }
            ("POST", "/api/workspaces/pick") => {
                let picker = self.folder_picker.lock().ok().and_then(|g| g.clone());
                let picked = if let Some(p) = picker {
                    p().await
                } else if cfg!(target_os = "macos") {
                    pick_folder_macos_fallback().await
                } else {
                    return DispatchResponse::ok(json!({
                        "unsupported": true,
                        "reason": "当前服务端运行在无头环境，不支持系统原生目录弹窗，请使用应用内目录浏览器",
                    }));
                };
                match picked {
                    Some(dir) => {
                        let opened = if isolated {
                            self.open_workspace_isolated(dir)
                        } else {
                            self.switch_workspace(dir)
                        };
                        match opened {
                            Ok(bundle) => DispatchResponse::ok(serde_json::to_value(bundle).unwrap_or(Value::Null)),
                            Err(e) => DispatchResponse::err(400, e),
                        }
                    }
                    None => DispatchResponse::ok(json!({ "cancelled": true })),
                }
            }
            ("POST", "/api/workspaces/init") => {
                let Some(path_str) = body.get("path").and_then(|v| v.as_str()) else {
                    return DispatchResponse::err(400, "Missing 'path'");
                };
                let title = body
                    .get("title")
                    .and_then(|v| v.as_str())
                    .unwrap_or("New Arch Spec");
                let dir = fs_browser::expand_tilde_path(path_str);
                if let Err(e) = arch_assets::scaffold_starter_workspace(&dir, title) {
                    return DispatchResponse::err(500, e.to_string());
                }
                let opened = if isolated {
                    self.open_workspace_isolated(dir)
                } else {
                    self.switch_workspace(dir)
                };
                match opened {
                    Ok(bundle) => DispatchResponse::ok(serde_json::to_value(bundle).unwrap_or(Value::Null)),
                    Err(e) => DispatchResponse::err(400, e),
                }
            }
            ("DELETE", "/api/workspaces") => {
                let target = query_param(query, "path");
                let mut reg = load_registry(&self.data_dir);
                if let Some(t) = target {
                    reg.recent.retain(|r| r.path != t);
                    if reg.active.as_deref() == Some(t.as_str()) {
                        reg.active = reg.recent.first().map(|r| r.path.clone());
                    }
                    let _ = save_registry(&self.data_dir, &reg);
                }
                DispatchResponse::ok(json!({ "ok": true, "recent": enrich_recent(&reg.recent) }))
            }
            ("GET", "/api/workspace/current") => {
                let Some(dir) = scoped_dir() else {
                    return DispatchResponse::ok(json!({ "empty": true }));
                };
                match load_workspace_bundle(&dir) {
                    Ok(bundle) => DispatchResponse::ok(serde_json::to_value(bundle).unwrap_or(Value::Null)),
                    Err(e) => DispatchResponse::err(500, e.to_string()),
                }
            }
            ("PUT", "/api/workspace/state") => {
                let Some(dir) = scoped_dir() else {
                    return DispatchResponse::err(400, "No active workspace");
                };
                let state: WorkspaceState = match serde_json::from_value(body) {
                    Ok(s) => s,
                    Err(e) => return DispatchResponse::err(400, format!("Invalid state: {}", e)),
                };
                if let Err(e) = save_state(&dir, &state) {
                    return DispatchResponse::err(500, e.to_string());
                }
                match load_workspace_bundle(&dir) {
                    Ok(bundle) => DispatchResponse::ok(serde_json::to_value(bundle).unwrap_or(Value::Null)),
                    Err(e) => DispatchResponse::err(500, e.to_string()),
                }
            }
            ("GET", "/api/workspace/comments") => {
                let Some(dir) = scoped_dir() else {
                    return DispatchResponse::err(400, "No active workspace");
                };
                let only_open = query_param(query, "status").as_deref() == Some("open");
                match load_workspace_bundle(&dir) {
                    Ok(b) => {
                        let list = enrich_comments(&b.ir, &b.comments, only_open);
                        DispatchResponse::ok(json!({ "comments": list }))
                    }
                    Err(e) => DispatchResponse::err(500, e.to_string()),
                }
            }
            ("POST", "/api/workspace/comments") => {
                let Some(dir) = scoped_dir() else {
                    return DispatchResponse::err(400, "No active workspace");
                };
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase")]
                struct CreateCommentReq {
                    target: CommentTarget,
                    body: String,
                    #[serde(default)]
                    author: Option<String>,
                    #[serde(default)]
                    active_decisions: BTreeMap<String, DecisionValue>,
                }
                let req: CreateCommentReq = match serde_json::from_value(body) {
                    Ok(r) => r,
                    Err(e) => return DispatchResponse::err(400, format!("Invalid comment: {}", e)),
                };
                if req.body.trim().is_empty() {
                    return DispatchResponse::err(400, "Comment body cannot be empty");
                }
                match add_comment(&dir, req.target, req.body.trim().to_string(), req.author, req.active_decisions) {
                    Ok(entry) => DispatchResponse::ok(serde_json::to_value(entry).unwrap_or(Value::Null)),
                    Err(e) => DispatchResponse::err(500, e.to_string()),
                }
            }
            ("GET", "/api/workspace/issues") => {
                let Some(dir) = scoped_dir() else {
                    return DispatchResponse::err(400, "No active workspace");
                };
                let board_filter = query_param(query, "board");
                let only_open = query_param(query, "open").as_deref() == Some("true");
                match load_workspace_bundle(&dir) {
                    Ok(b) => {
                        let mut list = Vec::new();
                        for bd in &b.ir.boards {
                            if let Some(ref bf) = board_filter
                                && bd.id != *bf
                            {
                                continue;
                            }
                            for it in effective_board_issues(bd, &b.issues, &b.state.decisions) {
                                if only_open {
                                    let term = bd
                                        .columns
                                        .iter()
                                        .find(|c| c.id == it.column)
                                        .is_some_and(|c| c.terminal);
                                    if term {
                                        continue;
                                    }
                                }
                                list.push(it);
                            }
                        }
                        DispatchResponse::ok(json!({ "issues": list }))
                    }
                    Err(e) => DispatchResponse::err(500, e.to_string()),
                }
            }
            ("POST", "/api/workspace/issues") => {
                let Some(dir) = scoped_dir() else {
                    return DispatchResponse::err(400, "No active workspace");
                };
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase")]
                struct CreateIssueReq {
                    board_id: String,
                    title: String,
                    #[serde(default)]
                    column: Option<String>,
                    #[serde(default)]
                    priority: Option<String>,
                    #[serde(default)]
                    tags: Vec<String>,
                    #[serde(default)]
                    description: String,
                    #[serde(default)]
                    repro_steps: Option<String>,
                    #[serde(default)]
                    target: Option<RefTarget>,
                    #[serde(default)]
                    author: Option<String>,
                }
                let req: CreateIssueReq = match serde_json::from_value(body) {
                    Ok(r) => r,
                    Err(e) => return DispatchResponse::err(400, format!("Invalid issue: {}", e)),
                };
                if req.title.trim().is_empty() {
                    return DispatchResponse::err(400, "Issue title cannot be empty");
                }
                let bundle = match load_workspace_bundle(&dir) {
                    Ok(b) => b,
                    Err(e) => return DispatchResponse::err(500, e.to_string()),
                };
                let input = CreateIssueInput {
                    board_id: req.board_id,
                    title: req.title.trim().to_string(),
                    column: req.column,
                    priority: req.priority,
                    tags: req.tags,
                    description: req.description.trim().to_string(),
                    repro_steps: req.repro_steps.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
                    target: req.target,
                    author: req.author,
                };
                match add_issue(&dir, &bundle.ir, input) {
                    Ok(entry) => DispatchResponse::ok(serde_json::to_value(entry).unwrap_or(Value::Null)),
                    Err(e) => DispatchResponse::err(500, e.to_string()),
                }
            }
            ("GET", "/api/workspace/file") => {
                let Some(dir) = scoped_dir() else {
                    return DispatchResponse::err(400, "No active workspace");
                };
                let Some(rel) = query_param(query, "path") else {
                    return DispatchResponse::err(400, "Missing 'path' query param");
                };
                if rel.contains("..") || Path::new(&rel).is_absolute() {
                    return DispatchResponse::err(403, "Invalid path");
                }
                let full = dir.join(&rel);
                match fs::read_to_string(&full) {
                    Ok(content) => DispatchResponse::ok(json!({ "path": rel, "content": content })),
                    Err(e) => DispatchResponse::err(404, e.to_string()),
                }
            }
            ("POST", "/api/workspace/export/markdown") => {
                let Some(dir) = scoped_dir() else {
                    return DispatchResponse::err(400, "No active workspace");
                };
                match load_workspace_bundle(&dir) {
                    Ok(b) => {
                        let md = export_markdown_with_issues(
                            &b.ir,
                            &b.state.decisions,
                            &b.comments,
                            &b.issues,
                        );
                        DispatchResponse::ok(json!({
                            "filename": format!("{}.md", sanitize_filename(&b.ir.meta.title)),
                            "markdown": md,
                        }))
                    }
                    Err(e) => DispatchResponse::err(500, e.to_string()),
                }
            }
            ("POST", "/api/workspace/export/zip") => {
                let Some(dir) = scoped_dir() else {
                    return DispatchResponse::err(400, "No active workspace");
                };
                let include_svg = body
                    .get("includeSvg")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(true);
                match load_workspace_bundle(&dir) {
                    Ok(b) => {
                        let mut decisions = b.state.decisions.clone();
                        let mut preset_name = b.state.active_preset.clone();
                        if let Some(pname) = body.get("preset").and_then(|v| v.as_str()) {
                            if let Some(p) = b.ir.presets.iter().find(|p| p.name == pname) {
                                for (k, v) in &p.values {
                                    decisions.insert(k.clone(), v.clone());
                                }
                                preset_name = Some(p.name.clone());
                            } else {
                                return DispatchResponse::err(400, format!("Preset '{pname}' not found"));
                            }
                        }
                        let opts = ExportOptions {
                            include_svg,
                            include_html_shell: true,
                            include_comments: true,
                            preset_name,
                        };
                        let bundle = build_export_bundle_with_issues(
                            &b.ir,
                            &decisions,
                            &b.comments,
                            &b.issues,
                            &opts,
                        );
                        match export_zip_bytes(&bundle) {
                            Ok(bytes) => {
                                let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
                                DispatchResponse::ok(json!({
                                    "filename": bundle.zip_filename,
                                    "base64": encoded,
                                    "docCount": bundle.stats.doc_count,
                                    "svgCount": bundle.stats.svg_count,
                                    "totalFiles": bundle.stats.total_files,
                                    "fallbackDiagrams": bundle.stats.fallback_diagrams,
                                }))
                            }
                            Err(e) => DispatchResponse::err(500, e.to_string()),
                        }
                    }
                    Err(e) => DispatchResponse::err(500, e.to_string()),
                }
            }
            _ => {
                // Dynamic issue item routes: `/api/workspace/issues/{id}`
                if let Some(iid) = norm.strip_prefix("/api/workspace/issues/") {
                    let Some(dir) = scoped_dir() else {
                        return DispatchResponse::err(400, "No active workspace");
                    };
                    match method {
                        "PATCH" => {
                            let bundle = match load_workspace_bundle(&dir) {
                                Ok(b) => b,
                                Err(e) => return DispatchResponse::err(500, e.to_string()),
                            };
                            let title = match body.get("title").and_then(|v| v.as_str()) {
                                Some(raw) => {
                                    let t = raw.trim();
                                    if t.is_empty() {
                                        return DispatchResponse::err(400, "Issue title cannot be empty");
                                    }
                                    Some(t.to_string())
                                }
                                None => None,
                            };
                            let column = body.get("column").and_then(|v| v.as_str()).map(str::to_string);
                            let priority = body.get("priority").and_then(|v| v.as_str()).map(str::to_string);
                            let tags = body.get("tags").and_then(|v| v.as_array()).map(|arr| {
                                arr.iter()
                                    .filter_map(|x| x.as_str().map(str::to_string))
                                    .collect::<Vec<_>>()
                            });
                            let description = body.get("description").and_then(|v| v.as_str()).map(|s| s.trim().to_string());
                            let repro_steps = body.get("reproSteps").map(|v| {
                                v.as_str()
                                    .map(|s| s.trim().to_string())
                                    .filter(|s| !s.is_empty())
                            });
                            let target = body.get("target").map(|v| {
                                if v.is_null() {
                                    None
                                } else {
                                    serde_json::from_value::<RefTarget>(v.clone()).ok()
                                }
                            });
                            let resolution = body.get("resolution").map(|v| {
                                v.as_str()
                                    .map(|s| s.trim().to_string())
                                    .filter(|s| !s.is_empty())
                            });
                            let patch = UpdateIssuePatch {
                                title,
                                column,
                                priority,
                                tags,
                                description,
                                repro_steps,
                                target,
                                resolution,
                                ..Default::default()
                            };
                            match update_issue(&dir, &bundle.ir, iid, patch) {
                                Ok(Some(item)) => return DispatchResponse::ok(serde_json::to_value(item).unwrap_or(Value::Null)),
                                Ok(None) => return DispatchResponse::err(404, "Issue not found"),
                                Err(e) => return DispatchResponse::err(500, e.to_string()),
                            }
                        }
                        "DELETE" => match delete_issue(&dir, iid) {
                            Ok(true) => return DispatchResponse::ok(json!({ "deleted": true })),
                            Ok(false) => return DispatchResponse::err(404, "Issue not found"),
                            Err(e) => return DispatchResponse::err(500, e.to_string()),
                        },
                        _ => {}
                    }
                }
                // Dynamic comment item routes: `/api/workspace/comments/{id}`
                if let Some(cid) = norm.strip_prefix("/api/workspace/comments/") {
                    let Some(dir) = scoped_dir() else {
                        return DispatchResponse::err(400, "No active workspace");
                    };
                    match method {
                        "PATCH" => {
                            let status = body.get("status").and_then(|v| v.as_str()).map(str::to_string);
                            // 修改正文时与创建接口保持一致：裁剪空白并禁止提交空评论
                            let text = match body.get("body").and_then(|v| v.as_str()) {
                                Some(raw) => {
                                    let trimmed = raw.trim();
                                    if trimmed.is_empty() {
                                        return DispatchResponse::err(400, "Comment body cannot be empty");
                                    }
                                    Some(trimmed.to_string())
                                }
                                None => None,
                            };
                            let note = body.get("resolutionNote").and_then(|v| v.as_str()).map(str::to_string);
                            match update_comment(&dir, cid, status, text, note) {
                                Ok(Some(c)) => return DispatchResponse::ok(serde_json::to_value(c).unwrap_or(Value::Null)),
                                Ok(None) => return DispatchResponse::err(404, "Comment not found"),
                                Err(e) => return DispatchResponse::err(500, e.to_string()),
                            }
                        }
                        "DELETE" => match delete_comment(&dir, cid) {
                            Ok(true) => return DispatchResponse::ok(json!({ "deleted": true })),
                            Ok(false) => return DispatchResponse::err(404, "Comment not found"),
                            Err(e) => return DispatchResponse::err(500, e.to_string()),
                        },
                        _ => {}
                    }
                }
                DispatchResponse::err(404, format!("Unknown API route: {} {}", method, norm))
            }
        }
    }
}

fn enrich_recent(items: &[arch_runtime::RecentWorkspace]) -> Vec<Value> {
    items
        .iter()
        .map(|r| {
            json!({
                "path": r.path,
                "title": r.title,
                "lastOpenedAt": r.last_opened_at,
                "exists": Path::new(&r.path).is_dir(),
            })
        })
        .collect()
}

fn query_param(query: &str, key: &str) -> Option<String> {
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=')
            && k == key
        {
            return Some(percent_decode(v));
        }
    }
    None
}

fn percent_decode(s: &str) -> String {
    let mut bytes = Vec::with_capacity(s.len());
    let raw = s.as_bytes();
    let mut i = 0;
    while i < raw.len() {
        if raw[i] == b'%' && i + 2 < raw.len() {
            if let Ok(hex) = std::str::from_utf8(&raw[i + 1..i + 3])
                && let Ok(val) = u8::from_str_radix(hex, 16)
            {
                bytes.push(val);
                i += 3;
                continue;
            }
        } else if raw[i] == b'+' {
            bytes.push(b' ');
            i += 1;
            continue;
        }
        bytes.push(raw[i]);
        i += 1;
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

fn sanitize_filename(s: &str) -> String {
    let out: String = s
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    if out.is_empty() { "arch-export".into() } else { out }
}

async fn pick_folder_macos_fallback() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        let out = tokio::process::Command::new("osascript")
            .args(["-e", "POSIX path of (choose folder with prompt \"Select Arch Workspace\")"])
            .output()
            .await
            .ok()?;
        if out.status.success() {
            let p = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !p.is_empty() {
                return Some(PathBuf::from(p));
            }
        }
    }
    None
}
