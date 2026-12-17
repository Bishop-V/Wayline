//! Compatibility routes: old paths the web app still calls, served by the server so the Node
//! services behind them can stop with no change in the browser.
//!
//! Each one is removed once the web app calls the v1 API instead
//! (docs/backend/port-plan.md, "How the web app keeps working during the move"). They answer
//! in their old shapes, not as problems, and are not in the OpenAPI description.

use axum::{Router, response::Response};
use std::sync::Arc;

use wayline_accounts::Accounts;
use wayline_search::Search;

use crate::middleware::KeepBody;

/// Marks an old path's answer as meant as it is, so the problem middleware leaves its body.
async fn keep_body(mut response: Response) -> Response {
    response.extensions_mut().insert(KeepBody);
    response
}

/// `/api/account/*`, as the Node accounts service answered it.
pub(crate) fn accounts(accounts: &Accounts) -> Router {
    accounts
        .legacy_routes()
        .layer(axum::middleware::map_response(keep_body))
}

/// `/api/geocode`, as the Node geocoder middleware answered it: Photon's JSON as it came, or a
/// bare 400, 429 or 503.
pub(crate) fn search(search: &Arc<Search>) -> Router {
    search
        .legacy_routes()
        .layer(axum::middleware::map_response(keep_body))
}
