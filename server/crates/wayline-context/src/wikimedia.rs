//! `POST /oauth/wikimedia/token`: the last step of signing in to Wikimedia, which trades the
//! code Wikimedia gave the app for an access token.
//!
//! The browser can't call Wikimedia's token endpoint itself, because it doesn't allow other
//! web origins. The server passes the form on with its own `User-Agent` and nothing of the
//! visitor's, and answers with only the token fields: no cookies, never cached. It does this
//! only for the site's own Wikimedia app, so it can't be used to sign in to someone else's.

use std::sync::Arc;

use axum::{
    Form, Json,
    extract::State,
    http::{
        HeaderValue,
        header::{ACCEPT, CACHE_CONTROL},
    },
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use wayline_kit::{ApiProblem, Upstream, UpstreamError};
use wayline_model::{Problem, ProblemKind, WikimediaToken};

use crate::Context;

pub(crate) struct Tokens {
    upstream: Upstream,
    url: String,
    client_id: String,
}

impl Tokens {
    pub(crate) fn new(upstream: Upstream, url: String, client_id: String) -> Self {
        Self {
            upstream,
            url,
            client_id,
        }
    }

    /// Whether the site's own client id is set, so the route can answer.
    pub(crate) fn is_set_up(&self) -> bool {
        !self.client_id.is_empty()
    }
}

/// The form a public OAuth 2.0 client sends, with PKCE: either a sign-in code or a refresh
/// token. There is no client secret, so nothing here is the server's to keep.
#[derive(Deserialize)]
pub(crate) struct TokenForm {
    grant_type: String,
    client_id: String,
    code: Option<String>,
    redirect_uri: Option<String>,
    code_verifier: Option<String>,
    refresh_token: Option<String>,
}

/// Shows only the grant type: the rest are secrets or tie the request to a person.
impl std::fmt::Debug for TokenForm {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TokenForm")
            .field("grant_type", &self.grant_type)
            .finish_non_exhaustive()
    }
}

impl TokenForm {
    /// The fields passed on to Wikimedia, refusing a form that can't be a valid request or is
    /// for another app than the site's own.
    fn fields(&self, client_id: &str) -> Result<Vec<(&'static str, &str)>, ApiProblem> {
        let invalid =
            |detail: &str| ApiProblem(Problem::of(ProblemKind::InvalidRequest).with_detail(detail));
        if self.client_id != client_id {
            return Err(invalid(
                "This server finishes Wikimedia sign-ins only for this site's own app.",
            ));
        }
        let mut fields = vec![
            ("grant_type", self.grant_type.as_str()),
            ("client_id", self.client_id.as_str()),
        ];
        match self.grant_type.as_str() {
            "authorization_code" => {
                let (Some(code), Some(redirect_uri), Some(verifier)) =
                    (&self.code, &self.redirect_uri, &self.code_verifier)
                else {
                    return Err(invalid(
                        "`authorization_code` needs `code`, `redirect_uri` and `code_verifier`",
                    ));
                };
                fields.push(("code", code));
                fields.push(("redirect_uri", redirect_uri));
                fields.push(("code_verifier", verifier));
            }
            "refresh_token" => {
                let Some(token) = &self.refresh_token else {
                    return Err(invalid("`refresh_token` needs `refresh_token`"));
                };
                fields.push(("refresh_token", token));
            }
            _ => {
                return Err(invalid(
                    "`grant_type` must be `authorization_code` or `refresh_token`",
                ));
            }
        }
        Ok(fields)
    }
}

#[derive(Deserialize)]
struct TokenAnswer {
    access_token: String,
    token_type: Option<String>,
    expires_in: Option<u64>,
    refresh_token: Option<String>,
}

/// Finish signing in to Wikimedia
///
/// Trades a Wikimedia sign-in code (or a refresh token) for an access token, for uploading
/// photos to Wikimedia Commons in the person's name. The body is the standard OAuth 2.0 token
/// form with PKCE, as `application/x-www-form-urlencoded`. Only the site's own Wikimedia app
/// can sign in this way, and a server that hasn't set its client id answers 404. The answer is
/// never cached and sets no cookies.
#[utoipa::path(
    post,
    path = "/api/wayline/v1/oauth/wikimedia/token",
    tag = "context",
    request_body(
        content_type = "application/x-www-form-urlencoded",
        description = "`grant_type` (`authorization_code` or `refresh_token`), `client_id`, and either `code`, `redirect_uri` and `code_verifier`, or `refresh_token`",
    ),
    responses(
        (status = 200, description = "The access token", body = WikimediaToken),
        (status = 400, description = "An incomplete form, another app's client id, or Wikimedia refused the code", body = wayline_model::Problem, content_type = "application/problem+json"),
        (status = 404, description = "This server hasn't set its Wikimedia app, so it doesn't finish sign-ins", body = wayline_model::Problem, content_type = "application/problem+json"),
        (status = 503, description = "Wikimedia couldn't be reached", body = wayline_model::Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn token(
    State(context): State<Arc<Context>>,
    Form(form): Form<TokenForm>,
) -> Result<Response, ApiProblem> {
    let tokens = &context.tokens;
    let fields = form.fields(&tokens.client_id)?;
    let response = tokens
        .upstream
        .post(&tokens.url)
        .form(&fields)
        .header(ACCEPT, HeaderValue::from_static("application/json"))
        .send()
        .await?;
    if response.status().is_client_error() {
        return Err(ApiProblem(
            Problem::of(ProblemKind::InvalidRequest)
                .with_detail("Wikimedia refused the sign-in. Start signing in again."),
        ));
    }
    let answer = response.ok()?.json::<TokenAnswer>()?;
    if answer.access_token.is_empty() {
        return Err(UpstreamError::Decode.into());
    }
    let token = WikimediaToken {
        access_token: answer.access_token,
        token_type: answer.token_type.unwrap_or_else(|| "Bearer".to_owned()),
        expires_in: answer.expires_in,
        refresh_token: answer.refresh_token,
    };
    Ok(([(CACHE_CONTROL, "no-store")], Json(token)).into_response())
}
