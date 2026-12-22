//! Times the server's search, places in view and place pages on made-up data of a realistic
//! size. Run it with `cargo xtask bench`; `--places N` changes how many places it makes.
//!
//! It writes a made-up country (towns with made-up names, shops, cafés, parks and addresses,
//! spread over 40 by 20 degrees) as the `places`, `admin-areas` and `addresses` stages would,
//! builds the place store and search index with the real stages, then asks each question many
//! times and prints the median and slowest 5% of the answers. Nothing is read from the network.

#![allow(
    clippy::print_stdout,
    clippy::print_stderr,
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a benchmark that prints its results and makes up numbers"
)]

use std::{
    fs::{self, File},
    io::{BufWriter, Write as _},
    path::Path,
    time::{Duration, Instant},
};

use anyhow::Context as _;
use serde_json::json;
use wayline_build::{
    stage::{Context, Stage as _},
    stages::{ADDRESSES_FILE, AREAS_FILE, PLACE_STORE_FILE, PLACES_FILE, SEARCH_INDEX_FOLDER},
};
use wayline_search::{Query, Record, SearchIndex};

/// The made-up country: west, south, east and north.
const COUNTRY: [f64; 4] = [-40.0, -30.0, 0.0, -10.0];
const TOWNS: usize = 400;
const KINDS: [&str; 12] = [
    "cafe",
    "restaurant",
    "bakery",
    "supermarket",
    "pharmacy",
    "school",
    "park",
    "bus_stop",
    "fuel",
    "library",
    "hairdresser",
    "bank",
];
const FIRST: [&str; 16] = [
    "Brim", "Cal", "Dun", "Elm", "Fen", "Gar", "Hollow", "Ivy", "Kes", "Lark", "Mor", "Nor", "Oak",
    "Pell", "Quill", "Rush",
];
const LAST: [&str; 12] = [
    "wick", "ford", "stead", "mere", "ton", "by", "haven", "dale", "brook", "field", "moor", "gate",
];
const WORDS: [&str; 12] = [
    "Corner", "Golden", "Little", "Blue", "Old", "Green", "Bright", "Copper", "Silver", "Maple",
    "Harbour", "Sunny",
];
const STREETS: [&str; 8] = [
    "High Street",
    "Mill Lane",
    "Station Road",
    "Church Street",
    "Park Avenue",
    "King Street",
    "Bridge Road",
    "Market Square",
];

/// A small, fixed sequence of numbers, so every run makes the same data.
struct Numbers(u64);

impl Numbers {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
    fn unit(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }
    /// Roughly normal, from the sum of four.
    fn spread(&mut self) -> f64 {
        (self.unit() + self.unit() + self.unit() + self.unit() - 2.0) / 2.0
    }
}

struct Town {
    name: String,
    point: [f64; 2],
    /// How many degrees its places spread.
    size: f64,
}

fn main() -> anyhow::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let places = args
        .iter()
        .position(|arg| arg == "--places")
        .and_then(|at| args.get(at + 1))
        .map_or(Ok(500_000), |count| count.parse::<usize>())
        .context("--places takes a number")?;
    let folder = std::env::temp_dir().join(format!("wayline-bench-{places}"));
    let context = Context {
        extract: folder.join("none.osm.pbf"),
        work: folder.join("work"),
    };
    let store = context.work_file(PLACE_STORE_FILE);
    let index = context.work_file(SEARCH_INDEX_FOLDER);
    let mut numbers = Numbers(0x9E37_79B9_7F4A_7C15);
    let towns = towns(&mut numbers);
    if store.is_file() && index.is_dir() {
        eprintln!("Using the data already built in {}", folder.display());
    } else {
        fs::create_dir_all(&context.work)?;
        let started = Instant::now();
        write_data(&context.work, &towns, places, &mut numbers)?;
        eprintln!("Made up {places} places in {:.1?}", started.elapsed());
        let started = Instant::now();
        wayline_build::stages::PlaceStore.run(&context)?;
        eprintln!("Built the place store in {:.1?}", started.elapsed());
        let started = Instant::now();
        wayline_build::stages::SearchIndex.run(&context)?;
        eprintln!("Built the search index in {:.1?}", started.elapsed());
    }
    run(&store, &index, &towns, places)
}

