//! The module's endpoints, asked as a client asks them.

use std::{
    fs,
    path::{Path, PathBuf},
    sync::Arc,
};

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode, header},
    response::Response,
};
use tower::ServiceExt as _;
use wayline_kit::{Module as _, Release, Shared};
use wayline_model::{
    Coverage, PackManifest, PackPart, PackPartKind, PackSummary, Packs as PackList,
};
use wayline_packs::{Catalog, PACK_FORMAT, Packs};

fn folder(name: &str) -> PathBuf {
    let folder = std::env::temp_dir().join(format!("wayline-packs-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a test folder");
    folder
}

/// Writes a release with one pack whose map is `contents`, in a file called `file`.
fn release(folder: &Path, id: &str, file: &str, contents: &str) -> PathBuf {
    let path = folder.join(id);
    let files = path.join("packs/files");
    fs::create_dir_all(&files).expect("the folder");
    fs::write(files.join(file), contents).expect("a file");
    fs::write(files.join("stray.pmtiles"), "not listed").expect("a file");
    let square = vec![
        [7.3, 46.9],
        [7.5, 46.9],
        [7.5, 47.0],
        [7.3, 47.0],
        [7.3, 46.9],
    ];
    let catalog = Catalog {
        format: PACK_FORMAT,
        packs: vec![PackManifest {
            format: PACK_FORMAT,
            pack: PackSummary {
                id: "bern".into(),
                name: "Bern".into(),
                version: id.into(),
                bounds: [7.3, 46.9, 7.5, 47.0],
                offers: vec![PackPartKind::Map],
                size_bytes: contents.len() as u64,
                data_date: Some("2026-12-01".into()),
            },
            coverage: Coverage::from_rings(&[square]).expect("an area"),
            parts: vec![PackPart {
                kind: PackPartKind::Map,
                file: file.into(),
                sha256: "00".into(),
                size_bytes: contents.len() as u64,
                unpacked_bytes: None,
                data_date: None,
            }],
            attribution: Vec::new(),
        }],
    };
    fs::write(
        path.join("packs/catalog.json"),
        serde_json::to_vec(&catalog).expect("json"),
    )
    .expect("the list");
    path
}

async fn module(release: &Path) -> Arc<Packs> {
    let config = toml::from_str(&format!("folder = {:?}", release.join("packs"))).expect("config");
    Arc::new(
        Packs::build(config, &Shared::new())
            .await
            .expect("the module"),
    )
}

async fn ask(routes: &Router, path: &str, range: Option<&str>) -> Response {
    let mut request = Request::get(path);
    if let Some(range) = range {
        request = request.header(header::RANGE, range);
    }
    routes
        .clone()
        .oneshot(request.body(Body::empty()).expect("a request"))
        .await
        .expect("an answer")
}

async fn text(response: Response) -> String {
    let bytes = to_bytes(response.into_body(), 1 << 20).await.expect("body");
    String::from_utf8(bytes.to_vec()).expect("text")
}

#[tokio::test]
async fn lists_packs_and_what_they_are_made_of() {
    let folder = folder("lists");
    let routes = module(&release(&folder, "one", "aa.pmtiles", "tiles"))
        .await
        .routes();
    let list: PackList =
        serde_json::from_str(&text(ask(&routes, "/packs", None).await).await).expect("a list");
    assert_eq!(list.format, PACK_FORMAT);
    assert_eq!(list.packs[0].id, "bern");

    let coverage: serde_json::Value =
        serde_json::from_str(&text(ask(&routes, "/coverage", None).await).await).expect("json");
    assert_eq!(coverage["type"], "FeatureCollection");
    assert_eq!(coverage["features"][0]["type"], "Feature");
    assert_eq!(coverage["features"][0]["geometry"]["type"], "MultiPolygon");
    assert_eq!(coverage["features"][0]["properties"]["name"], "Bern");

    let manifest = text(ask(&routes, "/packs/bern/manifest", None).await).await;
    let manifest: PackManifest = serde_json::from_str(&manifest).expect("a manifest");
    assert_eq!(manifest.parts[0].file, "aa.pmtiles");
    let missing = ask(&routes, "/packs/elsewhere/manifest", None).await;
    assert_eq!(missing.status(), StatusCode::NOT_FOUND);
    let _ = fs::remove_dir_all(folder);
}

#[tokio::test]
async fn hands_out_the_files_the_packs_name_and_no_others() {
    let folder = folder("files");
    let routes = module(&release(&folder, "one", "aa.pmtiles", "0123456789"))
        .await
        .routes();
    let whole = ask(&routes, "/packs/files/aa.pmtiles", None).await;
    assert_eq!(whole.status(), StatusCode::OK);
    assert_eq!(whole.headers()[header::CONTENT_LENGTH], "10");
    assert_eq!(
        whole.headers()[header::CONTENT_TYPE],
        "application/vnd.pmtiles"
    );
    assert!(
        whole.headers()[header::CACHE_CONTROL]
            .to_str()
            .expect("text")
            .contains("immutable")
    );
    assert_eq!(text(whole).await, "0123456789");
    // The rest of a download that stopped.
    let rest = ask(&routes, "/packs/files/aa.pmtiles", Some("bytes=6-")).await;
    assert_eq!(rest.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(text(rest).await, "6789");
    for path in [
        "/packs/files/stray.pmtiles",
        "/packs/files/..%2Fcatalog.json",
        "/packs/files/bb.pmtiles",
    ] {
        let answer = ask(&routes, path, None).await;
        assert_eq!(answer.status(), StatusCode::NOT_FOUND, "{path}");
    }
    let _ = fs::remove_dir_all(folder);
}

#[tokio::test]
async fn a_download_can_finish_after_the_data_changes() {
    let folder = folder("reload");
    let module = module(&release(&folder, "one", "aa.pmtiles", "old")).await;
    let routes = module.routes();
    let next = Release {
        id: "two".into(),
        path: release(&folder, "two", "bb.pmtiles", "new"),
    };
    // Told twice, as a server is when someone reloads it by hand.
    module.on_release(&next).await.expect("reloaded");
    module.on_release(&next).await.expect("reloaded");
    let list: PackList =
        serde_json::from_str(&text(ask(&routes, "/packs", None).await).await).expect("a list");
    assert_eq!(list.packs[0].version, "two");
    for (file, contents) in [("aa.pmtiles", "old"), ("bb.pmtiles", "new")] {
        let answer = ask(&routes, &format!("/packs/files/{file}"), None).await;
        assert_eq!(text(answer).await, contents);
    }
    let _ = fs::remove_dir_all(folder);
}

#[tokio::test]
async fn a_release_without_packs_offers_none() {
    let folder = folder("none");
    let routes = module(&folder).await.routes();
    let list: PackList =
        serde_json::from_str(&text(ask(&routes, "/packs", None).await).await).expect("a list");
    assert!(list.packs.is_empty());
    let _ = fs::remove_dir_all(folder);
}
