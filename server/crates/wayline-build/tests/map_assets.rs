//! The `map-assets` stage: fonts and icon sheets downloaded into the release, with an empty file
//! for each glyph range upstream leaves out.

use std::{
    fs,
    io::{BufRead as _, BufReader, Write as _},
    net::TcpListener,
    thread,
};

use wayline_build::{
    stage::{Context, Stage as _},
    stages::{FONTS_FOLDER, MapAssets, SPRITES_FOLDER},
};

/// Answers every request on a local port: 404 for glyph ranges above 255, the path otherwise.
fn asset_server() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").expect("a port");
    let address = listener.local_addr().expect("an address");
    thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let mut line = String::new();
            let mut reader = BufReader::new(stream.try_clone().expect("a stream"));
            if reader.read_line(&mut line).is_err() {
                continue;
            }
            loop {
                let mut header = String::new();
                if reader.read_line(&mut header).unwrap_or(0) <= 2 {
                    break;
                }
            }
            let path = line.split(' ').nth(1).unwrap_or_default().to_owned();
            let missing =
                path.contains("/fonts/") && !path.ends_with("/0-255.pbf") && path.ends_with(".pbf");
            let (status, body) = if missing {
                ("404 Not Found", String::new())
            } else {
                ("200 OK", path)
            };
            let _ = write!(
                stream,
                "HTTP/1.1 {status}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
        }
    });
    format!("http://{address}")
}

#[test]
fn the_stage_downloads_fonts_and_icons() {
    let base: &'static str = Box::leak(asset_server().into_boxed_str());
    let license: &'static str = Box::leak(format!("{base}/icons/LICENSE.md").into_boxed_str());
    let folder = std::env::temp_dir().join(format!("wayline-assets-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    let context = Context {
        extract: folder.join("unused.osm.pbf"),
        work: folder.join("work"),
    };
    let stage = MapAssets {
        asset_base: base,
        icons_license: license,
    };
    stage.run(&context).expect("the stage runs");

    let fonts = context.work_file(FONTS_FOLDER);
    let regular = fonts.join("Noto Sans Regular");
    assert_eq!(
        fs::read_to_string(regular.join("0-255.pbf")).expect("a range"),
        "/fonts/Noto%20Sans%20Regular/0-255.pbf"
    );
    assert_eq!(
        fs::metadata(regular.join("65280-65535.pbf"))
            .expect("a range")
            .len(),
        0
    );
    assert_eq!(fs::read_dir(&regular).expect("ranges").count(), 256);
    assert!(
        fonts
            .join("Noto Sans Devanagari Regular v1")
            .join("0-255.pbf")
            .is_file()
    );
    assert!(fonts.join("OFL.txt").is_file());
    let sprites = context.work_file(SPRITES_FOLDER);
    assert_eq!(
        fs::read_to_string(sprites.join("dark@2x.png")).expect("a sheet"),
        "/sprites/v4/dark@2x.png"
    );
    assert_eq!(
        fs::read_to_string(sprites.join("LICENSE.md")).expect("the license"),
        "/icons/LICENSE.md"
    );
    assert_eq!(fs::read_dir(&sprites).expect("sheets").count(), 9);
    let _ = fs::remove_dir_all(&folder);
}
