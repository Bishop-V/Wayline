//! Tests for `wayline_build::download::download_release` against a local HTTP server.

use std::{
    collections::HashMap,
    fs,
    io::{Read as _, Write as _},
    net::TcpListener,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    thread,
};

use sha2::{Digest as _, Sha256};
use wayline_build::{
    download::{DOWNLOADS_FOLDER, DownloadPlan, download_release, read_last_sync},
    sync::{
        CURRENT_LINK, FileEntry, MANIFEST_FILE, Manifest, RELEASE_FORMAT_VERSION, RELEASES_FOLDER,
        current_release,
    },
};

fn tempfolder(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("wayline-download-{name}-{}", std::process::id()));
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

fn manifest_with_files(id: &str, files: &[(&str, &[u8], Option<&str>)]) -> Manifest {
    let entries = files
        .iter()
        .map(|(path, data, asset)| FileEntry {
            path: (*path).to_owned(),
            size: data.len() as u64,
            sha256: sha256_hex(data),
            asset: asset.map(str::to_owned),
        })
        .collect();
    Manifest {
        format: RELEASE_FORMAT_VERSION,
        id: id.to_owned(),
        created: "2026-12-25T12:00:00Z".to_owned(),
        builder: "wayline test".to_owned(),
        fingerprint: "fp".to_owned(),
        stages: vec!["places".to_owned()],
        sources: vec![],
        files: entries,
    }
}

struct ServerState {
    files: Mutex<HashMap<String, Vec<u8>>>,
    hits: Mutex<HashMap<String, usize>>,
    range_seen: AtomicBool,
    requests: AtomicUsize,
}

fn start_server(state: Arc<ServerState>) -> (String, thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind local server");
    let addr = listener.local_addr().expect("local addr");
    let url = format!("http://{addr}");
    let handle = thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let mut stream = stream;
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
            state.requests.fetch_add(1, Ordering::SeqCst);
            *state
                .hits
                .lock()
                .expect("hits")
                .entry(path.clone())
                .or_default() += 1;

            let range_start = req.lines().find_map(|l| {
                let lower = l.to_ascii_lowercase();
                lower
                    .strip_prefix("range: bytes=")
                    .and_then(|rest| rest.trim().strip_suffix('-'))
                    .and_then(|n| n.parse::<usize>().ok())
            });

            let maybe_data = state.files.lock().expect("files").get(&path).cloned();
            match (maybe_data, range_start) {
                (Some(data), Some(start)) if start < data.len() => {
                    state.range_seen.store(true, Ordering::SeqCst);
                    let slice = &data[start..];
                    let header = format!(
                        "HTTP/1.1 206 Partial Content\r\nContent-Length: {}\r\nContent-Range: bytes {start}-{}/{}\r\nConnection: close\r\n\r\n",
                        slice.len(),
                        data.len() - 1,
                        data.len()
                    );
                    let _ = stream.write_all(header.as_bytes());
                    let _ = stream.write_all(slice);
                }
                (Some(data), _) => {
                    let header = format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        data.len()
                    );
                    let _ = stream.write_all(header.as_bytes());
                    let _ = stream.write_all(&data);
                }
                (None, _) => {
                    let _ = stream.write_all(
                        b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    );
                }
            }
        }
    });
    (url, handle)
}

