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
    routing::{any, get},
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
        .route("/api/events", get(workspace_events))
        .route("/api/workspace/asset", get(workspace_asset))
        .route("/api/{*rest}", any(dispatch_api))
        .fallback(get(embedded_ui_asset))
        .with_state(dispatcher)
        .layer(middleware::from_fn(host_guard_middleware))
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
