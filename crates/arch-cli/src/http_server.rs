use arch_app::mcp::{
    configured_ui_header_names, detect_ui_capability, handle_mcp_request, McpContext,
};
use arch_app::{AppDispatcher, AppEvent};
use arch_assets::get_web_asset;
use axum::{
    body::Bytes,
    extract::{Query, Request, State},
    http::{header, HeaderMap, Method, StatusCode, Uri},
    middleware::{self, Next},
    response::{
        sse::{Event, KeepAlive, Sse},
        IntoResponse, Response,
    },
    routing::{any, get, post},
    Json, Router,
};
use futures_util::stream::Stream;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;
use tokio_stream::wrappers::BroadcastStream;
use tokio_stream::StreamExt;

pub fn build_router(dispatcher: Arc<AppDispatcher>) -> Router {
    Router::new()
        .route("/mcp", post(mcp_http_handler))
        .route("/api/events", get(workspace_events))
        .route("/api/workspace/asset", get(workspace_asset))
        .route("/api/{*rest}", any(dispatch_api))
        .fallback(get(embedded_ui_asset))
        .with_state(dispatcher)
        .layer(middleware::from_fn(host_guard_middleware))
}

async fn mcp_http_handler(
    State(app): State<Arc<AppDispatcher>>,
    headers: HeaderMap,
    body_bytes: Bytes,
) -> Response {
    let msg: Value = match serde_json::from_slice(&body_bytes) {
        Ok(v) => v,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({
                    "jsonrpc": "2.0",
                    "id": Value::Null,
                    "error": {
                        "code": -32700,
                        "message": format!("Parse error: {e}")
                    }
                })),
            )
                .into_response();
        }
    };

    let ui_header = configured_ui_header_names().into_iter().find_map(|name| {
        headers
            .get(name.as_str())
            .and_then(|v| v.to_str().ok())
            .map(str::to_string)
    });
    let client_has_ui = detect_ui_capability(ui_header.as_deref(), &msg);
    let default_ws = app.active_workspace_dir();
    let ctx = McpContext {
        dispatcher: app,
        default_workspace: default_ws,
        client_has_ui,
    };

    match handle_mcp_request(&ctx, &msg).await {
        Some(reply) => (
            StatusCode::OK,
            [(header::CACHE_CONTROL, "no-store".to_string())],
            Json(reply),
        )
            .into_response(),
        None => StatusCode::ACCEPTED.into_response(),
    }
}

fn parse_byte_range(range_header: &str, total: usize) -> Option<(usize, usize)> {
    if total == 0 {
        return None;
    }
    let spec = range_header.trim().strip_prefix("bytes=")?;
    let first = spec.split(',').next()?.trim();
    let (start_s, end_s) = first.split_once('-')?;
    if start_s.is_empty() {
        let suffix: usize = end_s.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = total.saturating_sub(suffix);
        return Some((start, total - 1));
    }
    let start: usize = start_s.parse().ok()?;
    if start >= total {
        return None;
    }
    let end = if end_s.is_empty() {
        total - 1
    } else {
        end_s.parse::<usize>().ok()?.min(total - 1)
    };
    if end < start {
        return None;
    }
    Some((start, end))
}

async fn workspace_asset(
    State(app): State<Arc<AppDispatcher>>,
    Query(q): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    let mount = q.get("mount").map(String::as_str).unwrap_or("");
    let path = q.get("path").map(String::as_str).unwrap_or("");
    match app.resolve_workspace_asset(mount, path) {
        Ok((bytes, mime)) => {
            let total = bytes.len();
            if let Some(range_val) = headers.get(header::RANGE).and_then(|v| v.to_str().ok())
                && let Some((start, end)) = parse_byte_range(range_val, total)
            {
                let slice = bytes[start..=end].to_vec();
                return (
                    StatusCode::PARTIAL_CONTENT,
                    [
                        (header::CONTENT_TYPE, mime.to_string()),
                        (header::ACCEPT_RANGES, "bytes".to_string()),
                        (
                            header::CONTENT_RANGE,
                            format!("bytes {}-{}/{}", start, end, total),
                        ),
                        (header::CACHE_CONTROL, "public, max-age=60".to_string()),
                    ],
                    slice,
                )
                    .into_response();
            }
            (
                StatusCode::OK,
                [
                    (header::CONTENT_TYPE, mime.to_string()),
                    (header::ACCEPT_RANGES, "bytes".to_string()),
                    (header::CACHE_CONTROL, "public, max-age=60".to_string()),
                ],
                bytes,
            )
                .into_response()
        }
        Err((status, msg)) => {
            let code = StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
            (code, Json(json!({ "error": msg }))).into_response()
        }
    }
}

