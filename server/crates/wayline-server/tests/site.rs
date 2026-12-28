//! The built web app served beside the API: files, map archives read in ranges, links into the
//! app, cache headers, the base path, and the API keeping its own paths.

mod common;

use std::{fs, path::PathBuf};

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode, header},
    response::Response,
};
use common::{get_path, send, server};
use wayline_kit::WebSettings;
use wayline_server::{ClientIds, with_site};

/// A small built web app: pages, a hashed script, a map archive and a font.
fn built_app(name: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!("wayline-site-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    for folder in ["assets", "maps", "fonts"] {
        fs::create_dir_all(root.join(folder)).expect("a folder");
    }
    fs::write(
        root.join("index.html"),
        "<!doctype html><title>Wayline</title>",
    )
    .expect("a page");
    fs::write(
        root.join("embed.html"),
        "<!doctype html><title>Embed</title>",
    )
    .expect("a page");
    fs::write(
        root.join("assets").join("index-B4x9kQ2a.js"),
        "console.log('wayline');".repeat(20),
    )
    .expect("a script");
    let archive: Vec<u8> = (0..=255).cycle().take(4096).collect();
    fs::write(
        root.join("maps")
            .join("region.3f2a9c01d4e5f6a7b8c9d0e1f2a3b4c5.pmtiles"),
        &archive,
    )
    .expect("an archive");
    fs::write(root.join("maps").join("main-roads.pmtiles"), &archive).expect("an archive");
    fs::write(root.join("fonts").join("0-255.pbf"), [1, 2, 3]).expect("a font");
    root
}

async fn site(name: &str, base_path: &str) -> Router {
    let (api, _) = server("[modules.probe]\n").await;
    let web = WebSettings {
        root: built_app(name).display().to_string(),
        base_path: base_path.to_owned(),
        ..WebSettings::default()
    };
    with_site(api, &web, None, &ClientIds::default()).expect("a built app")
}

async fn body(response: Response) -> Vec<u8> {
    to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("the body reads")
        .to_vec()
}

fn header_of(response: &Response, name: header::HeaderName) -> &str {
    response
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
}

#[tokio::test]
async fn serves_the_pages_and_files() {
    let router = site("files", "/").await;
    let page = get_path(&router, "/").await;
    assert_eq!(page.status(), StatusCode::OK);
    assert_eq!(header_of(&page, header::CACHE_CONTROL), "no-cache");
    assert_eq!(header_of(&page, header::X_CONTENT_TYPE_OPTIONS), "nosniff");
    assert_eq!(header_of(&page, header::REFERRER_POLICY), "no-referrer");
    assert!(header_of(&page, header::CONTENT_TYPE).starts_with("text/html"));
    assert!(
        String::from_utf8(body(page).await)
            .expect("text")
            .contains("<title>Wayline")
    );

    let embed = get_path(&router, "/embed.html").await;
    assert_eq!(embed.status(), StatusCode::OK);
    assert!(
        String::from_utf8(body(embed).await)
            .expect("text")
            .contains("Embed")
    );

    // A hashed file is kept for a year.
    let script = get_path(&router, "/assets/index-B4x9kQ2a.js").await;
    assert_eq!(script.status(), StatusCode::OK);
    assert!(header_of(&script, header::CACHE_CONTROL).contains("immutable"));

    // A file with a fixed name is asked for again, unless its address carries a version.
    let roads = get_path(&router, "/maps/main-roads.pmtiles").await;
    assert_eq!(header_of(&roads, header::CACHE_CONTROL), "no-cache");
    let roads = get_path(&router, "/maps/main-roads.pmtiles?v=abc123").await;
    assert_eq!(roads.status(), StatusCode::OK);
    assert!(header_of(&roads, header::CACHE_CONTROL).contains("immutable"));
}

