//! Safety tests for `wayline_build::download::download_release`.
//!
//! Verifies that bad remote releases are refused and leave a working `current` release untouched:
//! wrong SHA-256 hash, cut-off download, missing file (404), newer format version, path traversal
//! in file paths / asset names / release ids, corrupt `release.json`, and oversized downloads.

use std::{
    collections::HashMap,
    fs,
    io::{Read as _, Write as _},
    net::{TcpListener, TcpStream},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    thread,
};

use sha2::{Digest as _, Sha256};
use wayline_build::{
    download::{DOWNLOADS_FOLDER, DownloadPlan, download_release, read_last_sync},
    sync::{
        CURRENT_LINK, FileEntry, MANIFEST_FILE, Manifest, RELEASE_FORMAT_VERSION, current_release,
    },
};

fn tempfolder(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "wayline-download-safety-{name}-{}",
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn manifest_with(id: &str, format: u32, files: Vec<FileEntry>) -> Manifest {
    Manifest {
        format,
        id: id.to_owned(),
        created: "2026-12-25T12:00:00Z".to_owned(),
        builder: "wayline test".to_owned(),
        fingerprint: "fp".to_owned(),
        stages: vec!["places".to_owned()],
        sources: vec![],
        files,
    }
}

type FileMap = Arc<Mutex<HashMap<String, Vec<u8>>>>;

fn serve(files: HashMap<String, Vec<u8>>) -> (FileMap, String, thread::JoinHandle<()>) {
    let state = Arc::new(Mutex::new(files));
    let shared = state.clone();
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind local server");
    let url = format!("http://{}", listener.local_addr().expect("addr"));
    let handle = thread::spawn(move || {
        for mut stream in listener.incoming().flatten() {
            let mut buf = [0_u8; 4096];
            let Ok(read) = stream.read(&mut buf) else {
                continue;
            };
            if read == 0 {
                continue;
            }
            let req = String::from_utf8_lossy(&buf[..read]);
            let Some(line) = req.lines().next() else {
                continue;
            };
            let path = line
                .split_whitespace()
                .nth(1)
                .unwrap_or("/")
                .trim_start_matches('/')
                .to_owned();
            if path == "__stop" {
                break;
            }
            let maybe = shared.lock().expect("files").get(&path).cloned();
            if let Some(body) = maybe {
                let header = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(header.as_bytes());
                let _ = stream.write_all(&body);
            } else {
                let _ = stream.write_all(
                    b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                );
            }
        }
    });
    (state, url, handle)
}

fn stop_server(url: &str) {
    if let Some(addr) = url.strip_prefix("http://")
        && let Ok(mut stream) = TcpStream::connect(addr)
    {
        let _ = stream
            .write_all(b"GET /__stop HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
    }
}

fn seed_working_release(
    data: &Path,
    url: &str,
    state: &Mutex<HashMap<String, Vec<u8>>>,
) -> (String, Vec<u8>) {
    let payload = b"known-good-release-payload".to_vec();
    let id = "2026-12-25T000000Z-good0001".to_owned();
    let manifest = manifest_with(
        &id,
        RELEASE_FORMAT_VERSION,
        vec![FileEntry {
            path: "places.sqlite".to_owned(),
            size: payload.len() as u64,
            sha256: sha256_hex(&payload),
            asset: None,
        }],
    );
    let mut map = state.lock().expect("files");
    map.clear();
    map.insert(
        MANIFEST_FILE.to_owned(),
        serde_json::to_vec(&manifest).expect("json"),
    );
    map.insert("places.sqlite".to_owned(), payload.clone());
    drop(map);

    let report = download_release(&DownloadPlan {
        folder: data.to_owned(),
        url: url.to_owned(),
        keep_releases: 2,
        force: false,
    })
    .expect("seed working release");
    assert!(report.published);
    (id, payload)
}

fn assert_old_release_intact(data: &Path, expected_id: &str, expected_payload: &[u8]) {
    assert_eq!(
        current_release(data).expect("read current"),
        Some(expected_id.to_owned())
    );
    assert_eq!(
        fs::read(data.join(CURRENT_LINK).join("places.sqlite")).expect("read old payload"),
        expected_payload
    );
    let last = read_last_sync(data).expect("last-sync recorded");
    assert!(!last.ok, "last-sync should record failure");
    assert!(last.error.is_some());
    assert_eq!(last.release_id.as_deref(), Some(expected_id));
}

fn set_manifest(
    state: &Mutex<HashMap<String, Vec<u8>>>,
    manifest: &Manifest,
    extra: &[(&str, &[u8])],
) {
    let mut map = state.lock().expect("files");
    map.clear();
    map.insert(
        MANIFEST_FILE.to_owned(),
        serde_json::to_vec(manifest).expect("json"),
    );
    for (name, bytes) in extra {
        map.insert((*name).to_owned(), (*bytes).to_vec());
    }
}

#[test]
fn refuses_wrong_hash_and_keeps_current() {
    let root = tempfolder("wrong-hash");
    let data = root.join("data");
    let (state, url, handle) = serve(HashMap::new());
    let (old_id, old_payload) = seed_working_release(&data, &url, &state);

    let new_bytes = b"tampered-content";
    let wrong_sha = "0".repeat(64);
    let manifest = manifest_with(
        "2026-12-25T010000Z-bad00001",
        RELEASE_FORMAT_VERSION,
        vec![FileEntry {
            path: "places.sqlite".to_owned(),
            size: new_bytes.len() as u64,
            sha256: wrong_sha.clone(),
            asset: None,
        }],
    );
    set_manifest(&state, &manifest, &[("places.sqlite", new_bytes)]);

    let err = download_release(&DownloadPlan {
        folder: data.clone(),
        url: url.clone(),
        keep_releases: 2,
        force: false,
    })
    .expect_err("wrong hash must fail");
    assert!(err.to_string().contains("SHA-256"), "{err:#}");
    assert!(
        !data
            .join(DOWNLOADS_FOLDER)
            .join(format!("{wrong_sha}.part"))
            .exists()
    );
    assert_old_release_intact(&data, &old_id, &old_payload);

    stop_server(&url);
    let _ = handle.join();
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn refuses_cutoff_download_and_preserves_partial_file() {
    let root = tempfolder("cutoff");
    let data = root.join("data");
    let (state, url, handle) = serve(HashMap::new());
    let (old_id, old_payload) = seed_working_release(&data, &url, &state);

    let full = b"this-is-the-full-expected-file-body";
    let sha = sha256_hex(full);
    let manifest = manifest_with(
        "2026-12-25T020000Z-bad00002",
        RELEASE_FORMAT_VERSION,
        vec![FileEntry {
            path: "places.sqlite".to_owned(),
            size: full.len() as u64,
            sha256: sha.clone(),
            asset: None,
        }],
    );
    set_manifest(&state, &manifest, &[("places.sqlite", &full[..10])]);

    let err = download_release(&DownloadPlan {
        folder: data.clone(),
        url: url.clone(),
        keep_releases: 2,
        force: false,
    })
    .expect_err("cut-off download must fail");
    assert!(err.to_string().contains("ended early"), "{err:#}");
    assert_eq!(
        fs::read(data.join(DOWNLOADS_FOLDER).join(format!("{sha}.part"))).expect("partial kept"),
        &full[..10]
    );
    assert_old_release_intact(&data, &old_id, &old_payload);

    stop_server(&url);
    let _ = handle.join();
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn refuses_missing_file_oversized_body_newer_format_and_corrupt_manifest() {
    let root = tempfolder("errors");
    let data = root.join("data");
    let (state, url, handle) = serve(HashMap::new());
    let (old_id, old_payload) = seed_working_release(&data, &url, &state);

    // Missing file (404).
    let missing = manifest_with(
        "2026-12-25T030000Z-bad00003",
        RELEASE_FORMAT_VERSION,
        vec![FileEntry {
            path: "missing.bin".to_owned(),
            size: 10,
            sha256: "a".repeat(64),
            asset: None,
        }],
    );
    set_manifest(&state, &missing, &[]);
    let err = download_release(&DownloadPlan {
        folder: data.clone(),
        url: url.clone(),
        keep_releases: 2,
        force: false,
    })
    .expect_err("missing file must fail");
    assert!(err.to_string().contains("404"), "{err:#}");
    assert_old_release_intact(&data, &old_id, &old_payload);

    // Oversized file body (more bytes than declared).
    let oversized = manifest_with(
        "2026-12-25T031000Z-bad00004",
        RELEASE_FORMAT_VERSION,
        vec![FileEntry {
            path: "big.bin".to_owned(),
            size: 4,
            sha256: sha256_hex(b"1234"),
            asset: None,
        }],
    );
    set_manifest(&state, &oversized, &[("big.bin", b"1234567890")]);
    let err = download_release(&DownloadPlan {
        folder: data.clone(),
        url: url.clone(),
        keep_releases: 2,
        force: false,
    })
    .expect_err("oversized file must fail");
    assert!(
        err.to_string().contains("exceeded declared size"),
        "{err:#}"
    );
    assert_old_release_intact(&data, &old_id, &old_payload);

    // Newer format version.
    let newer = manifest_with(
        "2026-12-25T032000Z-bad00005",
        RELEASE_FORMAT_VERSION + 1,
        vec![],
    );
    set_manifest(&state, &newer, &[]);
    let err = download_release(&DownloadPlan {
        folder: data.clone(),
        url: url.clone(),
        keep_releases: 2,
        force: false,
    })
    .expect_err("newer format must fail");
    assert!(
        err.to_string().contains("newer than this program"),
        "{err:#}"
    );
    assert_old_release_intact(&data, &old_id, &old_payload);

    // Corrupt manifest JSON.
    state
        .lock()
        .expect("files")
        .insert(MANIFEST_FILE.to_owned(), b"{not valid json".to_vec());
    assert!(
        download_release(&DownloadPlan {
            folder: data.clone(),
            url: url.clone(),
            keep_releases: 2,
            force: false,
        })
        .is_err()
    );
    assert_old_release_intact(&data, &old_id, &old_payload);

    stop_server(&url);
    let _ = handle.join();
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn refuses_path_traversal_in_paths_assets_and_release_id() {
    let root = tempfolder("traversal");
    let data = root.join("data");
    let (state, url, handle) = serve(HashMap::new());
    let (old_id, old_payload) = seed_working_release(&data, &url, &state);
    let sha = sha256_hex(b"x");

    for bad_path in [
        "../outside",
        "/abs/path",
        "sub/../../escape",
        "a\\..\\b",
        "release.json",
    ] {
        let manifest = manifest_with(
            "2026-12-25T040000Z-bad00006",
            RELEASE_FORMAT_VERSION,
            vec![FileEntry {
                path: bad_path.to_owned(),
                size: 1,
                sha256: sha.clone(),
                asset: None,
            }],
        );
        set_manifest(&state, &manifest, &[]);
        assert!(
            download_release(&DownloadPlan {
                folder: data.clone(),
                url: url.clone(),
                keep_releases: 2,
                force: false,
            })
            .is_err(),
            "expected refusal for path {bad_path:?}"
        );
        assert_old_release_intact(&data, &old_id, &old_payload);
    }

    for bad_asset in ["../evil", "a/b", "release.json"] {
        let manifest = manifest_with(
            "2026-12-25T041000Z-bad00007",
            RELEASE_FORMAT_VERSION,
            vec![FileEntry {
                path: "ok.bin".to_owned(),
                size: 1,
                sha256: sha.clone(),
                asset: Some(bad_asset.to_owned()),
            }],
        );
        set_manifest(&state, &manifest, &[]);
        assert!(
            download_release(&DownloadPlan {
                folder: data.clone(),
                url: url.clone(),
                keep_releases: 2,
                force: false,
            })
            .is_err(),
            "expected refusal for asset {bad_asset:?}"
        );
        assert_old_release_intact(&data, &old_id, &old_payload);
    }

    for bad_id in ["../evil", "a/b", "rel.part", ".."] {
        let manifest = manifest_with(bad_id, RELEASE_FORMAT_VERSION, vec![]);
        set_manifest(&state, &manifest, &[]);
        assert!(
            download_release(&DownloadPlan {
                folder: data.clone(),
                url: url.clone(),
                keep_releases: 2,
                force: false,
            })
            .is_err(),
            "expected refusal for id {bad_id:?}"
        );
        assert_old_release_intact(&data, &old_id, &old_payload);
    }

    stop_server(&url);
    let _ = handle.join();
    let _ = fs::remove_dir_all(&root);
}
