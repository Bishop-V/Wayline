//! Street tiles for the web app, at `maps/streets/`, worked out from the map files it already has.
//!
//! `maps/streets/tiles.json` says whether this server has them and gives their version, which the
//! app puts in each tile's address, so browsers keep tiles until the map or the way streets are
//! worked out changes. A server with no basemap of its own has no such file, and the app draws
//! streets by itself.

use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex, PoisonError},
};

use axum::{
    Json,
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use tokio::sync::Semaphore;
use wayline_streets::{StreetTiles, tile::ZOOM};

/// Where the tiles are, inside the web app.
const FOLDER: &str = "/maps/streets/";
/// The type of a vector tile.
const TILE: &str = "application/vnd.mapbox-vector-tile";

/// The files street tiles are worked out from.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Files {
    basemap: PathBuf,
    markings: Option<PathBuf>,
}

#[derive(Debug)]
struct Open {
    files: Files,
    /// Nothing when the files can't be used, so they aren't tried again for every visitor.
    tiles: Option<Arc<StreetTiles>>,
}

/// The street tiles of whichever data release is current.
#[derive(Debug)]
pub(crate) struct Streets {
    /// The folders the web app's files come from, the first to have one first.
    folders: Vec<PathBuf>,
    open: Mutex<Option<Open>>,
    /// Working tiles out takes processor time, so some of it is always left for everything else.
    turns: Semaphore,
}

/// The folder with links followed, so a new data release shows as other files.
fn real(folder: &Path, inside: &str) -> Option<PathBuf> {
    std::fs::canonicalize(folder.join("maps").join(inside)).ok()
}

impl Streets {
    pub(crate) fn new(folders: Vec<PathBuf>) -> Self {
        let cores = std::thread::available_parallelism().map_or(1, usize::from);
        Self {
            folders,
            open: Mutex::default(),
            turns: Semaphore::new((cores / 2).max(1)),
        }
    }

    fn files(&self) -> Option<Files> {
        let basemap = self
            .folders
            .iter()
            .filter_map(|folder| real(folder, "basemap"))
            .find_map(|folder| wayline_basemap::archive_in(&folder))?;
        let markings = self
            .folders
            .iter()
            .filter_map(|folder| real(folder, "street-markings"))
            .find(|folder| folder.join("cells.json").is_file());
        Some(Files { basemap, markings })
    }

    /// The street tiles, opened again when `look` and the files are no longer the ones they were
    /// opened from. Reads from disk, so call it off the async threads.
    fn tiles(&self, look: bool) -> Option<Arc<StreetTiles>> {
        let mut open = self.open.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(open) = open.as_ref()
            && !look
        {
            return open.tiles.clone();
        }
        let files = self.files()?;
        if let Some(open) = open.as_ref()
            && open.files == files
        {
            return open.tiles.clone();
        }
        let tiles = StreetTiles::open(&files.basemap, files.markings.as_deref())
            .inspect_err(|error| tracing::warn!(%error, "can't draw streets from the basemap"))
            .ok()
            .map(Arc::new);
        *open = Some(Open {
            files,
            tiles: tiles.clone(),
        });
        tiles
    }

    /// The answer to a request for `path`, when it is one of these.
    pub(crate) async fn answer(
        self: &Arc<Self>,
        path: &str,
        query: Option<&str>,
        headers: &HeaderMap,
    ) -> Option<Response> {
        let file = path.strip_prefix(FOLDER)?;
        if file == "tiles.json" {
            let streets = Arc::clone(self);
            let tiles = tokio::task::spawn_blocking(move || streets.tiles(true));
            return Some(match tiles.await.ok().flatten() {
                Some(tiles) => about(&tiles),
                None => StatusCode::NOT_FOUND.into_response(),
            });
        }
        let Some((x, y)) = place(file) else {
            return Some(StatusCode::NOT_FOUND.into_response());
        };
        Some(self.tile(x, y, query, headers).await)
    }

