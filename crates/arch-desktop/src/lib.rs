use arch_app::{AppDispatcher, AppEvent, DispatchResponse};
use arch_assets::get_web_asset;
use base64::Engine as _;
use serde::Deserialize;
use serde_json::{json, Value};
use std::borrow::Cow;
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder},
    window::WindowBuilder,
};
use tokio::sync::oneshot;
use wry::{http::Response as HttpResponse, NewWindowResponse, WebContext, WebViewBuilder};

const BRIDGE_INIT_SCRIPT: &str = r#"
(function () {
  if (window.__APP_BRIDGE__) return;
  const pending = new Map();
  const listeners = new Map();
  let seq = 0;
  window.__APP_BRIDGE__ = {
    invoke(action, payload) {
      return new Promise((resolve, reject) => {
        const id = 'ipc_' + (++seq);
        pending.set(id, { resolve, reject });
        window.ipc.postMessage(JSON.stringify({ id, action, payload: payload ?? {} }));
      });
    },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
      return () => listeners.get(event)?.delete(fn);
    },
    _resolve(id, resp) {
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      p.resolve(resp);
    },
    _emit(event, payload) {
      const set = listeners.get(event);
      if (!set) return;
      for (const fn of set) {
        try { fn(payload); } catch (_) {}
      }
    }
  };
})();
"#;

