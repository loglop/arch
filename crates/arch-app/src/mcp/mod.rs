pub mod dsl_check;
pub mod inline;
pub mod preview;

use crate::{fs_browser, AppDispatcher};
use arch_assets::get_mcp_html;
use base64::Engine as _;
use dsl_check::{build_check_result, build_dsl_result, CheckArgs, DslArgs};
use inline::{build_inline_result, InlineArgs};
use preview::{build_preview_result, resolve_workspace_dir, PreviewArgs};
use serde::Deserialize;
use serde_json::{json, Value};
use std::io::{BufRead, Write};
use std::path::PathBuf;
use std::sync::Arc;

pub const ARCH_PREVIEW_RESOURCE_URI: &str = "ui://arch/preview.html";
pub const ARCH_INLINE_RESOURCE_URI: &str = "ui://arch/inline.html";
pub const ARCH_MCP_APP_MIME: &str = "text/html;profile=mcp-app";
pub const ARCH_MCP_APP_HTML_ENV: &str = "ARCH_MCP_APP_HTML";
pub const ARCH_MCP_INLINE_HTML_ENV: &str = "ARCH_MCP_INLINE_HTML";
pub const ARCH_MCP_UI_HEADER_ENV: &str = "ARCH_MCP_UI_HEADER";
pub const HEADER_MCP_CLIENT_UI: &str = "X-MCP-Client-UI";

/// Return ordered HTTP header names to inspect for MCP client UI capability:
/// optional gateway header override via `ARCH_MCP_UI_HEADER`, then standard `X-MCP-Client-UI`.
pub fn configured_ui_header_names() -> Vec<String> {
    let mut names = Vec::with_capacity(2);
    if let Ok(raw) = std::env::var(ARCH_MCP_UI_HEADER_ENV) {
        let trimmed = raw.trim();
        if !trimmed.is_empty() && !trimmed.eq_ignore_ascii_case(HEADER_MCP_CLIENT_UI) {
            names.push(trimmed.to_string());
        }
    }
    names.push(HEADER_MCP_CLIENT_UI.to_string());
    names
}

/// 受控媒体内联 data URI 上限（避免单次工具响应过大）。
const MAX_INLINE_ASSET_BYTES: usize = 8 * 1024 * 1024;

#[derive(Clone)]
pub struct McpContext {
    pub dispatcher: Arc<AppDispatcher>,
    pub default_workspace: Option<PathBuf>,
    pub client_has_ui: bool,
}

impl McpContext {
    pub fn effective_client_has_ui(&self) -> bool {
        if let Ok(v) = std::env::var("ARCH_MCP_FORCE_UI") {
            let trimmed = v.trim();
            if trimmed == "1" || trimmed.eq_ignore_ascii_case("true") {
                return true;
            }
            if trimmed == "0" || trimmed.eq_ignore_ascii_case("false") {
                return false;
            }
        }
        self.client_has_ui
    }
}

/// Detect UI capability from an HTTP request header (`X-MCP-Client-UI: 1` / `true`, or custom
/// header configured via `ARCH_MCP_UI_HEADER`), falling back to `initialize`
/// `params.capabilities.extensions["io.modelcontextprotocol/ui"]`.
pub fn detect_ui_capability(header_value: Option<&str>, msg: &Value) -> bool {
    if let Some(raw) = header_value {
        let trimmed = raw.trim();
        if trimmed == "1" || trimmed.eq_ignore_ascii_case("true") {
            return true;
        }
        if trimmed == "0" || trimmed.eq_ignore_ascii_case("false") {
            return false;
        }
    }
    msg.get("params")
        .and_then(|p| p.get("capabilities"))
        .and_then(|c| c.get("extensions"))
        .and_then(|e| e.get("io.modelcontextprotocol/ui"))
        .is_some()
}

