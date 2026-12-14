use serde::{Deserialize, Serialize};

/// An error answer in the RFC 9457 "problem details" shape.
///
/// Every error the API returns has this body, sent as `application/problem+json`.
/// `kind` is the stable, machine-readable part: clients branch on it, never on `title` or
/// `detail`, which are for people and may change.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Problem {
    /// A link to the page that explains this kind of error.
    #[serde(rename = "type")]
    pub kind: String,
    /// A short, fixed summary of this kind of error.
    pub title: String,
    /// The HTTP status code, repeated in the body.
    pub status: u16,
    /// What went wrong with this request, in words. Never holds personal data.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

impl Problem {
    /// A problem of the given kind, with no detail.
    pub fn new(kind: impl Into<String>, title: impl Into<String>, status: u16) -> Self {
        Self {
            kind: kind.into(),
            title: title.into(),
            status,
            detail: None,
        }
    }

    /// The same problem with a detail line added.
    #[must_use]
    pub fn with_detail(mut self, detail: impl Into<String>) -> Self {
        self.detail = Some(detail.into());
        self
    }
}

#[cfg(test)]
mod tests {
    use super::Problem;

    #[test]
    fn serialises_with_the_rfc_9457_field_names() {
        let problem = Problem::new("about:blank", "Not Found", 404);
        let json = serde_json::to_value(&problem).expect("a problem serialises");
        assert_eq!(
            json,
            serde_json::json!({ "type": "about:blank", "title": "Not Found", "status": 404 })
        );
    }

    #[test]
    fn keeps_the_detail_when_given() {
        let problem = Problem::new("about:blank", "Bad Request", 400).with_detail("missing q");
        let json = serde_json::to_value(&problem).expect("a problem serialises");
        assert_eq!(json["detail"], "missing q");
    }
}