const DESKTOP_HARDENING_SCRIPT: &str = r#"
(function () {
  window.addEventListener('contextmenu', (e) => {
    const t = e.target;
    const editable = t && (t.isContentEditable || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA');
    if (!editable) e.preventDefault();
  }, { capture: true });
  window.addEventListener('dragover', (e) => e.preventDefault(), { capture: true });
  window.addEventListener('drop', (e) => e.preventDefault(), { capture: true });
})();
"#;

#[derive(Debug, Clone, Default)]
pub struct DesktopOptions {
    pub title: String,
    pub dev_url: Option<String>,
    pub auto_close_ms: Option<u64>,
}

enum UserEvent {
    ResolveIpc { id: String, response: DispatchResponse },
    EmitEvent { event: String, payload: Value },
    PickDirectory { reply: oneshot::Sender<Option<PathBuf>> },
    SaveDialog { filename: String, bytes: Vec<u8>, reply: oneshot::Sender<Result<bool, String>> },
    AutoClose,
}

#[derive(Debug, Deserialize)]
struct IpcMessage {
    id: String,
    action: String,
    #[serde(default)]
    payload: Value,
}

pub fn run_desktop(
    dispatcher: Arc<AppDispatcher>,
    rt_handle: tokio::runtime::Handle,
    opts: DesktopOptions,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let mut event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    #[cfg(not(target_os = "macos"))]
    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();

    #[cfg(target_os = "macos")]
    {
        use tao::platform::macos::{ActivationPolicy, EventLoopExtMacOS};
        event_loop.set_activation_policy(ActivationPolicy::Regular);
        init_macos_menu();
    }

    let proxy = event_loop.create_proxy();

    {
        let pick_proxy = proxy.clone();
        dispatcher.set_folder_picker(Arc::new(move || {
            let p = pick_proxy.clone();
            Box::pin(async move {
                let (tx, rx) = oneshot::channel();
                if p.send_event(UserEvent::PickDirectory { reply: tx }).is_err() {
                    return None;
                }
                rx.await.ok().flatten()
            })
        }));
    }

    {
        let mut ev_rx = dispatcher.subscribe_events();
        let ev_proxy = proxy.clone();
        rt_handle.spawn(async move {
            while let Ok(app_ev) = ev_rx.recv().await {
                match app_ev {
                    AppEvent::WorkspaceUpdated { workspace, hash } => {
                        let _ = ev_proxy.send_event(UserEvent::EmitEvent {
                            event: "workspace_updated".into(),
                            payload: json!({ "workspace": workspace, "hash": hash }),
                        });
                    }
                }
            }
        });
    }

    if let Some(ms) = opts.auto_close_ms {
        let close_proxy = proxy.clone();
        rt_handle.spawn(async move {
            tokio::time::sleep(Duration::from_millis(ms)).await;
            let _ = close_proxy.send_event(UserEvent::AutoClose);
        });
    }

    let title = if opts.title.trim().is_empty() {
        "arch — Stateful Architecture Studio".to_string()
    } else {
        opts.title.clone()
    };

    let window = WindowBuilder::new()
        .with_title(title)
        .with_inner_size(LogicalSize::new(1420.0, 900.0))
        .with_min_inner_size(LogicalSize::new(960.0, 640.0))
        .build(&event_loop)
        .map_err(|e| format!("Failed creating window: {}", e))?;

    let start_url = opts
        .dev_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            if cfg!(target_os = "windows") {
                "https://app.localhost/".to_string()
            } else {
                "app://localhost/".to_string()
            }
        });

    let mut web_context = WebContext::new(None);
    let ipc_dispatcher = dispatcher.clone();
    let asset_dispatcher = dispatcher.clone();
    let ipc_rt = rt_handle.clone();
    let ipc_proxy = proxy.clone();

    let builder = WebViewBuilder::new_with_web_context(&mut web_context)
        .with_incognito(true)
        .with_initialization_script(BRIDGE_INIT_SCRIPT)
        .with_initialization_script(DESKTOP_HARDENING_SCRIPT)
        .with_custom_protocol("app".into(), move |_id, request| {
            let uri = request.uri();
            let path = uri.path();
            if path == "/api/workspace/asset" {
                let query = uri.query().unwrap_or("");
                let mount = desktop_query_param(query, "mount").unwrap_or_default();
                let rel = desktop_query_param(query, "path").unwrap_or_default();
                return match asset_dispatcher.resolve_workspace_asset(&mount, &rel) {
                    Ok((bytes, mime)) => HttpResponse::builder()
                        .status(200)
                        .header("Content-Type", mime)
                        .header("Accept-Ranges", "bytes")
                        .header("Access-Control-Allow-Origin", "*")
                        .body(Cow::Owned(bytes))
                        .unwrap(),
                    Err((status, msg)) => HttpResponse::builder()
                        .status(status)
                        .header("Content-Type", "text/plain; charset=utf-8")
                        .body(Cow::Owned(msg.into_bytes()))
                        .unwrap(),
                };
            }
            if let Some((bytes, mime)) = get_web_asset(path) {
                HttpResponse::builder()
                    .status(200)
                    .header("Content-Type", mime)
                    .header("Access-Control-Allow-Origin", "*")
                    .body(Cow::Owned(bytes))
                    .unwrap()
            } else {
                HttpResponse::builder()
                    .status(404)
                    .body(Cow::Borrowed(b"Not Found" as &[u8]))
                    .unwrap()
            }
        })
        .with_new_window_req_handler(|url, _| {
            let _ = open_external_url(&url);
            NewWindowResponse::Deny
        })
        .with_ipc_handler(move |req| {
            let Ok(msg) = serde_json::from_str::<IpcMessage>(req.body()) else {
                return;
            };
            let d = ipc_dispatcher.clone();
            let p = ipc_proxy.clone();
            ipc_rt.spawn(async move {
                let response = match msg.action.as_str() {
                    "request" => {
                        let method = msg
                            .payload
                            .get("method")
                            .and_then(|v| v.as_str())
                            .unwrap_or("GET");
                        let path = msg
                            .payload
                            .get("path")
                            .and_then(|v| v.as_str())
                            .unwrap_or("/");
                        let body = msg.payload.get("body").cloned().unwrap_or(Value::Null);
                        d.dispatch(method, path, body).await
                    }
                    "clipboard_write" => {
                        let text = msg
                            .payload
                            .get("text")
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        match arboard::Clipboard::new().and_then(|mut cb| cb.set_text(text)) {
                            Ok(_) => DispatchResponse::ok(json!({ "copied": true })),
                            Err(e) => DispatchResponse::err(500, e.to_string()),
                        }
                    }
                    "save_text" => {
                        let filename = msg
                            .payload
                            .get("filename")
                            .and_then(|v| v.as_str())
                            .unwrap_or("export.md")
                            .to_string();
                        let text = msg
                            .payload
                            .get("text")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .as_bytes()
                            .to_vec();
                        let (tx, rx) = oneshot::channel();
                        if p.send_event(UserEvent::SaveDialog {
                            filename,
                            bytes: text,
                            reply: tx,
                        })
                        .is_ok()
                        {
                            match rx.await {
                                Ok(Ok(saved)) => DispatchResponse::ok(json!({ "saved": saved })),
                                Ok(Err(e)) => DispatchResponse::err(500, e),
                                Err(_) => DispatchResponse::err(500, "Dialog channel closed"),
                            }
                        } else {
                            DispatchResponse::err(500, "Event loop closed")
                        }
                    }
                    "save_bytes" => {
                        let filename = msg
                            .payload
                            .get("filename")
                            .and_then(|v| v.as_str())
                            .unwrap_or("export.zip")
                            .to_string();
                        let b64 = msg
                            .payload
                            .get("base64")
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        match base64::engine::general_purpose::STANDARD.decode(b64) {
                            Ok(bytes) => {
                                let (tx, rx) = oneshot::channel();
                                if p.send_event(UserEvent::SaveDialog {
                                    filename,
                                    bytes,
                                    reply: tx,
                                })
                                .is_ok()
                                {
                                    match rx.await {
                                        Ok(Ok(saved)) => DispatchResponse::ok(json!({ "saved": saved })),
                                        Ok(Err(e)) => DispatchResponse::err(500, e),
                                        Err(_) => DispatchResponse::err(500, "Dialog channel closed"),
                                    }
                                } else {
                                    DispatchResponse::err(500, "Event loop closed")
                                }
                            }
                            Err(e) => DispatchResponse::err(400, format!("Invalid base64 payload: {e}")),
                        }
                    }
                    "open_external" => {
                        let url = msg
                            .payload
                            .get("url")
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        match open_external_url(url) {
                            Ok(_) => DispatchResponse::ok(json!({ "opened": true })),
                            Err(e) => DispatchResponse::err(400, e),
                        }
                    }
                    other => DispatchResponse::err(400, format!("Unknown IPC action: {}", other)),
                };
                let _ = p.send_event(UserEvent::ResolveIpc {
                    id: msg.id,
                    response,
                });
            });
        })
        .with_url(start_url);

    let webview = builder
        .build(&window)
        .map_err(|e| format!("Failed creating webview: {}", e))?;

    let mut webview_slot = Some(webview);
    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            }
            | Event::UserEvent(UserEvent::AutoClose) => {
                webview_slot.take();
                *control_flow = ControlFlow::Exit;
            }
            Event::UserEvent(UserEvent::ResolveIpc { id, response }) => {
                if let Some(wv) = webview_slot.as_ref() {
                    let payload = serde_json::to_string(&response).unwrap_or_else(|_| "{}".into());
                    let id_json = serde_json::to_string(&id).unwrap_or_else(|_| "\"\"".into());
                    let _ = wv.evaluate_script(&format!(
                        "window.__APP_BRIDGE__ && window.__APP_BRIDGE__._resolve({}, {});",
                        id_json, payload
                    ));
                }
            }
            Event::UserEvent(UserEvent::EmitEvent { event, payload }) => {
                if let Some(wv) = webview_slot.as_ref() {
                    let ev_json = serde_json::to_string(&event).unwrap_or_else(|_| "\"\"".into());
                    let p_json = serde_json::to_string(&payload).unwrap_or_else(|_| "null".into());
                    let _ = wv.evaluate_script(&format!(
                        "window.__APP_BRIDGE__ && window.__APP_BRIDGE__._emit({}, {});",
                        ev_json, p_json
                    ));
                }
            }
            Event::UserEvent(UserEvent::PickDirectory { reply }) => {
                let picked = rfd::FileDialog::new()
                    .set_title("Open Arch Workspace")
                    .pick_folder();
                let _ = reply.send(picked);
            }
            Event::UserEvent(UserEvent::SaveDialog {
                filename,
                bytes,
                reply,
            }) => {
                let res = match rfd::FileDialog::new().set_file_name(&filename).save_file() {
                    Some(path) => fs::write(path, bytes)
                        .map(|_| true)
                        .map_err(|e| e.to_string()),
                    None => Ok(false),
                };
                let _ = reply.send(res);
            }
            _ => {}
        }
    });
}