fn stop_server(url: &str) {
    if let Some(addr) = url.strip_prefix("http://")
        && let Ok(mut stream) = std::net::TcpStream::connect(addr)
    {
        let _ = stream
            .write_all(b"GET /__stop HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
    }
}

fn set_release(state: &ServerState, manifest: &Manifest, files: &[(&str, &[u8])]) {
    let mut map = state.files.lock().expect("files");
    map.clear();
    map.insert(
        MANIFEST_FILE.to_owned(),
        serde_json::to_vec(manifest).expect("manifest json"),
    );
    for (name, data) in files {
        map.insert((*name).to_owned(), (*data).to_vec());
    }
}

fn hit_count(state: &ServerState, path: &str) -> usize {
    *state.hits.lock().expect("hits").get(path).unwrap_or(&0)
}

#[test]
fn downloads_skips_unchanged_and_reuses_matching_files() {
    let root = tempfolder("incremental");
    let data = root.join("data");
    let state = Arc::new(ServerState {
        files: Mutex::new(HashMap::new()),
        hits: Mutex::new(HashMap::new()),
        range_seen: AtomicBool::new(false),
        requests: AtomicUsize::new(0),
    });

    let a_bytes = b"shared-content-across-releases";
    let b1_bytes = b"first-version-of-b";
    let b2_bytes = b"second-version-of-b-changed";

    let m1 = manifest_with_files(
        "2026-12-25T010000Z-aaaa1111",
        &[
            ("search/a.bin", a_bytes, None),
            ("places.sqlite", b1_bytes, None),
        ],
    );
    set_release(
        &state,
        &m1,
        &[("search/a.bin", a_bytes), ("places.sqlite", b1_bytes)],
    );

    let (url, handle) = start_server(state.clone());

    // First download fetches both files.
    let r1 = download_release(&DownloadPlan {
        folder: data.clone(),
        url: url.clone(),
        keep_releases: 2,
        force: false,
    })
    .expect("first download");
    assert!(r1.published);
    assert_eq!(r1.downloaded_files, 2);
    assert_eq!(r1.reused_files, 0);
    assert_eq!(
        current_release(&data).expect("current"),
        Some(m1.id.clone())
    );
    assert_eq!(
        fs::read(data.join(CURRENT_LINK).join("search/a.bin")).expect("read a"),
        a_bytes
    );
    let last = read_last_sync(&data).expect("last-sync");
    assert!(last.ok);
    assert_eq!(last.source, url);
    assert_eq!(last.release_id.as_deref(), Some(m1.id.as_str()));

    // Second sync with unchanged manifest downloads no data files.
    let r2 = download_release(&DownloadPlan {
        folder: data.clone(),
        url: url.clone(),
        keep_releases: 2,
        force: false,
    })
    .expect("unchanged sync");
    assert!(!r2.published);
    assert_eq!(r2.downloaded_files, 0);
    assert_eq!(r2.reused_files, 2);
    assert_eq!(hit_count(&state, "search/a.bin"), 1);
    assert_eq!(hit_count(&state, "places.sqlite"), 1);

    // Third sync updates only places.sqlite; search/a.bin is reused locally.
    let m2 = manifest_with_files(
        "2026-12-25T020000Z-bbbb2222",
        &[
            ("search/a.bin", a_bytes, None),
            ("places.sqlite", b2_bytes, None),
        ],
    );
    set_release(
        &state,
        &m2,
        &[("search/a.bin", a_bytes), ("places.sqlite", b2_bytes)],
    );
    let r3 = download_release(&DownloadPlan {
        folder: data.clone(),
        url: url.clone(),
        keep_releases: 2,
        force: false,
    })
    .expect("incremental sync");
    assert!(r3.published);
    assert_eq!(r3.reused_files, 1);
    assert_eq!(r3.downloaded_files, 1);
    assert_eq!(hit_count(&state, "search/a.bin"), 1);
    assert_eq!(hit_count(&state, "places.sqlite"), 2);
    assert_eq!(
        fs::read(data.join(CURRENT_LINK).join("places.sqlite")).expect("read b2"),
        b2_bytes
    );

    stop_server(&url);
    let _ = handle.join();
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn downloads_flat_assets_and_resumes_partial_file() {
    let root = tempfolder("resume");
    let data = root.join("data");
    let state = Arc::new(ServerState {
        files: Mutex::new(HashMap::new()),
        hits: Mutex::new(HashMap::new()),
        range_seen: AtomicBool::new(false),
        requests: AtomicUsize::new(0),
    });

    let payload = b"0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
    let asset_name = "abc123-places.sqlite";
    let manifest = manifest_with_files(
        "2026-12-25T030000Z-cccc3333",
        &[("nested/places.sqlite", payload, Some(asset_name))],
    );
    set_release(&state, &manifest, &[(asset_name, payload)]);

    // Seed a partial download in downloads/<sha256>.part.
    let downloads_dir = data.join(DOWNLOADS_FOLDER);
    fs::create_dir_all(&downloads_dir).expect("downloads dir");
    let digest = sha256_hex(payload);
    fs::write(downloads_dir.join(format!("{digest}.part")), &payload[..20]).expect("seed part");

    let (url, handle) = start_server(state.clone());
    let report = download_release(&DownloadPlan {
        folder: data.clone(),
        url: url.clone(),
        keep_releases: 2,
        force: false,
    })
    .expect("resume download");

    assert!(report.published);
    assert!(state.range_seen.load(Ordering::SeqCst));
    assert_eq!(report.downloaded_bytes, (payload.len() - 20) as u64);
    assert_eq!(
        fs::read(data.join(CURRENT_LINK).join("nested/places.sqlite")).expect("read file"),
        payload
    );
    assert!(!downloads_dir.exists(), "downloads dir cleaned after swap");
    assert!(Path::new(&data.join(RELEASES_FOLDER).join(&manifest.id)).is_dir());

    stop_server(&url);
    let _ = handle.join();
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn creates_empty_files_locally_without_requesting_them() {
    let root = tempfolder("empty-file");
    let data = root.join("data");
    let state = Arc::new(ServerState {
        files: Mutex::new(HashMap::new()),
        hits: Mutex::new(HashMap::new()),
        range_seen: AtomicBool::new(false),
        requests: AtomicUsize::new(0),
    });

    let empty: &[u8] = b"";
    let manifest = manifest_with_files(
        "2026-12-25T040000Z-dddd4444",
        &[(
            "search/.tantivy-meta.lock",
            empty,
            Some("e3b0c44298fc-search_.tantivy-meta.lock"),
        )],
    );
    // Intentionally omit the empty file from the HTTP server.
    set_release(&state, &manifest, &[]);

    let (url, handle) = start_server(state.clone());
    let report = download_release(&DownloadPlan {
        folder: data.clone(),
        url: url.clone(),
        keep_releases: 2,
        force: false,
    })
    .expect("download with empty file");
    assert!(report.published);
    assert_eq!(report.downloaded_files, 0);
    assert_eq!(
        hit_count(&state, "e3b0c44298fc-search_.tantivy-meta.lock"),
        0
    );
    assert_eq!(
        fs::read(data.join(CURRENT_LINK).join("search/.tantivy-meta.lock")).expect("empty file"),
        empty
    );

    // An empty file with a mismatched hash must still be refused.
    let mut bad = manifest;
    bad.id = "2026-12-25T050000Z-eeee5555".to_owned();
    bad.files[0].sha256 = "0".repeat(64);
    set_release(&state, &bad, &[]);
    assert!(
        download_release(&DownloadPlan {
            folder: data.clone(),
            url: url.clone(),
            keep_releases: 2,
            force: false,
        })
        .is_err()
    );

    stop_server(&url);
    let _ = handle.join();
    let _ = fs::remove_dir_all(&root);
}
