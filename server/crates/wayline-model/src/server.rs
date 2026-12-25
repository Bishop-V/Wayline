use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

/// What a server says about itself, so apps and registries can find it, show who runs it and
/// decide how far to trust it.
///
/// Served at `/.well-known/wayline-server` and as `server` in `GET /api/wayline/v1/meta`.
/// It changes rarely, so apps and registries cache it. Health and load stay in `/readyz` and
/// the response headers.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct ServerDocument {
    /// A stable name for the server: a domain name with at least one dot, such as
    /// `maps.example.org`. It is the first part of this server's own ids
    /// (`{server-id}:{local-id}`), so it never clashes with `osm` or `feed`.
    pub id: String,
    /// The server's name, shown to people as the source of answers.
    pub name: String,
    /// Who runs the server.
    pub operator: String,
    /// How to reach the operator: an email address or a web page.
    pub contact: String,
    /// Whether the server answers everything for its area or adds to another server's map.
    pub kind: ServerKind,
    /// The area the server has data for. Absent when it hasn't said.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub coverage: Option<Coverage>,
    /// The credit the server's timetables ask to be shown, as plain text. Absent when none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transit_credit: Option<String>,
    /// For an overlay inside a building, the floors it covers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub floors: Option<FloorRange>,
    /// The modules switched on, by name, as in `/meta`: `search`, `routing`. Apps pick a server
    /// per module, so search can go to one server and routing to another.
    pub modules: Vec<String>,
    /// The area of each module that covers less than the server, by module name. A module not
    /// listed covers the server's whole `coverage`. Absent when no module has its own area.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub module_coverage: BTreeMap<String, Coverage>,
    /// The API versions this server answers, such as `v1`.
    pub api: Vec<String>,
    /// When the data being served was built, as a date like `2026-12-16`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data_date: Option<String>,
    /// Whether anyone may use the server or a sign-in is needed.
    pub access: Access,
    /// The server's privacy promise.
    pub privacy: Privacy,
    /// The server's public key, once servers sign their documents.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    /// A signature over the document by `key`, once servers sign their documents.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signature: Option<String>,
}

impl Coverage {
    /// A `MultiPolygon` with one outer ring per polygon.
    pub fn from_rings(rings: &[Vec<[f64; 2]>]) -> Option<Self> {
        (!rings.is_empty()).then(|| Self {
            kind: CoverageType::MultiPolygon,
            coordinates: rings.iter().map(|ring| vec![ring.clone()]).collect(),
        })
    }
}

/// The two kinds of server.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum ServerKind {
    /// Answers everything for its area: map, search, places, routing, transit.
    Region,
    /// Adds to the map inside a small area, such as indoor floors or a campus shuttle, and
    /// leaves the base map, street routing and worldwide search to a region server.
    Overlay,
}

/// A GeoJSON `MultiPolygon` with longitude and latitude in degrees: the area a server or module
/// answers for, or an area's outline.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct Coverage {
    /// Always `MultiPolygon`.
    #[serde(rename = "type")]
    pub kind: CoverageType,
    /// Polygons, each a list of rings, each a closed list of `[longitude, latitude]` points.
    pub coordinates: Vec<Vec<Vec<[f64; 2]>>>,
}

/// The GeoJSON geometry type of [`Coverage`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub enum CoverageType {
    /// The only type used.
    MultiPolygon,
}

/// The floors an overlay covers, as OpenStreetMap `level` numbers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct FloorRange {
    /// The lowest floor, such as `-1` for a basement.
    pub lowest: i32,
    /// The highest floor.
    pub highest: i32,
}

/// Who may use a server.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum Access {
    /// Anyone, with no sign-in.
    Public,
    /// Only people who sign in to this server.
    SignIn {
        /// Where people sign in.
        sign_in_url: String,
    },
}

/// A server's privacy promise.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct Privacy {
    /// A link to the operator's privacy policy, if there is one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub policy_url: Option<String>,
    /// True when the operator says the server follows Wayline's privacy rules: no visitor
    /// addresses or searches in logs, no cookies or ids on public answers. It can't be checked
    /// from outside, so apps show it as the operator's word.
    pub follows_wayline_rules: bool,
}

/// Which server an answer came from, so apps can label and merge answers from many servers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct Source {
    /// The server's id, as in its [`ServerDocument`].
    pub server: String,
    /// The server's name, for people.
    pub name: String,
}

/// True when `id` can be a server id: a lower-case domain name with at least one dot.
///
/// Ids of a server's own features are `{server-id}:{local-id}`. The dot keeps server ids apart
/// from the reserved prefixes `osm` and `feed`.
pub fn is_server_id(id: &str) -> bool {
    if id.len() > 253 || !id.contains('.') {
        return false;
    }
    id.split('.').all(|label| {
        !label.is_empty()
            && label.len() <= 63
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
    })
}

#[cfg(test)]
mod tests {
    use super::{Access, ServerKind, is_server_id};

    #[test]
    fn server_ids_are_domains_with_a_dot() {
        assert!(is_server_id("maps.example.org"));
        assert!(is_server_id("campus-1.example.edu"));
        assert!(!is_server_id("osm"));
        assert!(!is_server_id("feed"));
        assert!(!is_server_id("Maps.example.org"));
        assert!(!is_server_id("maps..example.org"));
        assert!(!is_server_id("-maps.example.org"));
        assert!(!is_server_id("maps.example.org:8080"));
    }

    #[test]
    fn kinds_and_access_use_kebab_case() {
        assert_eq!(
            serde_json::to_value(ServerKind::Overlay).expect("serialises"),
            "overlay"
        );
        assert_eq!(
            serde_json::to_value(Access::SignIn {
                sign_in_url: "https://example.org/sign-in".into()
            })
            .expect("serialises"),
            serde_json::json!({"kind": "sign-in", "sign_in_url": "https://example.org/sign-in"})
        );
        assert_eq!(
            serde_json::to_value(Access::Public).expect("serialises"),
            serde_json::json!({"kind": "public"})
        );
    }
}