    async fn tile(
        self: &Arc<Self>,
        x: u32,
        y: u32,
        query: Option<&str>,
        headers: &HeaderMap,
    ) -> Response {
        let streets = Arc::clone(self);
        let tiles = tokio::task::spawn_blocking(move || streets.tiles(false));
        let Some(tiles) = tiles.await.ok().flatten() else {
            return StatusCode::NOT_FOUND.into_response();
        };
        let packed = if let Some(packed) = tiles.kept(x, y) {
            packed
        } else {
            // Someone who has moved on gives up their place in the line.
            let Ok(_turn) = self.turns.acquire().await else {
                return StatusCode::SERVICE_UNAVAILABLE.into_response();
            };
            let working = Arc::clone(&tiles);
            match tokio::task::spawn_blocking(move || working.tile(x, y)).await {
                Ok(Ok(packed)) => packed,
                Ok(Err(error)) => {
                    tracing::warn!(%error, x, y, "couldn't work out a street tile");
                    return StatusCode::INTERNAL_SERVER_ERROR.into_response();
                }
                Err(error) => {
                    tracing::error!(%error, x, y, "working out a street tile failed");
                    return StatusCode::INTERNAL_SERVER_ERROR.into_response();
                }
            }
        };
        let current = query.is_some_and(|query| {
            query
                .split('&')
                .any(|pair| pair.strip_prefix("v=") == Some(tiles.version()))
        });
        let mut response = send(&packed, headers);
        let cache = if current {
            super::site::IMMUTABLE
        } else {
            super::site::REVALIDATE
        };
        response
            .headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
        response
    }
}

/// A tile's column and row, from `16/x/y.pbf`.
fn place(file: &str) -> Option<(u32, u32)> {
    let mut parts = file.strip_suffix(".pbf")?.split('/');
    let mut number = || parts.next()?.parse::<u32>().ok();
    let (zoom, x, y) = (number()?, number()?, number()?);
    let across = 1_u32 << ZOOM;
    (zoom == u32::from(ZOOM) && parts.next().is_none() && x < across && y < across)
        .then_some((x, y))
}

/// What the map needs to know to ask for the tiles.
fn about(tiles: &StreetTiles) -> Response {
    let version = tiles.version();
    let about = serde_json::json!({
        "tilejson": "3.0.0",
        "tiles": [format!("{{z}}/{{x}}/{{y}}.pbf?v={version}")],
        "version": version,
        "minzoom": ZOOM,
        "maxzoom": ZOOM,
        "bounds": tiles.bounds(),
    });
    (
        [(header::CACHE_CONTROL, super::site::REVALIDATE)],
        Json(about),
    )
        .into_response()
}

/// A packed tile, unpacked for the rare client that can't.
fn send(packed: &[u8], headers: &HeaderMap) -> Response {
    let unpacks = headers
        .get(header::ACCEPT_ENCODING)
        .and_then(|accepted| accepted.to_str().ok())
        .is_some_and(|accepted| accepted.contains("gzip"));
    let kind = (header::CONTENT_TYPE, TILE);
    let vary = (header::VARY, "accept-encoding");
    if unpacks {
        let packing = (header::CONTENT_ENCODING, "gzip");
        return ([kind, vary, packing], packed.to_vec()).into_response();
    }
    let mut plain = Vec::new();
    match std::io::copy(&mut flate2::read::GzDecoder::new(packed), &mut plain) {
        Ok(_) => ([kind, vary], plain).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::place;

    #[test]
    fn only_the_tiles_there_are_have_a_place() {
        assert_eq!(place("16/10388/22437.pbf"), Some((10388, 22437)));
        for file in [
            "15/1/1.pbf",
            "16/65536/1.pbf",
            "16/1/1.mvt",
            "16/1.pbf",
            "16/1/1/1.pbf",
            "16/-1/1.pbf",
            "",
        ] {
            assert_eq!(place(file), None, "{file}");
        }
    }
}