fn towns(numbers: &mut Numbers) -> Vec<Town> {
    let [west, south, east, north] = COUNTRY;
    (0..TOWNS)
        .map(|n| {
            // A few large towns and many small ones.
            let size = if n < 10 {
                0.25
            } else if n < 60 {
                0.08
            } else {
                0.03
            };
            Town {
                name: format!(
                    "{}{}{}",
                    FIRST[n % FIRST.len()],
                    LAST[(n / FIRST.len()) % LAST.len()],
                    if n >= FIRST.len() * LAST.len() {
                        format!(" {}", n / (FIRST.len() * LAST.len()) + 1)
                    } else {
                        String::new()
                    }
                ),
                point: [
                    west + numbers.unit() * (east - west),
                    south + numbers.unit() * (north - south),
                ],
                size,
            }
        })
        .collect()
}

/// Which town a place belongs to: the large towns hold most places.
fn pick_town(numbers: &mut Numbers) -> usize {
    match numbers.below(10) {
        0..=4 => numbers.below(10),
        5..=7 => 10 + numbers.below(50),
        _ => 60 + numbers.below(TOWNS - 60),
    }
}

fn write_data(
    work: &Path,
    towns: &[Town],
    places: usize,
    numbers: &mut Numbers,
) -> anyhow::Result<()> {
    let [west, south, east, north] = COUNTRY;
    let square = |id: String, name: &str, level: u8, [w, s, e, n]: [f64; 4]| {
        json!({
            "id": id, "name": name, "level": level,
            "point": [(w + e) / 2.0, (s + n) / 2.0],
            "bounds": [w, s, e, n],
            "polygons": [[[[w, s], [e, s], [e, n], [w, n], [w, s]]]],
        })
    };
    let mut areas = BufWriter::new(File::create(work.join(AREAS_FILE))?);
    writeln!(
        areas,
        "{}",
        square("osm:relation:1".into(), "Examplia", 2, COUNTRY)
    )?;
    // Eight provinces in a grid.
    for (n, name) in [
        "North", "South", "East", "West", "Upper", "Lower", "Inner", "Outer",
    ]
    .iter()
    .enumerate()
    {
        let width = (east - west) / 4.0;
        let height = (north - south) / 2.0;
        let w = west + (n % 4) as f64 * width;
        let s = south + (n / 4) as f64 * height;
        writeln!(
            areas,
            "{}",
            square(
                format!("osm:relation:{}", 10 + n),
                &format!("{name} Province"),
                4,
                [w, s, w + width, s + height],
            )
        )?;
    }
    for (n, town) in towns.iter().enumerate() {
        let [lon, lat] = town.point;
        let r = town.size * 2.0;
        writeln!(
            areas,
            "{}",
            square(
                format!("osm:relation:{}", 100 + n),
                &town.name,
                8,
                [lon - r, lat - r, lon + r, lat + r],
            )
        )?;
    }
    areas.flush()?;

    let mut file = BufWriter::new(File::create(work.join(PLACES_FILE))?);
    for (n, town) in towns.iter().enumerate() {
        writeln!(
            file,
            "{}",
            json!({
                "id": format!("osm:node:{}", 1_000_000 + n),
                "name": town.name, "kind": if n < 10 { "city" } else { "town" },
                "point": town.point, "tags": {},
            })
        )?;
    }
    for n in 0..places {
        let town = &towns[pick_town(numbers)];
        let kind = KINDS[numbers.below(KINDS.len())];
        let name = match kind {
            "bus_stop" => format!("{} {}", STREETS[numbers.below(STREETS.len())], n % 97),
            "park" => format!("{} Park", WORDS[numbers.below(WORDS.len())]),
            "school" => format!("{} School", town.name),
            _ => format!(
                "{} {} {}",
                WORDS[numbers.below(WORDS.len())],
                FIRST[numbers.below(FIRST.len())],
                title(kind)
            ),
        };
        let point = [
            (town.point[0] + numbers.spread() * town.size).clamp(west, east),
            (town.point[1] + numbers.spread() * town.size).clamp(south, north),
        ];
        let mut tags = serde_json::Map::new();
        if matches!(kind, "cafe" | "restaurant" | "bakery") {
            tags.insert("opening_hours".into(), "Mo-Sa 08:00-18:00".into());
            tags.insert("cuisine".into(), "coffee_shop;breakfast".into());
        }
        writeln!(
            file,
            "{}",
            json!({
                "id": format!("osm:node:{}", 10_000_000 + n),
                "name": name, "kind": kind, "point": point, "tags": tags,
                "street": STREETS[n % STREETS.len()], "houseNumber": (n % 300 + 1).to_string(),
            })
        )?;
    }
    file.flush()?;

    let mut file = BufWriter::new(File::create(work.join(ADDRESSES_FILE))?);
    for n in 0..places / 2 {
        let town = &towns[pick_town(numbers)];
        writeln!(
            file,
            "{}",
            json!({
                "id": format!("osm:way:{}", 50_000_000 + n),
                "houseNumber": (n % 400 + 1).to_string(),
                "street": STREETS[numbers.below(STREETS.len())],
                "city": town.name,
                "point": [
                    town.point[0] + numbers.spread() * town.size,
                    town.point[1] + numbers.spread() * town.size,
                ],
            })
        )?;
    }
    file.flush()?;
    Ok(())
}

