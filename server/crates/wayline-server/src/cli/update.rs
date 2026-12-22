//! Whether a newer release of the program is out, for `wayline version --check` and
//! `wayline doctor`.
//!
//! One `GET` to GitHub's "latest release" address for the repository in `Cargo.toml`, carrying
//! nothing but Wayline's user agent. The running server never checks by itself.

use axum::http::header::{ACCEPT, HeaderValue};
use semver::Version;
use serde::Deserialize;
use wayline_kit::{Shared, UpstreamSettings};

/// The repository releases come from, from `repository` in the workspace's `Cargo.toml`. A fork
/// that changes it there gets its own releases.
const REPOSITORY: &str = env!("CARGO_PKG_REPOSITORY");

/// This program's version.
const RUNNING: &str = env!("CARGO_PKG_VERSION");

/// Where to ask for the latest release: GitHub's API for the repository, unless
/// `WAYLINE_RELEASES_URL` names another address that answers the same way.
pub(crate) fn releases_url() -> Option<String> {
    if let Ok(url) = std::env::var("WAYLINE_RELEASES_URL")
        && !url.is_empty()
    {
        return Some(url);
    }
    let path = REPOSITORY
        .strip_prefix("https://github.com/")?
        .trim_end_matches('/');
    Some(format!(
        "https://api.github.com/repos/{path}/releases/latest"
    ))
}

/// The address releases are listed under, such as GitHub's `.../releases`: `releases_url()`
/// without its `/latest`.
pub(crate) fn releases_base() -> Option<String> {
    let latest = releases_url()?;
    Some(
        latest
            .strip_suffix("/latest")
            .unwrap_or(&latest)
            .trim_end_matches('/')
            .to_owned(),
    )
}

/// The page for one release.
fn release_page(version: &Version) -> String {
    format!(
        "{}/releases/tag/v{version}",
        REPOSITORY.trim_end_matches('/')
    )
}

/// What the check found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Update {
    /// This program is the latest release, or newer (a build from the repository).
    Current { latest: Version },
    /// A newer release is out.
    Newer { latest: Version, page: String },
    /// The check couldn't be made; the reason, in a few words.
    Unknown(String),
}

impl Update {
    /// One line for the person at the terminal.
    pub(crate) fn message(&self) -> String {
        match self {
            Self::Current { latest } => {
                format!("wayline {RUNNING} is up to date (the latest release is {latest})")
            }
            Self::Newer { latest, page } => format!(
                "wayline {latest} is out, and this is {RUNNING}; read its upgrade steps at {page}"
            ),
            Self::Unknown(reason) => format!("couldn't check for a newer release: {reason}"),
        }
    }
}

#[derive(Deserialize)]
struct LatestRelease {
    tag_name: String,
}

/// Asks `url` for the latest release and compares it with this program.
pub(crate) async fn check(url: Option<&str>) -> Update {
    let Some(url) = url else {
        return Update::Unknown(format!(
            "the repository, {REPOSITORY}, isn't on GitHub; set WAYLINE_RELEASES_URL"
        ));
    };
    let settings = UpstreamSettings {
        timeout_ms: 5_000,
        max_body_bytes: 1 << 20,
        ..UpstreamSettings::default()
    };
    let upstream = match Shared::new().upstream("releases", &settings) {
        Ok(upstream) => upstream,
        Err(error) => return Update::Unknown(error.to_string()),
    };
    let answer = upstream
        .get(url)
        .header(
            ACCEPT,
            HeaderValue::from_static("application/vnd.github+json"),
        )
        .send()
        .await
        .and_then(wayline_kit::UpstreamResponse::ok)
        .and_then(|response| response.json::<LatestRelease>());
    match answer {
        Ok(release) => compare(RUNNING, &release.tag_name),
        // GitHub answers 404 until the repository has a release that isn't a pre-release.
        Err(wayline_kit::UpstreamError::Status(404)) => {
            Update::Unknown("no release has been published yet".to_owned())
        }
        Err(error) => Update::Unknown(error.to_string()),
    }
}

/// Compares the running version with a release tag such as `v0.2.0`.
fn compare(running: &str, tag: &str) -> Update {
    let Ok(latest) = Version::parse(tag.strip_prefix('v').unwrap_or(tag)) else {
        return Update::Unknown(format!(
            "the latest release's tag, {tag:?}, isn't a version"
        ));
    };
    let Ok(running) = Version::parse(running) else {
        return Update::Unknown(format!(
            "this program's version, {running:?}, isn't a version"
        ));
    };
    if latest > running {
        let page = release_page(&latest);
        Update::Newer { latest, page }
    } else {
        Update::Current { latest }
    }
}

#[cfg(test)]
mod tests {
    use std::net::SocketAddr;

    use axum::{Json, Router, routing::get};

    use super::*;

    fn version(text: &str) -> Version {
        Version::parse(text).expect("a version")
    }

    #[test]
    fn compares_with_the_latest_tag() {
        assert_eq!(
            compare("0.1.0", "v0.2.0"),
            Update::Newer {
                latest: version("0.2.0"),
                page: format!("{REPOSITORY}/releases/tag/v0.2.0"),
            }
        );
        assert_eq!(
            compare("0.2.0", "v0.2.0"),
            Update::Current {
                latest: version("0.2.0")
            }
        );
        // A pre-release of the next version is still older than that release.
        assert!(matches!(
            compare("0.3.0-rc.1", "v0.3.0"),
            Update::Newer { .. }
        ));
        assert!(matches!(compare("0.4.0", "v0.3.0"), Update::Current { .. }));
        assert!(matches!(compare("0.1.0", "nightly"), Update::Unknown(_)));
    }

    #[test]
    fn asks_github_for_this_repository() {
        if std::env::var_os("WAYLINE_RELEASES_URL").is_none() {
            let url = releases_url().expect("the repository is on GitHub");
            assert!(url.starts_with("https://api.github.com/repos/"));
            assert!(url.ends_with("/releases/latest"));
        }
    }

    async fn serve(tag: &'static str) -> SocketAddr {
        let app = Router::new().route(
            "/releases/latest",
            get(move || async move { Json(serde_json::json!({ "tag_name": tag, "name": "x" })) }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("a free port");
        let address = listener.local_addr().expect("an address");
        tokio::spawn(async move { axum::serve(listener, app).await });
        address
    }

    #[tokio::test]
    async fn reads_the_latest_release() {
        let address = serve("v999.0.0").await;
        let url = format!("http://{address}/releases/latest");
        assert!(matches!(
            check(Some(&url)).await,
            Update::Newer { latest, .. } if latest == version("999.0.0")
        ));
    }

    #[tokio::test]
    async fn says_when_it_cannot_check() {
        let address = serve("v1.0.0").await;
        let url = format!("http://{address}/nothing-here");
        assert_eq!(
            check(Some(&url)).await,
            Update::Unknown("no release has been published yet".to_owned())
        );
        assert!(matches!(check(None).await, Update::Unknown(_)));
    }
}
