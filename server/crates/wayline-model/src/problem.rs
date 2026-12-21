use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

/// Where problem types live under the API. A problem's `type` is this plus its slug.
pub const PROBLEM_TYPE_BASE: &str = "/api/wayline/v1/problems/";

/// The catalogue of errors the API can return. Clients branch on these, never on the text.
///
/// Adding an error means adding a variant here and a row to the table in
/// docs/backend/api.md, "Errors".
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ProblemKind {
    /// A parameter is missing or out of range.
    InvalidRequest,
    /// No such place, stop, trip, pack or account item, or no such path.
    NotFound,
    /// The path exists but not with this HTTP method.
    MethodNotAllowed,
    /// The request body is larger than this server accepts.
    TooLarge,
    /// The request needs data this server doesn't have for that area.
    OutsideCoverage,
    /// The engine found no route between the points.
    NoRoute,
    /// This host has switched the module off.
    ModuleDisabled,
    /// Too many requests from this visitor.
    RateLimited,
    /// The request took longer than this server allows.
    TimedOut,
    /// An engine or upstream service didn't answer in time.
    UpstreamUnavailable,
    /// The request needs a signed-in account.
    Unauthorized,
    /// The account may not do this.
    Forbidden,
    /// The request conflicts with existing state, such as a taken username.
    Conflict,
    /// A bug. The answer carries the request id and nothing else.
    Internal,
}

impl ProblemKind {
    /// Every kind, in catalogue order.
    pub const ALL: [Self; 14] = [
        Self::InvalidRequest,
        Self::NotFound,
        Self::MethodNotAllowed,
        Self::TooLarge,
        Self::OutsideCoverage,
        Self::NoRoute,
        Self::ModuleDisabled,
        Self::RateLimited,
        Self::TimedOut,
        Self::UpstreamUnavailable,
        Self::Unauthorized,
        Self::Forbidden,
        Self::Conflict,
        Self::Internal,
    ];

    /// The stable identifier, the last part of the problem's `type`.
    pub const fn slug(self) -> &'static str {
        match self {
            Self::InvalidRequest => "invalid-request",
            Self::NotFound => "not-found",
            Self::MethodNotAllowed => "method-not-allowed",
            Self::TooLarge => "too-large",
            Self::OutsideCoverage => "outside-coverage",
            Self::NoRoute => "no-route",
            Self::ModuleDisabled => "module-disabled",
            Self::RateLimited => "rate-limited",
            Self::TimedOut => "timed-out",
            Self::UpstreamUnavailable => "upstream-unavailable",
            Self::Unauthorized => "unauthorized",
            Self::Forbidden => "forbidden",
            Self::Conflict => "conflict",
            Self::Internal => "internal",
        }
    }

    /// The HTTP status this kind is sent with.
    pub const fn status(self) -> u16 {
        match self {
            Self::InvalidRequest => 400,
            Self::Unauthorized => 401,
            Self::Forbidden => 403,
            Self::NotFound | Self::ModuleDisabled => 404,
            Self::MethodNotAllowed => 405,
            Self::Conflict => 409,
            Self::TooLarge => 413,
            Self::OutsideCoverage | Self::NoRoute => 422,
            Self::RateLimited => 429,
            Self::Internal => 500,
            Self::TimedOut | Self::UpstreamUnavailable => 503,
        }
    }

    /// A short, fixed summary for people.
    pub const fn title(self) -> &'static str {
        match self {
            Self::InvalidRequest => "The request isn't valid",
            Self::NotFound => "Not found",
            Self::MethodNotAllowed => "This method isn't allowed here",
            Self::TooLarge => "The request is too large",
            Self::OutsideCoverage => "This server has no data for that area",
            Self::NoRoute => "No route was found",
            Self::ModuleDisabled => "This feature is switched off on this server",
            Self::RateLimited => "Too many requests",
            Self::TimedOut => "The request took too long",
            Self::UpstreamUnavailable => "A service this answer needs didn't respond",
            Self::Unauthorized => "Sign-in needed",
            Self::Forbidden => "Not allowed",
            Self::Conflict => "That conflicts with what is already there",
            Self::Internal => "Something went wrong on the server",
        }
    }

    /// The kind for an HTTP error status that has no more specific kind.
    pub const fn for_status(status: u16) -> Self {
        match status {
            401 => Self::Unauthorized,
            403 => Self::Forbidden,
            404 | 410 => Self::NotFound,
            405 => Self::MethodNotAllowed,
            408 | 503 | 504 => Self::TimedOut,
            409 => Self::Conflict,
            413 => Self::TooLarge,
            429 => Self::RateLimited,
            400..=499 => Self::InvalidRequest,
            _ => Self::Internal,
        }
    }
}

