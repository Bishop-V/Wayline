//! The Wayline server's wiring: which routes it serves and how it starts.
//!
//! Layer 3: wiring only, no feature logic. Feature areas arrive as modules in their own crates.
//! See `README.md` beside this file.

use axum::{Router, routing::get};

/// Where the server listens when no address is given.
pub const DEFAULT_LISTEN: &str = "127.0.0.1:8100";

/// The server's routes.
pub fn router() -> Router {
    Router::new().route("/healthz", get(healthz))
}

/// Liveness: answers as soon as the process can serve requests.
async fn healthz() -> &'static str {
    "ok"
}

#[cfg(test)]
mod tests {
    use axum::{body::Body, http::Request, http::StatusCode};
    use tower::ServiceExt;

    #[tokio::test]
    async fn healthz_answers_ok() {
        let response = super::router()
            .oneshot(
                Request::get("/healthz")
                    .body(Body::empty())
                    .expect("a valid request"),
            )
            .await
            .expect("the router answers");
        assert_eq!(response.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn unknown_paths_are_not_found() {
        let response = super::router()
            .oneshot(
                Request::get("/nothing-here")
                    .body(Body::empty())
                    .expect("a valid request"),
            )
            .await
            .expect("the router answers");
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
    }
}