#[tokio::test]
async fn sends_the_copies_the_build_compressed_ahead() {
    let router = site("compressed", "/").await;
    let assets = std::env::temp_dir()
        .join(format!("wayline-site-compressed-{}", std::process::id()))
        .join("assets");
    // Stand-ins: the server sends the copy as it is, so its bytes show which file went out.
    fs::write(assets.join("index-B4x9kQ2a.js.br"), b"brotli copy").expect("a copy");
    let ask = |encoding: &'static str| {
        let mut request = Request::get("/assets/index-B4x9kQ2a.js");
        if !encoding.is_empty() {
            request = request.header(header::ACCEPT_ENCODING, encoding);
        }
        request.body(Body::empty()).expect("a valid request")
    };

    let brotli = send(&router, ask("gzip, br")).await;
    assert_eq!(brotli.status(), StatusCode::OK);
    assert_eq!(header_of(&brotli, header::CONTENT_ENCODING), "br");
    assert_eq!(header_of(&brotli, header::VARY), "accept-encoding");
    assert!(header_of(&brotli, header::CONTENT_TYPE).contains("javascript"));
    assert!(header_of(&brotli, header::CACHE_CONTROL).contains("immutable"));
    assert_eq!(body(brotli).await, b"brotli copy");

    // With no copy for gzip, the file is compressed as it is sent, as before.
    let gzip = send(&router, ask("gzip")).await;
    assert_eq!(header_of(&gzip, header::CONTENT_ENCODING), "gzip");
    assert_eq!(header_of(&gzip, header::VARY), "accept-encoding");
    assert_ne!(body(gzip).await, b"brotli copy");

    let plain = send(&router, ask("")).await;
    assert!(plain.headers().get(header::CONTENT_ENCODING).is_none());
    assert_eq!(header_of(&plain, header::VARY), "accept-encoding");
    assert_eq!(
        body(plain).await,
        "console.log('wayline');".repeat(20).into_bytes()
    );
}

#[tokio::test]
async fn map_archives_answer_range_requests() {
    let router = site("ranges", "/").await;
    let request = Request::get("/maps/region.3f2a9c01d4e5f6a7b8c9d0e1f2a3b4c5.pmtiles")
        .header(header::RANGE, "bytes=100-163")
        .header(header::ACCEPT_ENCODING, "gzip, br")
        .body(Body::empty())
        .expect("a valid request");
    let response = send(&router, request).await;
    assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(
        header_of(&response, header::CONTENT_RANGE),
        "bytes 100-163/4096"
    );
    assert!(header_of(&response, header::CACHE_CONTROL).contains("immutable"));
    // Archives are never compressed, which would break the byte range.
    assert!(response.headers().get(header::CONTENT_ENCODING).is_none());
    let bytes = body(response).await;
    let expected: Vec<u8> = (100..164).map(|byte: u32| (byte % 256) as u8).collect();
    assert_eq!(bytes, expected);
}

#[tokio::test]
async fn links_into_the_app_get_the_page_and_missing_files_get_404() {
    let router = site("fallback", "/").await;
    let link = get_path(&router, "/place/osm:node:1").await;
    assert_eq!(link.status(), StatusCode::OK);
    assert_eq!(header_of(&link, header::CACHE_CONTROL), "no-cache");
    assert!(
        String::from_utf8(body(link).await)
            .expect("text")
            .contains("<title>Wayline")
    );

    let missing = get_path(&router, "/assets/missing-0123abcd.js").await;
    assert_eq!(missing.status(), StatusCode::NOT_FOUND);
    // Nothing outside the folder is served.
    let outside = get_path(&router, "/../Cargo.toml").await;
    assert_ne!(outside.status(), StatusCode::OK);
}

#[tokio::test]
async fn the_api_keeps_its_paths() {
    let router = site("api", "/").await;
    let meta = get_path(&router, "/api/wayline/v1/meta").await;
    assert_eq!(meta.status(), StatusCode::OK);
    assert!(header_of(&meta, header::CONTENT_TYPE).starts_with("application/json"));
    assert_eq!(get_path(&router, "/healthz").await.status(), StatusCode::OK);
    assert_eq!(
        get_path(&router, "/.well-known/wayline-server")
            .await
            .status(),
        StatusCode::OK
    );
    assert_eq!(
        get_path(&router, "/api/wayline/v1/probe/abc")
            .await
            .status(),
        StatusCode::OK
    );
    // An API path with no route is the API's own problem answer, not the web app's page.
    let unknown = get_path(&router, "/api/wayline/v1/nowhere").await;
    assert_eq!(unknown.status(), StatusCode::NOT_FOUND);
    assert!(header_of(&unknown, header::CONTENT_TYPE).contains("problem+json"));
}

#[tokio::test]
async fn the_site_can_live_under_a_base_path() {
    let router = site("base", "/maps/").await;
    for path in ["/maps/", "/maps", "/maps/place/abc"] {
        let page = get_path(&router, path).await;
        assert_eq!(page.status(), StatusCode::OK, "{path}");
    }
    let script = get_path(&router, "/maps/assets/index-B4x9kQ2a.js").await;
    assert_eq!(script.status(), StatusCode::OK);
    // Outside the base path is the API's, which answers 404 as a problem.
    let outside = get_path(&router, "/assets/index-B4x9kQ2a.js").await;
    assert_eq!(outside.status(), StatusCode::NOT_FOUND);
    assert_eq!(
        get_path(&router, "/api/wayline/v1/meta").await.status(),
        StatusCode::OK
    );
}