fn title(kind: &str) -> String {
    let mut words = kind.replace('_', " ");
    if let Some(first) = words.get_mut(0..1) {
        first.make_ascii_uppercase();
    }
    words
}

/// The median and slowest 5% of `times`.
fn summary(times: &mut [Duration]) -> (Duration, Duration) {
    times.sort_unstable();
    let at = |share: f64| times[((times.len() - 1) as f64 * share).round() as usize];
    (at(0.5), at(0.95))
}

fn report(label: &str, mut times: Vec<Duration>, found: usize) {
    let (median, slow) = summary(&mut times);
    println!(
        "| {label} | {:.2} ms | {:.2} ms | {found} |",
        median.as_secs_f64() * 1000.0,
        slow.as_secs_f64() * 1000.0
    );
}

fn run(store: &Path, index: &Path, towns: &[Town], count: usize) -> anyhow::Result<()> {
    const ROUNDS: usize = 200;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    let places = runtime.block_on(wayline_places::PlaceStore::open(store))?;
    let search = SearchIndex::open(index)?;
    let big = &towns[0];
    let small = &towns[TOWNS - 1];
    println!(
        "{} entries in the search index; {ROUNDS} rounds each.\n",
        search.len()
    );
    println!("| Question | Median | Slowest 5% | Results |");
    println!("| --- | --- | --- | --- |");

    let time_search = |label: &str, text: String, near: Option<[f64; 2]>, prefix: bool| {
        let query = Query {
            text,
            near,
            limit: 10,
            prefix,
            kinds: Vec::new(),
        };
        let mut found = 0;
        let times = (0..ROUNDS)
            .map(|_| {
                let started = Instant::now();
                found = search.search(&query).map_or(0, |hits| hits.len());
                started.elapsed()
            })
            .collect();
        report(label, times, found);
    };
    time_search(
        "Search while typing, no position",
        "golden bri".into(),
        None,
        true,
    );
    time_search(
        "Search while typing, near a town",
        "golden bri".into(),
        Some(big.point),
        true,
    );
    time_search(
        "Search for a town by name",
        small.name.to_lowercase(),
        None,
        false,
    );
    time_search(
        "Misspelt search",
        "goldne brimm bakrey".into(),
        Some(big.point),
        false,
    );
    time_search("Address search", "12 high street".into(), None, false);

    let mut found = 0;
    let times = (0..ROUNDS)
        .map(|_| {
            let started = Instant::now();
            found = search
                .nearest(big.point, 500.0, &[Record::Place], 10)
                .map_or(0, |hits| hits.len());
            started.elapsed()
        })
        .collect();
    report("Nearest places within 500 m", times, found);

    // The middle of the country, where the towns are far apart.
    let between = [-20.0, -20.0];
    for (label, half, [lon, lat]) in [
        ("Places in a small view (about 1 km)", 0.005, big.point),
        ("Places in a medium view (about 10 km)", 0.05, big.point),
        ("Places in a large view (about 200 km)", 1.0, big.point),
        ("Places in a large view between towns", 1.0, between),
    ] {
        let bounds = [lon - half, lat - half, lon + half, lat + half];
        let times = (0..ROUNDS)
            .map(|_| {
                let started = Instant::now();
                found = runtime
                    .block_on(places.places_in(bounds, &[], 200))
                    .map_or(0, |(found, _)| found.len());
                started.elapsed()
            })
            .collect();
        report(label, times, found);
    }

    let times = (0..ROUNDS)
        .map(|n| {
            let id = format!("osm:node:{}", 10_000_000 + (n * 997) % count.max(1));
            let started = Instant::now();
            found = usize::from(runtime.block_on(places.place(&id)).ok().flatten().is_some());
            started.elapsed()
        })
        .collect();
    report("A place page", times, found);
    Ok(())
}