pub fn tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "arch_preview",
            "title": "Arch Preview",
            "description": "Compile and interactively preview an ArchDSL workspace (diagrams, views, decisions, presets, diagnostics, comments, and issues). All arguments are optional; omitting workspace lists registered workspaces and opens the most recent one. Use `arch_dsl` to look up syntax and `arch_check` to validate `.arch` edits before previewing.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "workspace": {
                        "type": "string",
                        "description": "Optional workspace path (~ supported), registered workspace title, or directory basename. Omit to auto-select the most recent registered workspace."
                    },
                    "view": {
                        "type": "string",
                        "description": "Optional view id or diagram id (graph/sequence/er/timeline/table/doc/board/ui) to focus."
                    },
                    "preset": {
                        "type": "string",
                        "description": "Optional decision preset name defined in workspace.arch."
                    },
                    "decisions": {
                        "type": "object",
                        "description": "Optional decision overrides (decision id -> string | boolean | string[]).",
                        "additionalProperties": true
                    }
                }
            },
            "_meta": {
                "ui": {
                    "resourceUri": ARCH_PREVIEW_RESOURCE_URI
                },
                "com.google.antigravity/ui": {
                    "entrypoints": [
                        {
                            "type": "aux_pane",
                            "title": "Arch Preview"
                        }
                    ]
                }
            }
        }),
        json!({
            "name": "arch_inline",
            "title": "Render Inline Arch Diagram",
            "description": "Compile a single inline ArchDSL snippet (`source`) or single local `.arch` file (`file`) in memory and render it directly inline in the chat conversation with interactive decision switching, zoom/pan, screen switching, and multi-diagram tabs (graph/sequence/er/timeline/table/doc/board/ui). Recommended flow: call `arch_dsl(topic)` when unsure of syntax and `arch_check(source/file)` to verify zero errors first. Fails closed without rendering a broken card when compilation errors occur (unless `allowErrors: true`). Pass either `source` or `file`; no workspace directory or disk writes required.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "source": {
                        "type": "string",
                        "description": "Raw ArchDSL source text for a self-contained single file (`workspace { ... }` block is optional)."
                    },
                    "file": {
                        "type": "string",
                        "description": "Path to a single local `.arch` file (~ supported) to read and render inline without repeating its contents."
                    },
                    "title": {
                        "type": "string",
                        "description": "Optional display title used when the DSL omits a `workspace \"...\"` header."
                    },
                    "view": {
                        "type": "string",
                        "description": "Optional view id or diagram id to focus initially."
                    },
                    "preset": {
                        "type": "string",
                        "description": "Optional decision preset name defined in the DSL."
                    },
                    "decisions": {
                        "type": "object",
                        "description": "Optional initial decision overrides (decision id -> string | boolean | string[]).",
                        "additionalProperties": true
                    },
                    "height": {
                        "type": "integer",
                        "description": "Optional inline panel height in pixels (clamped to 280..780, default 540)."
                    },
                    "allowErrors": {
                        "type": "boolean",
                        "description": "Optional escape hatch (default false). When false, arch_inline aborts with diagnostics instead of rendering a broken card if compilation errors occur or no diagrams are produced."
                    }
                }
            },
            "_meta": {
                "ui": {
                    "resourceUri": ARCH_INLINE_RESOURCE_URI
                }
            }
        }),
        json!({
            "name": "arch_dsl",
            "title": "ArchDSL Syntax Reference",
            "description": "Look up built-in ArchDSL syntax reference, modeling rules, and runnable examples on demand before writing or editing `.arch` diagrams. Omit arguments (or set `list: true`) to get the concise 16-topic index; pass `topic` (e.g. `overview`, `ui`, `graph`, `choice`, `sequence`, `er`, `timeline`, `table`, `doc`, `board`, `code`, `layout`, `view`, or `all`) for exact syntax and static validation rules.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "topic": {
                        "type": "string",
                        "description": "Optional topic id, alias, or keyword (e.g. `overview`, `workspace`, `code`, `decision`, `choice`, `graph`, `layout`, `er`, `timeline`, `sequence`, `table`, `doc`, `board`, `ui`, `view`, `workflow`, or `all`). Omit to list available topics."
                    },
                    "list": {
                        "type": "boolean",
                        "description": "When true, return the concise topic index with ids, aliases, and one-line summaries."
                    }
                }
            }
        }),
        json!({
            "name": "arch_check",
            "title": "Validate ArchDSL",
            "description": "Statically compile and validate ArchDSL syntax, choice branch coverage, cross-diagram references, media mounts, and code anchors WITHOUT triggering UI rendering. Pass at most one of `source` (inline snippet), `file` (single `.arch` file), or `workspace` (workspace directory, title, or basename; omit all three to validate the active/most recent registered workspace). Always run this before calling `arch_inline` or after editing `.arch` files.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "source": {
                        "type": "string",
                        "description": "Optional raw inline ArchDSL source text to validate in memory (zero disk writes)."
                    },
                    "file": {
                        "type": "string",
                        "description": "Optional path to a single local `.arch` file (~ supported) to validate."
                    },
                    "workspace": {
                        "type": "string",
                        "description": "Optional workspace path (~ supported), registered workspace title, or directory basename to validate as a multi-file workspace."
                    },
                    "strict": {
                        "type": "boolean",
                        "description": "When true, treat compiler warnings as validation failure (`ok: false`). Defaults to false (errors only)."
                    }
                }
            }
        }),
        json!({
            "name": "arch_api_dispatch",
            "title": "Arch Studio API Dispatch",
            "description": "App-only transport bridge forwarding Arch Studio UI /api/* requests to AppDispatcher with per-call workspace isolation.",
            "inputSchema": {
                "type": "object",
                "required": ["method", "path"],
                "properties": {
                    "method": { "type": "string" },
                    "path": { "type": "string" },
                    "body": {},
                    "workspace": { "type": "string" }
                }
            },
            "_meta": {
                "ui": {
                    "visibility": ["app"]
                }
            }
        }),
        json!({
            "name": "arch_workspace_asset",
            "title": "Arch Workspace Media Asset",
            "description": "App-only helper that resolves a declared workspace media asset (@img/@audio) into an inline data URI for sandboxed MCP App CSP.",
            "inputSchema": {
                "type": "object",
                "required": ["mount", "path"],
                "properties": {
                    "workspace": { "type": "string" },
                    "mount": { "type": "string" },
                    "path": { "type": "string" }
                }
            },
            "_meta": {
                "ui": {
                    "visibility": ["app"]
                }
            }
        }),
    ]
}