#[cfg(unix)]
#[tokio::test]
async fn files_from_the_current_data_release_come_first() {
    let (api, _) = server("").await;
    let root = built_app("data");
    let data = root.with_file_name(format!("{}-folder", root.display()));
    let _ = fs::remove_dir_all(&data);
    let release = data.join("releases").join("one").join("site").join("maps");
    fs::create_dir_all(&release).expect("a release");
    fs::write(release.join("main-roads.pmtiles"), b"from the data release").expect("a file");
    std::os::unix::fs::symlink("releases/one", data.join("current")).expect("current");
    let web = WebSettings {
        root: root.display().to_string(),
        base_path: "/".to_owned(),
        ..WebSettings::default()
    };
    let router = with_site(api, &web, Some(&data), &ClientIds::default()).expect("a built app");
    let roads = get_path(&router, "/maps/main-roads.pmtiles").await;
    assert_eq!(body(roads).await, b"from the data release");
    // Anything the release doesn't have comes from the web app.
    let script = get_path(&router, "/assets/index-B4x9kQ2a.js").await;
    assert_eq!(script.status(), StatusCode::OK);
    let page = get_path(&router, "/").await;
    assert!(
        String::from_utf8(body(page).await)
            .expect("text")
            .contains("<title>Wayline")
    );
}

/// Everything a basemap's streets need of an archive: that it opens and reaches zoom 15.
fn basemap(folder: &std::path::Path, shop: &str) {
    let shop = wayline_basemap::fixture::Point {
        node: 1,
        name: shop,
        kind: "books",
        lon: -123.1,
        lat: 49.28,
    };
    let file = folder.join("maps").join("basemap").join("map.pmtiles");
    wayline_basemap::fixture::write(&file, [-124.0, 49.0, -122.0, 50.0], &[shop])
        .expect("a basemap");
}

#[cfg(unix)]
#[tokio::test]
async fn street_tiles_come_from_the_basemap_the_server_has() {
    let (api, _) = server("").await;
    let root = built_app("streets");
    let data = root.with_file_name(format!("{}-folder", root.display()));
    let _ = fs::remove_dir_all(&data);
    let release = |name: &str| {
        basemap(&data.join("releases").join(name).join("site"), name);
        let _ = fs::remove_file(data.join("current"));
        std::os::unix::fs::symlink(format!("releases/{name}"), data.join("current"))
            .expect("current");
    };
    fs::create_dir_all(data.join("releases")).expect("a folder");
    let web = WebSettings {
        root: root.display().to_string(),
        base_path: "/".to_owned(),
        ..WebSettings::default()
    };
    let router = with_site(api, &web, Some(&data), &ClientIds::default()).expect("a built app");

    // Without a basemap there are none, and the app can tell.
    let about = get_path(&router, "/maps/streets/tiles.json").await;
    assert_eq!(about.status(), StatusCode::NOT_FOUND);
    let tile = "/maps/streets/16/10357/22428.pbf";
    assert_eq!(
        get_path(&router, tile).await.status(),
        StatusCode::NOT_FOUND
    );

    let version = async || {
        let about = get_path(&router, "/maps/streets/tiles.json").await;
        assert_eq!(about.status(), StatusCode::OK);
        assert_eq!(header_of(&about, header::CACHE_CONTROL), "no-cache");
        let about: serde_json::Value =
            serde_json::from_slice(&body(about).await).expect("a description");
        about["version"].as_str().expect("a version").to_owned()
    };
    // A new release has them at once, under another version when its map is another.
    release("one");
    let first = version().await;
    release("second");
    let second = version().await;
    assert_ne!(first, second);

    // Only this version's tiles may be kept for good.
    for (version, cache) in [
        (&second, "public, max-age=31536000, immutable"),
        (&first, "no-cache"),
    ] {
        let answer = get_path(&router, &format!("{tile}?v={version}")).await;
        assert_eq!(answer.status(), StatusCode::OK);
        assert_eq!(header_of(&answer, header::CACHE_CONTROL), cache);
        assert_eq!(
            header_of(&answer, header::CONTENT_TYPE),
            "application/vnd.mapbox-vector-tile"
        );
        // Unpacked for a client that doesn't say it can.
        assert!(body(answer).await.is_empty());
    }
    let packed = Request::get(tile)
        .header(header::ACCEPT_ENCODING, "gzip, br")
        .body(Body::empty())
        .expect("a request");
    let packed = send(&router, packed).await;
    assert_eq!(header_of(&packed, header::CONTENT_ENCODING), "gzip");
    assert!(body(packed).await.starts_with(&[0x1f, 0x8b]));
}