async fn host_guard_middleware(req: Request, next: Next) -> Response {
    if let Some(host_val) = req.headers().get(header::HOST).and_then(|v| v.to_str().ok()) {
        let bare = host_val
            .split(':')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        let extra = std::env::var("ARCH_ALLOWED_HOSTS").unwrap_or_default();
        let extra_match = extra.split(',').map(str::trim).filter(|s| !s.is_empty()).any(|pat| {
            let p = pat.to_ascii_lowercase();
            if let Some(suffix) = p.strip_prefix("*.") {
                bare == suffix || bare.ends_with(&format!(".{}", suffix))
            } else {
                bare == p
            }
        });
        let allowed = bare == "localhost"
            || bare == "127.0.0.1"
            || bare == "[::1]"
            || bare.ends_with(".localhost")
            || extra_match;
        if !allowed {
            return (
                StatusCode::FORBIDDEN,
                Json(json!({ "error": "Host not allowed" })),
            )
                .into_response();
        }
    }
    next.run(req).await
}

async fn workspace_events(
    State(app): State<Arc<AppDispatcher>>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let rx = app.subscribe_events();
    let stream = BroadcastStream::new(rx).filter_map(|res| match res {
        Ok(AppEvent::WorkspaceUpdated { workspace, hash }) => {
            let payload = json!({ "workspace": workspace, "hash": hash }).to_string();
            Some(Ok(Event::default().event("workspace_updated").data(payload)))
        }
        Err(_) => None,
    });
    Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(15))
            .text("ping"),
    )
}

async fn dispatch_api(
    State(app): State<Arc<AppDispatcher>>,
    method: Method,
    uri: Uri,
    body_bytes: Bytes,
) -> Response {
    let path_and_query = uri
        .path_and_query()
        .map(|pq| pq.as_str())
        .unwrap_or(uri.path());
    let body: Value = if body_bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&body_bytes).unwrap_or(Value::Null)
    };
    let resp = app.dispatch(method.as_str(), path_and_query, body).await;
    let status = StatusCode::from_u16(resp.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    (status, Json(resp.data)).into_response()
}

async fn embedded_ui_asset(uri: Uri) -> Response {
    match get_web_asset(uri.path()) {
        Some((bytes, mime)) => (
            [
                (header::CONTENT_TYPE, mime),
                (header::CACHE_CONTROL, "no-store".to_string()),
            ],
            bytes,
        )
            .into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};

    async fn send_post_mcp(
        addr: std::net::SocketAddr,
        body: &str,
        extra_headers: &str,
    ) -> (u16, String) {
        let mut stream = TcpStream::connect(addr).await.unwrap();
        let req = format!(
            "POST /mcp HTTP/1.1\r\nHost: arch.localhost\r\nContent-Type: application/json\r\nContent-Length: {}\r\n{}Connection: close\r\n\r\n{}",
            body.len(),
            extra_headers,
            body
        );
        stream.write_all(req.as_bytes()).await.unwrap();
        let mut raw = Vec::new();
        stream.read_to_end(&mut raw).await.unwrap();
        let text = String::from_utf8_lossy(&raw).to_string();
        let (head, body_part) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
        let status = head
            .lines()
            .next()
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|s| s.parse::<u16>().ok())
            .unwrap_or(0);
        (status, body_part.to_string())
    }

    #[tokio::test]
    async fn post_mcp_handles_rpc_and_notifications() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let data_dir = std::env::temp_dir().join(format!("arch-http-mcp-{nanos}"));
        let ws_dir = std::env::temp_dir().join(format!("arch-http-mcp-ws-{nanos}"));
        std::fs::create_dir_all(&data_dir).unwrap();
        arch_assets::scaffold_starter_workspace(&ws_dir, "HTTP MCP Test").unwrap();

        let dispatcher = AppDispatcher::new(data_dir.clone(), Some(ws_dir.clone()));
        let router = build_router(dispatcher);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });

        let (st, resp_body) = send_post_mcp(
            addr,
            r#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"arch_preview","arguments":{}}}"#,
            "X-MCP-Client-UI: 1\r\n",
        )
        .await;
        assert_eq!(st, 200);
        let parsed: Value = serde_json::from_str(&resp_body).unwrap();
        assert_eq!(parsed["result"]["structuredContent"]["hasUi"], true);
        assert_eq!(
            parsed["result"]["structuredContent"]["workspace"]["title"],
            "HTTP MCP Test"
        );

        let (notif_st, _) = send_post_mcp(
            addr,
            r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
            "",
        )
        .await;
        assert_eq!(notif_st, 202);

        server.abort();
        let _ = std::fs::remove_dir_all(data_dir);
        let _ = std::fs::remove_dir_all(ws_dir);
    }
}
