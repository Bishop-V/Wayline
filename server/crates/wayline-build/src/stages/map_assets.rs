//! The `map-assets` stage: the label fonts and the icon sheets the web map draws with, downloaded
//! from Protomaps' basemap assets, as `scripts/prepare-fonts.mjs` and `scripts/prepare-data.mjs`
//! fetched them.
//!
//! Every glyph range of every font stack the map style names is kept, since names in any city can
//! use any script; a range upstream leaves out gets an empty file, which the map reads as "no
//! glyphs here". The stage has no inputs, so it runs once per data folder and again only when
//! its version changes.

use std::path::PathBuf;

use anyhow::Context as _;

use crate::{
    fetch::download_files,
    stage::{Context, Stage, replace_folder},
};

/// The fonts folder, inside the work folder; served beside the web app at `/maps/fonts/`.
pub const FONTS_FOLDER: &str = "site/maps/fonts";
/// The icon sheets, served at `/maps/sprites/`.
pub const SPRITES_FOLDER: &str = "site/maps/sprites";

/// Every font stack the map style names; `fontStacks` in `scripts/prepare-fonts.mjs`, which a
/// test keeps the same.
pub const FONT_STACKS: [&str; 2] = ["Noto Sans Regular", "Noto Sans Devanagari Regular v1"];

/// How many downloads run at once.
const CONCURRENCY: usize = 8;

/// A path part as JavaScript's `encodeURIComponent` writes it.
fn encode(part: &str) -> String {
    let mut out = String::new();
    for byte in part.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// Downloads the map's fonts and icon sheets.
#[derive(Debug, Clone, Copy)]
pub struct MapAssets {
    /// Where the fonts (`fonts/`) and icon sheets (`sprites/v4/`) are.
    pub asset_base: &'static str,
    /// The icons' license.
    pub icons_license: &'static str,
}

impl MapAssets {
    /// Protomaps' basemap assets, which the map style is made for.
    pub const PROTOMAPS: Self = Self {
        asset_base: "https://protomaps.github.io/basemaps-assets",
        icons_license: "https://raw.githubusercontent.com/tangrams/icons/master/LICENSE.md",
    };
}

impl Stage for MapAssets {
    fn name(&self) -> &'static str {
        "map-assets"
    }

    fn version(&self) -> u32 {
        1
    }

    fn inputs(&self, _context: &Context) -> Vec<PathBuf> {
        Vec::new()
    }

    fn outputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![
            context.work_file(FONTS_FOLDER),
            context.work_file(SPRITES_FOLDER),
        ]
    }

    fn release_files(&self, context: &Context) -> Vec<PathBuf> {
        self.outputs(context)
    }

    fn run(&self, context: &Context) -> anyhow::Result<()> {
        replace_folder(&context.work_file(FONTS_FOLDER), |folder| {
            let mut ranges = Vec::new();
            for stack in FONT_STACKS {
                let directory = folder.join(stack);
                std::fs::create_dir_all(&directory)?;
                for index in 0..256 {
                    let range = format!("{}-{}", index * 256, index * 256 + 255);
                    ranges.push((
                        format!("{}/fonts/{}/{range}.pbf", self.asset_base, encode(stack)),
                        directory.join(format!("{range}.pbf")),
                    ));
                }
            }
            let (downloaded, empty) =
                download_files(ranges, CONCURRENCY).context("downloading the map's fonts")?;
            tracing::info!(downloaded, empty, "downloaded glyph ranges");
            required(vec![(
                format!("{}/fonts/OFL.txt", self.asset_base),
                folder.join("OFL.txt"),
            )])
        })?;
        replace_folder(&context.work_file(SPRITES_FOLDER), |folder| {
            std::fs::create_dir_all(folder)?;
            let mut files = Vec::new();
            for style in ["light", "dark"] {
                for scale in ["", "@2x"] {
                    for extension in ["json", "png"] {
                        let name = format!("{style}{scale}.{extension}");
                        files.push((
                            format!("{}/sprites/v4/{name}", self.asset_base),
                            folder.join(&name),
                        ));
                    }
                }
            }
            files.push((self.icons_license.to_owned(), folder.join("LICENSE.md")));
            required(files)
        })
    }
}

/// Downloads files that must exist: a missing one fails the stage.
fn required(files: Vec<(String, PathBuf)>) -> anyhow::Result<()> {
    let urls: Vec<String> = files.iter().map(|(url, _)| url.clone()).collect();
    let (_, empty) = download_files(files, CONCURRENCY).context("downloading the map's icons")?;
    if empty > 0 {
        anyhow::bail!("the server has no file at one of {}", urls.join(", "));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::encode;

    #[test]
    fn encodes_like_javascript() {
        assert_eq!(encode("Noto Sans Regular"), "Noto%20Sans%20Regular");
        assert_eq!(encode("a/b(c)"), "a%2Fb(c)");
    }
}