#[tokio::test]
async fn fallback_folders_fill_in_what_the_app_and_the_release_lack() {
    let (api, _) = server("[modules.probe]\n").await;
    let root = built_app("fallback-folders");
    let old = root.with_file_name(format!("{}-old", root.display()));
    let _ = fs::remove_dir_all(&old);
    fs::create_dir_all(old.join("maps")).expect("a folder");
    fs::write(old.join("maps").join("places.json"), b"[]").expect("a file");
    fs::write(old.join("maps").join("main-roads.pmtiles"), b"old roads").expect("a file");
    let web = WebSettings {
        root: root.display().to_string(),
        base_path: "/".to_owned(),
        fallback: vec![old.display().to_string()],
    };
    let router = with_site(api, &web, None, &ClientIds::default()).expect("a built app");
    let places = get_path(&router, "/maps/places.json").await;
    assert_eq!(places.status(), StatusCode::OK);
    assert_eq!(body(places).await, b"[]");
    // The web app's own file comes first.
    let roads = get_path(&router, "/maps/main-roads.pmtiles").await;
    assert_ne!(body(roads).await, b"old roads");
    // A link into the app still gets the page.
    let page = get_path(&router, "/place/1").await;
    assert!(
        String::from_utf8(body(page).await)
            .expect("text")
            .contains("<title>Wayline")
    );
    let missing = get_path(&router, "/maps/nothing.json").await;
    assert_eq!(missing.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_missing_fallback_folder_is_refused_at_start() {
    let (api, _) = server("").await;
    let web = WebSettings {
        root: built_app("no-fallback").display().to_string(),
        base_path: "/".to_owned(),
        fallback: vec!["/nowhere/wayline-old-maps".to_owned()],
    };
    let error = with_site(api, &web, None, &ClientIds::default())
        .map(|_| ())
        .expect_err("no such folder");
    assert!(error.to_string().contains("web.fallback"), "{error}");
}

#[tokio::test]
async fn a_folder_without_the_app_is_refused_at_start() {
    let (api, _) = server("").await;
    let web = WebSettings {
        root: std::env::temp_dir()
            .join("wayline-site-nowhere")
            .display()
            .to_string(),
        base_path: "/".to_owned(),
        ..WebSettings::default()
    };
    let error = with_site(api, &web, None, &ClientIds::default())
        .map(|_| ())
        .expect_err("no index.html");
    assert!(error.to_string().contains("index.html"), "{error}");
}

#[tokio::test]
async fn pages_carry_the_sites_client_ids_for_a_browser_only() {
    let (api, _) = server("[modules.probe]\n").await;
    let root = built_app("client-ids");
    let built = "<!doctype html><head><title>Wayline</title></head><body></body>";
    for page in ["index.html", "osm-login.html"] {
        fs::write(root.join(page), built).expect("a page");
    }
    let web = WebSettings {
        root: root.display().to_string(),
        ..WebSettings::default()
    };
    let ids = ClientIds {
        osm: "map-app".to_owned(),
        wikimedia: String::new(),
    };
    let router = with_site(api, &web, None, &ids).expect("a built app");
    let ask = |path: &str, accept: &str, known: &str| {
        Request::get(path)
            .header(header::ACCEPT, accept)
            .header(header::IF_NONE_MATCH, known)
            .body(Body::empty())
            .expect("a request")
    };
    let browser = "text/html,application/xhtml+xml,*/*;q=0.8";
    let tag = "<meta name=\"wayline-osm-client-id\" content=\"map-app\"></head>";
    for path in ["/", "/index.html", "/osm-login.html", "/place/somewhere"] {
        let page = send(&router, ask(path, browser, "")).await;
        assert_eq!(page.status(), StatusCode::OK, "{path}");
        assert_eq!(header_of(&page, header::CACHE_CONTROL), "no-cache");
        assert!(header_of(&page, header::VARY).contains("accept,"), "{path}");
        let etag = header_of(&page, header::ETAG).to_owned();
        let html = String::from_utf8(body(page).await).expect("text");
        assert!(html.contains(tag), "{path}: {html}");
        assert!(!html.contains("wikimedia"), "{path}");
        let again = send(&router, ask(path, browser, &etag)).await;
        assert_eq!(again.status(), StatusCode::NOT_MODIFIED, "{path}");
        // The offline download checks each file against the hash it was built with.
        let file = send(&router, ask(path, "*/*", "")).await;
        assert_eq!(body(file).await, built.as_bytes(), "{path}");
    }
    let other = send(&router, ask("/embed.html", browser, "")).await;
    let html = String::from_utf8(body(other).await).expect("text");
    assert!(!html.contains("client-id"));
}