fn desktop_query_param(query: &str, key: &str) -> Option<String> {
    for pair in query.split('&') {
        let (k, v) = pair.split_once('=')?;
        if k == key {
            return Some(percent_decode_lossy(v));
        }
    }
    None
}

fn percent_decode_lossy(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
        } else if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2]))
        {
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn open_external_url(url: &str) -> Result<(), String> {
    let trimmed = url.trim();
    let lower = trimmed.to_ascii_lowercase();
    if (!lower.starts_with("https://") && !lower.starts_with("http://"))
        || trimmed.chars().any(char::is_whitespace)
    {
        return Err("Only valid http:// or https:// URLs can be opened externally".into());
    }
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("open");
        c.arg(trimmed);
        c
    };
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = std::process::Command::new("rundll32");
        c.args(["url.dll,FileProtocolHandler", trimmed]);
        c
    };
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    let mut cmd = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(trimmed);
        c
    };
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("Failed to launch system browser: {e}"))
}

#[cfg(target_os = "macos")]
fn init_macos_menu() {
    use muda::{Menu, PredefinedMenuItem, Submenu};
    let menu = Menu::new();
    let app_menu = Submenu::new("arch", true);
    let _ = app_menu.append(&PredefinedMenuItem::quit(None));
    let edit_menu = Submenu::new("Edit", true);
    let _ = edit_menu.append_items(&[
        &PredefinedMenuItem::undo(None),
        &PredefinedMenuItem::redo(None),
        &PredefinedMenuItem::separator(),
        &PredefinedMenuItem::cut(None),
        &PredefinedMenuItem::copy(None),
        &PredefinedMenuItem::paste(None),
        &PredefinedMenuItem::select_all(None),
    ]);
    let _ = menu.append_items(&[&app_menu, &edit_menu]);
    menu.init_for_nsapp();
}
