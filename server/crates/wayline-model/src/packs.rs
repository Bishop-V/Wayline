use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::{Coverage, Provider};

/// The answer to `GET /api/wayline/v1/packs`: the areas people can keep on their device, so the
/// map and search work there without a connection.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct Packs {
    /// The layout of the packs' files. An app that doesn't know this number leaves the packs
    /// alone.
    pub format: u32,
    /// The packs, by name.
    pub packs: Vec<PackSummary>,
}

/// One pack in the list.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct PackSummary {
    /// The pack's id, which stays the same when its data changes.
    pub id: String,
    /// The area's name, for people.
    pub name: String,
    /// Changes whenever any of the pack's files change.
    pub version: String,
    /// West, south, east and north edges in degrees.
    pub bounds: [f64; 4],
    /// What the pack holds.
    pub offers: Vec<PackPartKind>,
    /// Everything there is to download, in bytes.
    pub size_bytes: u64,
    /// The date of the OpenStreetMap data its places come from, as `YYYY-MM-DD`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data_date: Option<String>,
}

/// The answer to `GET /api/wayline/v1/packs/{id}/manifest`: everything needed to download a
/// pack and check it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct PackManifest {
    /// The layout of the pack's files, as in [`Packs`].
    pub format: u32,
    /// The pack.
    #[serde(flatten)]
    pub pack: PackSummary,
    /// The area it covers.
    pub coverage: Coverage,
    /// Its files.
    pub parts: Vec<PackPart>,
    /// Whose data it is, to credit wherever the pack is shown.
    pub attribution: Vec<Provider>,
}

/// One file of a pack. Its name comes from its contents, so a part that is the same in the next
/// version keeps its name and isn't downloaded again.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct PackPart {
    /// What it holds. Leave out a part of a kind you don't know.
    pub kind: PackPartKind,
    /// The file's name, under `/packs/files/`.
    pub file: String,
    /// The SHA-256 of the file as it is downloaded, in lower-case hex.
    pub sha256: String,
    /// The size of the download, in bytes.
    pub size_bytes: u64,
    /// The size once unpacked, for a file that ends in `.gz`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unpacked_bytes: Option<u64>,
    /// The date of the data in it, as `YYYY-MM-DD`, when it is known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data_date: Option<String>,
}

/// What a part of a pack holds. More kinds may be added.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum PackPartKind {
    /// The map's tiles, a PMTiles archive.
    Map,
    /// The fonts and icons the map's labels are drawn with, a compressed tar archive. Every pack
    /// of a server names the same file.
    MapAssets,
    /// Places, areas and addresses to search and open, a SQLite database.
    Places,
}

/// The answer to `GET /api/wayline/v1/coverage`: a GeoJSON `FeatureCollection` of the areas this
/// server has packs for and what each one offers.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct CoverageAreas {
    /// Always `FeatureCollection`.
    #[serde(rename = "type")]
    pub kind: FeatureCollectionType,
    /// One feature for each area.
    pub features: Vec<CoverageArea>,
}

/// The GeoJSON type of [`CoverageAreas`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub enum FeatureCollectionType {
    /// The only type used.
    FeatureCollection,
}

/// One area in [`CoverageAreas`], a GeoJSON `Feature`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct CoverageArea {
    /// Always `Feature`.
    #[serde(rename = "type")]
    pub kind: FeatureType,
    /// The area's outline.
    pub geometry: Coverage,
    /// What there is for the area.
    pub properties: PackSummary,
}

/// The GeoJSON type of [`CoverageArea`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub enum FeatureType {
    /// The only type used.
    Feature,
}
