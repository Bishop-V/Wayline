use axum::{
    http::{HeaderValue, StatusCode, header::CONTENT_TYPE},
    response::{IntoResponse, Response},
};
use wayline_model::{Problem, ProblemKind};

/// The media type of every error body.
pub const PROBLEM_CONTENT_TYPE: &str = "application/problem+json";

/// A [`Problem`] as an HTTP response. Handlers return `Result<T, ApiProblem>`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApiProblem(pub Problem);

impl From<ProblemKind> for ApiProblem {
    fn from(kind: ProblemKind) -> Self {
        Self(Problem::of(kind))
    }
}

impl From<Problem> for ApiProblem {
    fn from(problem: Problem) -> Self {
        Self(problem)
    }
}

impl IntoResponse for ApiProblem {
    fn into_response(self) -> Response {
        let status =
            StatusCode::from_u16(self.0.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        let body = serde_json::to_vec(&self.0).unwrap_or_default();
        let mut response = (status, body).into_response();
        response
            .headers_mut()
            .insert(CONTENT_TYPE, HeaderValue::from_static(PROBLEM_CONTENT_TYPE));
        response
    }
}

#[cfg(test)]
mod tests {
    use axum::{http::header::CONTENT_TYPE, response::IntoResponse};
    use wayline_model::ProblemKind;

    use super::{ApiProblem, PROBLEM_CONTENT_TYPE};

    #[test]
    fn answers_with_the_problem_status_and_media_type() {
        let response = ApiProblem::from(ProblemKind::OutsideCoverage).into_response();
        assert_eq!(response.status().as_u16(), 422);
        assert_eq!(
            response
                .headers()
                .get(CONTENT_TYPE)
                .map(|value| value.as_bytes()),
            Some(PROBLEM_CONTENT_TYPE.as_bytes())
        );
    }
}