pub async fn handle_mcp_request(ctx: &McpContext, msg: &Value) -> Option<Value> {
    let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
    let id = msg.get("id").filter(|v| !v.is_null())?.clone();
    let params = msg.get("params").cloned().unwrap_or_else(|| json!({}));

    match method {
        "initialize" => {
            let proto = params
                .get("protocolVersion")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("2025-03-26");
            Some(json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "protocolVersion": proto,
                    "capabilities": {
                        "resources": {},
                        "tools": {}
                    },
                    "serverInfo": {
                        "name": "arch",
                        "version": env!("CARGO_PKG_VERSION")
                    }
                }
            }))
        }
        "ping" => Some(json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {}
        })),
        "prompts/list" => Some(json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": { "prompts": [] }
        })),
        "resources/list" => Some(json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "resources": [
                    {
                        "uri": ARCH_PREVIEW_RESOURCE_URI,
                        "name": "arch-preview",
                        "title": "Arch Preview",
                        "description": "Full interactive Arch Studio MCP App (same UI, layout engine, and collaboration plane as Web/Desktop).",
                        "mimeType": ARCH_MCP_APP_MIME,
                        "_meta": {
                            "ui": { "prefersBorder": false }
                        }
                    },
                    {
                        "uri": ARCH_INLINE_RESOURCE_URI,
                        "name": "arch-inline",
                        "title": "Arch Inline Diagram",
                        "description": "Chromeless inline ArchDSL diagram card sharing Arch Studio's exact canvas & ELK layout engine for single-file chat previews.",
                        "mimeType": ARCH_MCP_APP_MIME,
                        "_meta": {
                            "ui": { "prefersBorder": false }
                        }
                    }
                ]
            }
        })),
        "resources/read" => {
            let uri = params.get("uri").and_then(Value::as_str).unwrap_or("");
            if uri == ARCH_PREVIEW_RESOURCE_URI || uri == ARCH_INLINE_RESOURCE_URI {
                let html = if uri == ARCH_INLINE_RESOURCE_URI {
                    get_mcp_html("inline.html", ARCH_MCP_INLINE_HTML_ENV)
                } else {
                    get_mcp_html("preview.html", ARCH_MCP_APP_HTML_ENV)
                };
                Some(json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "contents": [
                            {
                                "uri": uri,
                                "mimeType": ARCH_MCP_APP_MIME,
                                "text": html,
                                "_meta": {
                                    "ui": { "prefersBorder": false }
                                }
                            }
                        ]
                    }
                }))
            } else {
                Some(json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": {
                        "code": -32602,
                        "message": format!("Unknown resource URI: {uri}")
                    }
                }))
            }
        }
        "tools/list" => Some(json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "tools": tool_definitions()
            }
        })),
        "tools/call" => {
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            match call_tool(ctx, name, &args).await {
                Ok(result) => Some(json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": result
                })),
                Err(err_msg) => Some(json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": {
                        "code": -32602,
                        "message": err_msg
                    }
                })),
            }
        }
        other => Some(json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": {
                "code": -32601,
                "message": format!("Method not found: {other}")
            }
        })),
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiDispatchArgs {
    method: String,
    path: String,
    #[serde(default)]
    body: Value,
    #[serde(default)]
    workspace: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceAssetArgs {
    #[serde(default)]
    workspace: Option<String>,
    mount: String,
    path: String,
}

fn resolve_optional_workspace_override(
    ctx: &McpContext,
    raw: Option<&str>,
) -> Option<PathBuf> {
    let trimmed = raw.map(str::trim).filter(|s| !s.is_empty());
    if let Some(s) = trimmed {
        let expanded = fs_browser::expand_tilde_path(s);
        if expanded.is_dir() {
            return Some(std::fs::canonicalize(&expanded).unwrap_or(expanded));
        }
        if let Ok(Some(resolved)) = resolve_workspace_dir(
            ctx.dispatcher.data_dir(),
            ctx.default_workspace.as_deref(),
            Some(s),
        ) {
            return Some(resolved);
        }
    }
    ctx.default_workspace.clone()
}

async fn call_tool(ctx: &McpContext, name: &str, args: &Value) -> Result<Value, String> {
    let has_ui = ctx.effective_client_has_ui();
    match name {
        "arch_preview" => {
            let parsed: PreviewArgs = serde_json::from_value(args.clone()).unwrap_or_default();
            let data_dir = ctx.dispatcher.data_dir().to_path_buf();
            let default_ws = ctx.default_workspace.clone();
            let (markdown, structured) = tokio::task::spawn_blocking(move || {
                build_preview_result(&data_dir, default_ws.as_deref(), &parsed, has_ui)
            })
            .await
            .map_err(|e| format!("arch_preview task failed: {e}"))?;
            Ok(json!({
                "content": [{ "type": "text", "text": markdown }],
                "structuredContent": structured,
            }))
        }
        "arch_inline" => {
            let parsed: InlineArgs = serde_json::from_value(args.clone())
                .map_err(|e| format!("Invalid arch_inline arguments: {e}"))?;
            let (markdown, structured) =
                tokio::task::spawn_blocking(move || build_inline_result(&parsed))
                    .await
                    .map_err(|e| format!("arch_inline task failed: {e}"))??;
            Ok(json!({
                "content": [{ "type": "text", "text": markdown }],
                "structuredContent": structured,
            }))
        }
        "arch_dsl" => {
            let parsed: DslArgs = serde_json::from_value(args.clone())
                .map_err(|e| format!("Invalid arch_dsl arguments: {e}"))?;
            let (markdown, structured) = build_dsl_result(&parsed)?;
            Ok(json!({
                "content": [{ "type": "text", "text": markdown }],
                "structuredContent": structured,
            }))
        }
        "arch_check" => {
            let parsed: CheckArgs = serde_json::from_value(args.clone())
                .map_err(|e| format!("Invalid arch_check arguments: {e}"))?;
            let data_dir = ctx.dispatcher.data_dir().to_path_buf();
            let default_ws = ctx.default_workspace.clone();
            let (markdown, structured) = tokio::task::spawn_blocking(move || {
                build_check_result(&data_dir, default_ws.as_deref(), &parsed)
            })
            .await
            .map_err(|e| format!("arch_check task failed: {e}"))??;
            Ok(json!({
                "content": [{ "type": "text", "text": markdown }],
                "structuredContent": structured,
            }))
        }
        "arch_api_dispatch" => {
            let parsed: ApiDispatchArgs = serde_json::from_value(args.clone())
                .map_err(|e| format!("Invalid arch_api_dispatch arguments: {e}"))?;
            let method = parsed.method.trim().to_ascii_uppercase();
            let path = parsed.path.trim();
            if !path.starts_with("/api/") {
                return Err(format!("Unsupported API path: {path}"));
            }
            let ws_override = resolve_optional_workspace_override(ctx, parsed.workspace.as_deref());
            let resp = ctx
                .dispatcher
                .dispatch_scoped(ws_override.as_deref(), true, &method, path, parsed.body)
                .await;
            Ok(json!({
                "content": [{ "type": "text", "text": format!("{} {} -> {}", method, path, resp.status) }],
                "structuredContent": {
                    "status": resp.status,
                    "data": resp.data,
                }
            }))
        }
        "arch_workspace_asset" => {
            let parsed: WorkspaceAssetArgs = serde_json::from_value(args.clone())
                .map_err(|e| format!("Invalid arch_workspace_asset arguments: {e}"))?;
            let ws_override = resolve_optional_workspace_override(ctx, parsed.workspace.as_deref());
            let dispatcher = ctx.dispatcher.clone();
            let mount = parsed.mount;
            let rel_path = parsed.path;
            let resolved = tokio::task::spawn_blocking(move || {
                dispatcher.resolve_workspace_asset_for(ws_override.as_deref(), &mount, &rel_path)
            })
            .await
            .map_err(|e| format!("asset task failed: {e}"))?;

            match resolved {
                Ok((bytes, mime)) => {
                    if bytes.len() > MAX_INLINE_ASSET_BYTES {
                        return Ok(json!({
                            "content": [{ "type": "text", "text": "Asset exceeds 8 MiB inline limit" }],
                            "structuredContent": {
                                "ok": false,
                                "status": 413,
                                "error": "Asset exceeds 8 MiB MCP inline data URI limit",
                            }
                        }));
                    }
                    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
                    let data_url = format!("data:{mime};base64,{encoded}");
                    Ok(json!({
                        "content": [{ "type": "text", "text": format!("Loaded {mime} ({} bytes)", bytes.len()) }],
                        "structuredContent": {
                            "ok": true,
                            "status": 200,
                            "mime": mime,
                            "dataUrl": data_url,
                        }
                    }))
                }
                Err((status, msg)) => Ok(json!({
                    "content": [{ "type": "text", "text": msg }],
                    "structuredContent": {
                        "ok": false,
                        "status": status,
                        "error": msg,
                    }
                })),
            }
        }
        other => Err(format!("Unknown MCP tool: {other}")),
    }
}

/// Stateful stdio MCP runner for `arch mcp`.
pub struct McpServerSession {
    dispatcher: Arc<AppDispatcher>,
    default_workspace: Option<PathBuf>,
    client_has_ui_extension: bool,
}

impl McpServerSession {
    pub fn new(dispatcher: Arc<AppDispatcher>, default_workspace: Option<PathBuf>) -> Self {
        Self {
            dispatcher,
            default_workspace,
            client_has_ui_extension: false,
        }
    }

    pub async fn handle_message(&mut self, msg: &Value) -> Option<Value> {
        if msg.get("method").and_then(Value::as_str) == Some("initialize") {
            self.client_has_ui_extension = detect_ui_capability(None, msg);
        }
        let ctx = McpContext {
            dispatcher: self.dispatcher.clone(),
            default_workspace: self.default_workspace.clone(),
            client_has_ui: self.client_has_ui_extension,
        };
        handle_mcp_request(&ctx, msg).await
    }

    pub async fn run_stdio(&mut self) -> anyhow::Result<()> {
        let stdin = std::io::stdin();
        let stdout = std::io::stdout();
        let mut out = stdout.lock();
        for line in stdin.lock().lines() {
            let line = line?;
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(msg) = serde_json::from_str::<Value>(trimmed) else {
                let err = json!({
                    "jsonrpc": "2.0",
                    "id": Value::Null,
                    "error": { "code": -32700, "message": "Parse error" }
                });
                writeln!(out, "{err}")?;
                out.flush()?;
                continue;
            };
            if let Some(resp) = self.handle_message(&msg).await {
                writeln!(out, "{resp}")?;
                out.flush()?;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(prefix: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("{prefix}-{nanos}"));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[tokio::test]
    async fn mcp_handshake_tools_and_resources() {
        let data_dir = make_temp_dir("arch-mcp-data");
        let dispatcher = AppDispatcher::new(data_dir.clone(), None);
        let mut session = McpServerSession::new(dispatcher, None);

        let init = session
            .handle_message(&json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": "2025-03-26",
                    "capabilities": {
                        "extensions": { "io.modelcontextprotocol/ui": {} }
                    }
                }
            }))
            .await
            .expect("initialize response");
        assert!(session.client_has_ui_extension);
        assert_eq!(init["result"]["serverInfo"]["name"], "arch");

        let tools = session
            .handle_message(&json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }))
            .await
            .expect("tools/list response");
        let tool_list = tools["result"]["tools"].as_array().unwrap();
        assert_eq!(tool_list.len(), 6);
        assert_eq!(tool_list[0]["name"], "arch_preview");
        assert_eq!(
            tool_list[0]["_meta"]["ui"]["resourceUri"],
            ARCH_PREVIEW_RESOURCE_URI
        );
        assert_eq!(
            tool_list[0]["_meta"]["com.google.antigravity/ui"]["entrypoints"][0]["type"],
            "aux_pane"
        );
        assert_eq!(tool_list[1]["name"], "arch_inline");
        assert_eq!(
            tool_list[1]["_meta"]["ui"]["resourceUri"],
            ARCH_INLINE_RESOURCE_URI
        );
        assert!(tool_list[1]["_meta"].get("com.google.antigravity/ui").is_none());
        assert_eq!(tool_list[2]["name"], "arch_dsl");
        assert!(tool_list[2].get("_meta").is_none());
        assert_eq!(tool_list[3]["name"], "arch_check");
        assert!(tool_list[3].get("_meta").is_none());
        assert_eq!(tool_list[4]["name"], "arch_api_dispatch");
        assert_eq!(tool_list[4]["_meta"]["ui"]["visibility"][0], "app");
        assert_eq!(tool_list[5]["name"], "arch_workspace_asset");
        assert_eq!(tool_list[5]["_meta"]["ui"]["visibility"][0], "app");

        let res = session
            .handle_message(&json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "resources/read",
                "params": { "uri": ARCH_PREVIEW_RESOURCE_URI }
            }))
            .await
            .expect("resources/read response");
        assert_eq!(res["result"]["contents"][0]["mimeType"], ARCH_MCP_APP_MIME);
        let html = res["result"]["contents"][0]["text"].as_str().unwrap();
        assert!(html.contains("<!doctype html") || html.contains("<!DOCTYPE html"));

        let res_inline = session
            .handle_message(&json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "resources/read",
                "params": { "uri": ARCH_INLINE_RESOURCE_URI }
            }))
            .await
            .expect("resources/read inline response");
        assert_eq!(res_inline["result"]["contents"][0]["mimeType"], ARCH_MCP_APP_MIME);
        let inline_html = res_inline["result"]["contents"][0]["text"].as_str().unwrap();
        assert!(inline_html.contains("<!doctype html") || inline_html.contains("<!DOCTYPE html"));

        let _ = std::fs::remove_dir_all(data_dir);
    }

    #[tokio::test]
    async fn mcp_inline_compiles_source_and_single_file() {
        let data_dir = make_temp_dir("arch-mcp-inline-data");
        let dispatcher = AppDispatcher::new(data_dir.clone(), None);
        let ctx = McpContext {
            dispatcher,
            default_workspace: None,
            client_has_ui: true,
        };

        let dsl = r#"
decision cache "Cache Strategy" {
  default: redis
  options {
    redis "Redis Cluster"
    local "In-Process LRU"
  }
}
graph flow "Checkout Flow" {
  A "API Gateway"
  choice cache {
    option redis {
      B1 "Redis Cache"
      A ==> B1
    }
    option local {
      B2 "Local LRU"
      A ==> B2
    }
  }
}
"#;
        let inline_res = handle_mcp_request(
            &ctx,
            &json!({
                "jsonrpc": "2.0",
                "id": 20,
                "method": "tools/call",
                "params": {
                    "name": "arch_inline",
                    "arguments": {
                        "source": dsl,
                        "title": "Checkout Cache Options",
                        "decisions": { "cache": "local" },
                        "height": 600
                    }
                }
            }),
        )
        .await
        .expect("arch_inline response");
        let sc = &inline_res["result"]["structuredContent"];
        assert_eq!(sc["mode"], "inline");
        assert_eq!(sc["height"], 600);
        assert_eq!(sc["initialDiagramKind"], "graph");
        assert_eq!(sc["initialDiagramId"], "flow");
        assert_eq!(sc["bundle"]["ir"]["meta"]["title"], "Checkout Cache Options");
        assert_eq!(sc["bundle"]["state"]["decisions"]["cache"], "local");

        // Also test reading a single .arch file from disk
        let single_file = data_dir.join("quick.arch");
        std::fs::write(&single_file, "graph g \"Quick\" { N1 \"One\" N2 \"Two\" N1 ==> N2 }").unwrap();
        let file_res = handle_mcp_request(
            &ctx,
            &json!({
                "jsonrpc": "2.0",
                "id": 21,
                "method": "tools/call",
                "params": {
                    "name": "arch_inline",
                    "arguments": { "file": single_file.to_string_lossy() }
                }
            }),
        )
        .await
        .expect("arch_inline file response");
        assert_eq!(
            file_res["result"]["structuredContent"]["bundle"]["ir"]["graphs"][0]["id"],
            "g"
        );
        assert_eq!(
            file_res["result"]["structuredContent"]["bundle"]["ir"]["meta"]["title"],
            "quick"
        );

        // Also test zero-disk inline interactive `ui` wireframe confirmation
        let ui_dsl = r#"
ui quick_proto "Order Drawer Prototype" {
  screen main "Orders" {
    device: desktop
    button add_btn "New Order" { variant: primary, go: #new_drawer }
  }
  screen new_drawer "Create Order" {
    device: drawer
    input cust "Customer" { required }
  }
}
"#;
        let ui_res = handle_mcp_request(
            &ctx,
            &json!({
                "jsonrpc": "2.0",
                "id": 22,
                "method": "tools/call",
                "params": {
                    "name": "arch_inline",
                    "arguments": { "source": ui_dsl }
                }
            }),
        )
        .await
        .expect("arch_inline ui response");
        let ui_sc = &ui_res["result"]["structuredContent"];
        assert_eq!(ui_sc["initialDiagramKind"], "ui");
        assert_eq!(ui_sc["initialDiagramId"], "quick_proto");
        assert_eq!(ui_sc["bundle"]["ir"]["uis"][0]["screens"].as_array().unwrap().len(), 2);

        let _ = std::fs::remove_dir_all(data_dir);
    }

    #[tokio::test]
    async fn mcp_preview_and_api_dispatch_roundtrip() {
        let data_dir = make_temp_dir("arch-mcp-rt-data");
        let ws_dir = make_temp_dir("arch-mcp-rt-ws");
        arch_assets::scaffold_starter_workspace(&ws_dir, "Test MCP Arch").unwrap();
        arch_runtime::register_workspace(&data_dir, &ws_dir, "Test MCP Arch").unwrap();

        let dispatcher = AppDispatcher::new(data_dir.clone(), None);
        let ctx = McpContext {
            dispatcher,
            default_workspace: None,
            client_has_ui: true,
        };

        // Empty arguments `{}` auto-selects most recent workspace
        let preview = handle_mcp_request(
            &ctx,
            &json!({
                "jsonrpc": "2.0",
                "id": 10,
                "method": "tools/call",
                "params": { "name": "arch_preview", "arguments": {} }
            }),
        )
        .await
        .expect("arch_preview response");
        let sc = &preview["result"]["structuredContent"];
        assert_eq!(sc["schemaVersion"], 2);
        assert_eq!(sc["empty"], false);
        assert_eq!(sc["workspace"]["title"], "Test MCP Arch");
        assert!(sc["studioUrl"].as_str().unwrap().starts_with("https://arch.localhost/"));
        assert!(preview["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("Test MCP Arch"));

        // Fetch full WorkspaceBundle via app-only arch_api_dispatch
        let current = handle_mcp_request(
            &ctx,
            &json!({
                "jsonrpc": "2.0",
                "id": 11,
                "method": "tools/call",
                "params": {
                    "name": "arch_api_dispatch",
                    "arguments": {
                        "method": "GET",
                        "path": "/api/workspace/current",
                        "workspace": ws_dir.to_string_lossy()
                    }
                }
            }),
        )
        .await
        .expect("arch_api_dispatch GET current");
        assert_eq!(current["result"]["structuredContent"]["status"], 200);
        assert_eq!(
            current["result"]["structuredContent"]["data"]["ir"]["meta"]["title"],
            "Test MCP Arch"
        );

        // Append comment via standard Studio API through arch_api_dispatch
        let added = handle_mcp_request(
            &ctx,
            &json!({
                "jsonrpc": "2.0",
                "id": 12,
                "method": "tools/call",
                "params": {
                    "name": "arch_api_dispatch",
                    "arguments": {
                        "method": "POST",
                        "path": "/api/workspace/comments",
                        "workspace": ws_dir.to_string_lossy(),
                        "body": {
                            "target": { "kind": "node", "diagram": "overview", "id": "N1_FULL" },
                            "body": "Add retry backoff before batch launch",
                            "activeDecisions": {}
                        }
                    }
                }
            }),
        )
        .await
        .expect("arch_api_dispatch POST comments");
        assert_eq!(added["result"]["structuredContent"]["status"], 200);
        assert_eq!(
            added["result"]["structuredContent"]["data"]["body"],
            "Add retry backoff before batch launch"
        );

        let _ = std::fs::remove_dir_all(data_dir);
        let _ = std::fs::remove_dir_all(ws_dir);
    }

    #[tokio::test]
    async fn mcp_dsl_lists_topics_and_resolves_aliases_and_unknowns() {
        let data_dir = make_temp_dir("arch-mcp-dsl-data");
        let dispatcher = AppDispatcher::new(data_dir.clone(), None);
        let ctx = McpContext {
            dispatcher,
            default_workspace: None,
            client_has_ui: true,
        };

        // 缺省参数返回精简主题目录
        let list_res = handle_mcp_request(
            &ctx,
            &json!({
                "jsonrpc": "2.0",
                "id": 30,
                "method": "tools/call",
                "params": { "name": "arch_dsl", "arguments": {} }
            }),
        )
        .await
        .expect("arch_dsl list response");
        assert_eq!(list_res["result"]["structuredContent"]["mode"], "list");
        assert!(
            list_res["result"]["structuredContent"]["topics"]
                .as_array()
                .unwrap()
                .len()
                >= 15
        );

        // 支持别名查询具体主题
        let ui_res = handle_mcp_request(
            &ctx,
            &json!({
                "jsonrpc": "2.0",
                "id": 31,
                "method": "tools/call",
                "params": { "name": "arch_dsl", "arguments": { "topic": "wireframe" } }
            }),
        )
        .await
        .expect("arch_dsl wireframe response");
        assert_eq!(ui_res["result"]["structuredContent"]["mode"], "topic");
        assert_eq!(ui_res["result"]["structuredContent"]["topic"]["id"], "ui");
        assert!(ui_res["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("device: drawer"));

        // 支持 all 获取完整手册
        let all_res = handle_mcp_request(
            &ctx,
            &json!({
                "jsonrpc": "2.0",
                "id": 32,
                "method": "tools/call",
                "params": { "name": "arch_dsl", "arguments": { "topic": "all" } }
            }),
        )
        .await
        .expect("arch_dsl all response");
        assert_eq!(all_res["result"]["structuredContent"]["mode"], "all");

        // 未知主题返回可读错误并列出可用主题
        let bad_res = handle_mcp_request(
            &ctx,
            &json!({
                "jsonrpc": "2.0",
                "id": 33,
                "method": "tools/call",
                "params": { "name": "arch_dsl", "arguments": { "topic": "nonexistent_topic_xyz" } }
            }),
        )
        .await
        .expect("arch_dsl bad response");
        assert!(bad_res.get("result").is_none());
        assert!(bad_res["error"]["message"]
            .as_str()
            .unwrap()
            .contains("Available topics:"));

        let _ = std::fs::remove_dir_all(data_dir);
    }

    #[tokio::test]
    async fn mcp_check_validates_source_file_workspace_and_strict_mode() {
        let data_dir = make_temp_dir("arch-mcp-check-data");
        let ws_dir = make_temp_dir("arch-mcp-check-ws");
        arch_assets::scaffold_starter_workspace(&ws_dir, "Check MCP WS").unwrap();

        let dispatcher = AppDispatcher::new(data_dir.clone(), None);
        let ctx = McpContext {
            dispatcher,
            default_workspace: None,
            client_has_ui: true,
        };

        // 合法 snippet
        let ok_res = handle_mcp_request(
            &ctx,
            &json!({
                "jsonrpc": "2.0",
                "id": 40,
                "method": "tools/call",
                "params": {
                    "name": "arch_check",
                    "arguments": { "source": "graph g \"Demo\" { A \"Start\" B \"End\" A -> B }" }
                }
            }),
        )
        .await
        .expect("arch_check ok response");
        let sc = &ok_res["result"]["structuredContent"];
        assert_eq!(sc["ok"], true);
        assert_eq!(sc["renderable"], true);
        assert_eq!(sc["errorCount"], 0);
        assert_eq!(sc["diagrams"]["graphs"], 1);

        // 存在编译错误：返回 ok=false 与精确诊断
        let err_dsl = r#"
decision mode "Mode" {
  default: a
  options { a "A" b "B" }
}
graph g "Bad" {
  N0 "Node" {
    when (mode == a) { label: "Forbidden inline when" }
  }
}
"#;
        let err_res = handle_mcp_request(
            &ctx,
            &json!({
                "jsonrpc": "2.0",
                "id": 41,
                "method": "tools/call",
                "params": { "name": "arch_check", "arguments": { "source": err_dsl } }
            }),
        )
        .await
        .expect("arch_check error response");
        let err_sc = &err_res["result"]["structuredContent"];
        assert_eq!(err_sc["ok"], false);
        assert_eq!(err_sc["renderable"], false);
        assert!(err_sc["errorCount"].as_u64().unwrap() >= 1);
        assert!(!err_sc["diagnostics"].as_array().unwrap().is_empty());

        // 仅存在 warning：默认 ok=true，strict=true 时 ok=false
        let warn_dsl = r#"
decision mode "Mode" {
  default: a
  options { a "A" b "B" }
}
graph g "Missing Branch" {
  choice mode {
    option a { N1 "Only A" }
  }
}
"#;
        let warn_loose = handle_mcp_request(
            &ctx,
            &json!({
                "jsonrpc": "2.0",
                "id": 42,
                "method": "tools/call",
                "params": { "name": "arch_check", "arguments": { "source": warn_dsl } }
            }),
        )
        .await
        .expect("arch_check warning loose response");
        assert_eq!(warn_loose["result"]["structuredContent"]["ok"], true);
        assert!(warn_loose["result"]["structuredContent"]["warningCount"].as_u64().unwrap() >= 1);

        let warn_strict = handle_mcp_request(
            &ctx,
            &json!({
                "jsonrpc": "2.0",
                "id": 43,
                "method": "tools/call",
                "params": { "name": "arch_check", "arguments": { "source": warn_dsl, "strict": true } }
            }),
        )
        .await
        .expect("arch_check warning strict response");
        assert_eq!(warn_strict["result"]["structuredContent"]["ok"], false);

        // 校验多文件工作区目录
        let ws_res = handle_mcp_request(
            &ctx,
            &json!({
                "jsonrpc": "2.0",
                "id": 44,
                "method": "tools/call",
                "params": { "name": "arch_check", "arguments": { "workspace": ws_dir.to_string_lossy() } }
            }),
        )
        .await
        .expect("arch_check workspace response");
        assert_eq!(ws_res["result"]["structuredContent"]["ok"], true);
        assert_eq!(ws_res["result"]["structuredContent"]["targetKind"], "workspace");

        // 同时传入多个目标参数时报错拒绝
        let multi_res = handle_mcp_request(
            &ctx,
            &json!({
                "jsonrpc": "2.0",
                "id": 45,
                "method": "tools/call",
                "params": {
                    "name": "arch_check",
                    "arguments": { "source": "graph g \"G\" { A \"A\" }", "workspace": ws_dir.to_string_lossy() }
                }
            }),
        )
        .await
        .expect("arch_check multi-target error");
        assert!(multi_res.get("result").is_none());
        assert!(multi_res["error"]["message"]
            .as_str()
            .unwrap()
            .contains("at most one"));

        let _ = std::fs::remove_dir_all(data_dir);
        let _ = std::fs::remove_dir_all(ws_dir);
    }

    #[tokio::test]
    async fn mcp_inline_fails_closed_on_errors_and_empty_unless_allowed() {
        let data_dir = make_temp_dir("arch-mcp-inline-gate-data");
        let dispatcher = AppDispatcher::new(data_dir.clone(), None);
        let ctx = McpContext {
            dispatcher,
            default_workspace: None,
            client_has_ui: true,
        };

        let bad_dsl = r#"
decision mode "Mode" {
  default: a
  options { a "A" }
}
graph g "Broken" {
  choice mode {
    option unknown_opt { N1 "Bad" }
  }
}
"#;
        // 默认 fail-closed：不返回 result/structuredContent，阻止挂载废卡片
        let blocked = handle_mcp_request(
            &ctx,
            &json!({
                "jsonrpc": "2.0",
                "id": 50,
                "method": "tools/call",
                "params": { "name": "arch_inline", "arguments": { "source": bad_dsl } }
            }),
        )
        .await
        .expect("arch_inline fail-closed response");
        assert!(blocked.get("result").is_none());
        let err_msg = blocked["error"]["message"].as_str().unwrap();
        assert!(err_msg.contains("inline render aborted"));
        assert!(err_msg.contains("unknown_opt"));

        // 无可渲染图谱（仅 workspace 头）同样拒绝渲染
        let empty = handle_mcp_request(
            &ctx,
            &json!({
                "jsonrpc": "2.0",
                "id": 51,
                "method": "tools/call",
                "params": { "name": "arch_inline", "arguments": { "source": "workspace \"Only Meta\" { theme: light }" } }
            }),
        )
        .await
        .expect("arch_inline empty response");
        assert!(empty.get("result").is_none());
        assert!(empty["error"]["message"]
            .as_str()
            .unwrap()
            .contains("No renderable diagram"));

        // 显式 allowErrors=true 时允许强制渲染
        let forced = handle_mcp_request(
            &ctx,
            &json!({
                "jsonrpc": "2.0",
                "id": 52,
                "method": "tools/call",
                "params": {
                    "name": "arch_inline",
                    "arguments": { "source": bad_dsl, "allowErrors": true }
                }
            }),
        )
        .await
        .expect("arch_inline allowErrors response");
        assert!(forced.get("error").is_none());
        assert_eq!(forced["result"]["structuredContent"]["mode"], "inline");

        let _ = std::fs::remove_dir_all(data_dir);
    }
}
