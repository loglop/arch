use arch_app::{AppDispatcher, AppEvent};
use arch_assets::get_web_asset;
use axum::{
    body::Bytes,
    extract::{Request, State},
    http::{header, Method, StatusCode, Uri},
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
use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;
use tokio_stream::wrappers::BroadcastStream;
use tokio_stream::StreamExt;

pub fn build_router(dispatcher: Arc<AppDispatcher>) -> Router {
    Router::new()
        .route("/api/events", get(workspace_events))
        .route("/api/{*rest}", any(dispatch_api))
        .fallback(get(embedded_ui_asset))
        .with_state(dispatcher)
        .layer(middleware::from_fn(host_guard_middleware))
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