/// An error answer in the RFC 9457 "problem details" shape.
///
/// Every error the API returns has this body, sent as `application/problem+json`.
/// `kind` (`type` in JSON) is the stable, machine-readable part: clients branch on it, never on
/// `title` or `detail`, which are for people and may change.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct Problem {
    /// The problem type: `/api/wayline/v1/problems/<slug>`.
    #[serde(rename = "type")]
    pub kind: String,
    /// A short, fixed summary of this kind of error.
    pub title: String,
    /// The HTTP status code, repeated in the body.
    pub status: u16,
    /// What went wrong with this request, in words. Never holds personal data.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// The request id, so a report of a bug can be matched to the server's logs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
}

impl Problem {
    /// A problem of a kind from the catalogue, with no detail.
    pub fn of(kind: ProblemKind) -> Self {
        Self {
            kind: format!("{PROBLEM_TYPE_BASE}{}", kind.slug()),
            title: kind.title().to_owned(),
            status: kind.status(),
            detail: None,
            request_id: None,
        }
    }

    /// The same problem with a detail line added.
    #[must_use]
    pub fn with_detail(mut self, detail: impl Into<String>) -> Self {
        self.detail = Some(detail.into());
        self
    }

    /// The same problem with the request id added.
    #[must_use]
    pub fn with_request_id(mut self, request_id: impl Into<String>) -> Self {
        self.request_id = Some(request_id.into());
        self
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use super::{Problem, ProblemKind};

    #[test]
    fn serialises_with_the_rfc_9457_field_names() {
        let problem = Problem::of(ProblemKind::NotFound);
        let json = serde_json::to_value(&problem).expect("a problem serialises");
        assert_eq!(
            json,
            serde_json::json!({
                "type": "/api/wayline/v1/problems/not-found",
                "title": "Not found",
                "status": 404
            })
        );
    }

    #[test]
    fn keeps_the_detail_and_request_id_when_given() {
        let problem = Problem::of(ProblemKind::InvalidRequest)
            .with_detail("missing q")
            .with_request_id("abc");
        let json = serde_json::to_value(&problem).expect("a problem serialises");
        assert_eq!(json["detail"], "missing q");
        assert_eq!(json["request_id"], "abc");
    }

    #[test]
    fn slugs_are_unique_and_kebab_case() {
        let mut seen = HashSet::new();
        for kind in ProblemKind::ALL {
            let slug = kind.slug();
            assert!(seen.insert(slug), "{slug} is used twice");
            assert!(
                slug.chars().all(|c| c.is_ascii_lowercase() || c == '-'),
                "{slug} isn't kebab-case"
            );
            assert!((400..600).contains(&kind.status()));
        }
    }

    #[test]
    fn maps_statuses_to_kinds() {
        assert_eq!(ProblemKind::for_status(404), ProblemKind::NotFound);
        assert_eq!(ProblemKind::for_status(413), ProblemKind::TooLarge);
        assert_eq!(ProblemKind::for_status(422), ProblemKind::InvalidRequest);
        assert_eq!(ProblemKind::for_status(502), ProblemKind::Internal);
    }
}
