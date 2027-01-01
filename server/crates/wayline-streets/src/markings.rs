//! What the street markings add to the basemap: the sidewalks noted only on a street, what walks
//! and squares are made of, how a crossing is painted, and kerbs lowered for people on foot.
//!
//! The data build writes them in grid cells (`site/maps/street-markings/`). A cell that is missing,
//! or was written before one of these was, leaves streets as the basemap has them.

use std::path::Path;

use anyhow::Context as _;
use serde_json::Value;

use crate::{
    Bump, Crossing, Garage, Kerb, Line, Point, SURFACE, Styled, Track, Walk, Ways, tile::Frame,
};

/// One marking, its places in fractions of the world.
#[derive(Debug)]
enum Marking {
    Sidewalk(Walk),
    Crossing(Crossing),
    Kerb(Kerb),
    Square(Styled<Line>),
    Path(Styled<Line>),
    BikePath(Styled<Line>),
    Garage(Garage),
    Bump(Bump),
    Track(Track),
    Bank(Line),
    Bay(Line),
}

/// The markings of one place, such as a grid cell.
#[derive(Debug, Default)]
pub struct Markings(Vec<Marking>);

/// A place on the map, in fractions of the world.
fn world(place: &Value) -> Option<Point> {
    let (lon, lat) = (place.get(0)?.as_f64()?, place.get(1)?.as_f64()?);
    Some([
        lon / 360.0 + 0.5,
        0.5 - lat.to_radians().tan().asinh() / std::f64::consts::TAU,
    ])
}

fn marking(feature: &Value) -> Option<Marking> {
    let said = |key: &str| feature["properties"][key].as_str();
    let coordinates = &feature["geometry"]["coordinates"];
    let line = || -> Option<Line> { coordinates.as_array()?.iter().map(world).collect() };
    let surface = said("surface").map(str::to_owned);
    Some(match said("marking")? {
        "sidewalk" => Marking::Sidewalk(Walk {
            line: line()?,
            surface,
        }),
        "path" if said("path") == Some("sidewalk") => Marking::Sidewalk(Walk {
            line: line()?,
            surface,
        }),
        "path" => Marking::Path(Styled {
            of: line()?,
            style: surface,
        }),
        "bike_path" => {
            let flag = |key: &str, word| (feature["properties"][key] == true).then_some(word);
            let made = said("surface").map(|made| format!("{SURFACE}{made}"));
            let words = [
                flag("segregated", "split"),
                said("colour"),
                flag("shared", "shared"),
                flag("lines", "lines"),
                made.as_deref(),
            ];
            let paint: Vec<&str> = words.into_iter().flatten().collect();
            Marking::BikePath(Styled {
                of: line()?,
                style: (!paint.is_empty()).then(|| paint.join(" ")),
            })
        }
        "crossing" => Marking::Crossing(Crossing {
            line: line()?,
            style: said("style").map(str::to_owned),
        }),
        "crossing_unmarked" => Marking::Crossing(Crossing {
            line: line()?,
            style: Some("none".to_owned()),
        }),
        "kerb" if matches!(said("kerb"), Some("lowered" | "flush")) => Marking::Kerb(Kerb {
            at: world(coordinates)?,
            tactile: feature["properties"]["tactile"] == true,
        }),
        "bump" => Marking::Bump(Bump {
            at: world(coordinates)?,
            style: said("style")?.to_owned(),
        }),
        "track" => Marking::Track(Track {
            line: line()?,
            stands: said("stands")?.to_owned(),
            service: feature["properties"]["service"] == true,
            gauge: feature["properties"]["gauge"].as_f64()? / 1000.0,
        }),
        "embankment" => Marking::Bank(line()?),
        "garage" => Marking::Garage(Garage {
            at: world(coordinates)?,
            towards: feature["properties"]["lane"]
                .as_array()?
                .iter()
                .map(world)
                .collect::<Option<_>>()?,
        }),
        "bay" => Marking::Bay(
            coordinates[0]
                .as_array()?
                .iter()
                .map(world)
                .collect::<Option<_>>()?,
        ),
        "plaza" => Marking::Square(Styled {
            of: coordinates[0]
                .as_array()?
                .iter()
                .map(world)
                .collect::<Option<_>>()?,
            style: surface,
        }),
        _ => return None,
    })
}

impl Markings {
    /// The markings in a `GeoJSON` file.
    pub fn read(path: &Path) -> anyhow::Result<Self> {
        std::fs::read(path)
            .map_err(anyhow::Error::from)
            .and_then(|text| Self::parse(&text))
            .with_context(|| format!("reading {}", path.display()))
    }

    /// The markings in the text of a `GeoJSON` file. What it doesn't understand is left out.
    pub fn parse(text: &[u8]) -> anyhow::Result<Self> {
        let all: Value = serde_json::from_slice(text)?;
        let features = all["features"].as_array().map_or(&[][..], Vec::as_slice);
        Ok(Self(features.iter().filter_map(marking).collect()))
    }

    /// Adds the markings around `frame` to what the basemap has there.
    pub fn add(&self, ways: &mut Ways, frame: Frame) {
        let near = |line: &Line| {
            let line: Line = line.iter().map(|at| frame.metres(*at)).collect();
            frame.reaches(&line).then_some(line)
        };
        for marking in &self.0 {
            match marking {
                Marking::Sidewalk(walk) => {
                    ways.sidewalks.extend(near(&walk.line).map(|line| Walk {
                        line,
                        surface: walk.surface.clone(),
                    }))
                }
                Marking::Crossing(crossing) => {
                    ways.crossings
                        .extend(near(&crossing.line).map(|line| Crossing {
                            line,
                            style: crossing.style.clone(),
                        }));
                }
                Marking::Square(square) => {
                    ways.squares.extend(near(&square.of).map(|outline| Styled {
                        of: vec![outline],
                        style: square.style.clone(),
                    }));
                }
                Marking::Path(path) => {
                    ways.surfaced_paths.extend(near(&path.of).map(|of| Styled {
                        of,
                        style: path.style.clone(),
                    }));
                }
                Marking::BikePath(path) => {
                    ways.painted_paths.extend(near(&path.of).map(|of| Styled {
                        of,
                        style: path.style.clone(),
                    }));
                }
                Marking::Track(track) => {
                    ways.tracks.extend(near(&track.line).map(|line| Track {
                        line,
                        ..track.clone()
                    }));
                }
                Marking::Bank(bank) => ways.banks.extend(near(bank)),
                Marking::Bay(bay) => ways.bays.extend(near(bay)),
                Marking::Garage(garage) => {
                    ways.garages.extend(near(&vec![garage.at]).map(|at| Garage {
                        at: at[0],
                        towards: garage.towards.iter().map(|p| frame.metres(*p)).collect(),
                    }));
                }
                Marking::Bump(bump) => ways.bumps.extend(near(&vec![bump.at]).map(|at| Bump {
                    at: at[0],
                    style: bump.style.clone(),
                })),
                Marking::Kerb(kerb) => ways.kerbs.extend(near(&vec![kerb.at]).map(|at| Kerb {
                    at: at[0],
                    tactile: kerb.tactile,
                })),
            }
        }
    }
}
