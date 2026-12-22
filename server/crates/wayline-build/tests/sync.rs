//! `wayline data sync`: releases, the `current` link, skipping unchanged data, keeping old
//! releases, missing tools, the lock, and downloading the extract only when it changed.

mod support;

use std::{
    fs,
    io::{Read as _, Write as _},
    net::TcpListener,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
};

use support::node;
use wayline_build::{
    stage::{Context, Outcome, Stage, hash_file},
    stages::{self, PLACE_STORE_FILE, SEARCH_INDEX_FOLDER},
    sync::{
        CURRENT_LINK, Extract, Plan, RELEASES_FOLDER, WORK_FOLDER, current_release, read_manifest,
        sync,
    },
};

/// A few places on different continents; `variant` changes one name so the data differs.
fn write_extract(path: &Path, variant: &'static str) {
    support::write(
        path,
        &[
            node(
                1,
                -58.381_6,
                -34.603_7,
                &[("name", "Café Tortoni"), ("amenity", "cafe")],
            ),
            node(
                2,
                3.379_2,
                6.524_4,
                &[("name", "Lekki Market"), ("shop", "marketplace")],
            ),
            node(
                3,
                151.215_3,
                -33.856_8,
                &[("name", variant), ("tourism", "attraction")],
            ),
        ],
    );
}

fn plan(folder: &Path, extract: Extract) -> Plan {
    Plan {
        folder: folder.to_owned(),
        extract,
        keep_releases: 2,
        force: false,
    }
}

fn releases(folder: &Path) -> Vec<String> {
    let mut names: Vec<_> = fs::read_dir(folder.join(RELEASES_FOLDER))
        .expect("the releases folder")
        .map(|entry| {
            entry
                .expect("an entry")
                .file_name()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    names.sort();
    names
}

#[test]
fn sync_publishes_releases_and_swaps_current() {
    let folder = tempfolder("publish");
    let extract = folder.join("region.osm.pbf");
    write_extract(&extract, "Opera House");
    let data = folder.join("data");
    let every = stages::all();

    // The first sync builds everything and points current at a new release.
    let first = sync(&plan(&data, Extract::File(extract.clone())), &every).expect("first sync");
    assert!(first.published);
    assert!(
        first
            .stages
            .iter()
            .all(|(_, outcome)| *outcome == Outcome::Ran)
    );
    let link = fs::read_link(data.join(CURRENT_LINK)).expect("current is a link");
    assert!(link.is_relative(), "{}", link.display());
    assert_eq!(link, Path::new(RELEASES_FOLDER).join(&first.release));
    let current = data.join(CURRENT_LINK);
    assert!(current.join(PLACE_STORE_FILE).is_file());
    assert!(current.join(SEARCH_INDEX_FOLDER).is_dir());

    // The manifest lists every file with its size and hash, and nothing from the work folder.
    let manifest = read_manifest(&current).expect("a manifest");
    assert_eq!(manifest.id, first.release);
    assert!(
        manifest
            .files
            .iter()
            .any(|file| file.path == PLACE_STORE_FILE)
    );
    assert!(
        manifest
            .files
            .iter()
            .any(|file| file.path.starts_with("search/"))
    );
    assert!(
        !manifest
            .files
            .iter()
            .any(|file| file.path.ends_with(".jsonl"))
    );
    for file in &manifest.files {
        let path = current.join(&file.path);
        assert_eq!(fs::metadata(&path).expect("listed file").len(), file.size);
        assert_eq!(hash_file(&path).expect("a hash"), file.sha256);
    }

    // Unchanged data makes no new release, and every stage is skipped.
    let second = sync(&plan(&data, Extract::File(extract.clone())), &every).expect("second sync");
    assert!(!second.published);
    assert_eq!(second.release, first.release);
    assert!(
        second
            .stages
            .iter()
            .all(|(_, outcome)| *outcome == Outcome::Skipped)
    );
    assert_eq!(releases(&data), std::slice::from_ref(&first.release));

    // Changed data makes a new release; the old one stays so it can be put back.
    write_extract(&extract, "Sydney Opera House");
    let third = sync(&plan(&data, Extract::File(extract.clone())), &every).expect("third sync");
    assert!(third.published);
    assert_ne!(third.release, first.release);
    assert_eq!(
        current_release(&data).expect("current").as_deref(),
        Some(third.release.as_str())
    );
    assert_eq!(releases(&data).len(), 2);

    // The old release still has its own files: a later build never changes them.
    let old_manifest =
        read_manifest(&data.join(RELEASES_FOLDER).join(&first.release)).expect("the old manifest");
    for file in &old_manifest.files {
        let path = data
            .join(RELEASES_FOLDER)
            .join(&first.release)
            .join(&file.path);
        assert_eq!(
            hash_file(&path).expect("a hash"),
            file.sha256,
            "{}",
            file.path
        );
    }

    // Beyond keep_releases, the oldest goes; a half-written release from a stopped sync goes too.
    fs::create_dir_all(data.join(RELEASES_FOLDER).join("stopped.part")).expect("a leftover");
    write_extract(&extract, "Opera House, Sydney");
    let fourth = sync(&plan(&data, Extract::File(extract.clone())), &every).expect("fourth sync");
    assert!(fourth.removed.contains(&first.release));
    assert!(fourth.removed.contains(&"stopped.part".to_owned()));
    assert_eq!(
        releases(&data),
        [third.release.clone(), fourth.release.clone()]
    );

    // Force makes a new release even when nothing changed.
    let mut forced = plan(&data, Extract::File(extract));
    forced.force = true;
    let fifth = sync(&forced, &every).expect("a forced sync");
    assert!(fifth.published);
    assert_ne!(fifth.release, fourth.release);
    assert!(data.join(WORK_FOLDER).join("stages.json").is_file());
    assert!(!data.join(".sync.lock").exists());
}

#[test]
fn a_missing_extract_or_tool_stops_before_anything_is_written() {
    let folder = tempfolder("missing");
    let data = folder.join("data");
    let error = sync(
        &plan(&data, Extract::File(folder.join("nowhere.osm.pbf"))),
        &stages::all(),
    )
    .expect_err("no extract");
    assert!(error.to_string().contains("nowhere.osm.pbf"), "{error}");

    let extract = folder.join("region.osm.pbf");
    write_extract(&extract, "Opera House");
    let error =
        sync(&plan(&data, Extract::File(extract)), &[&NeedsATool]).expect_err("a missing tool");
    assert!(
        error.to_string().contains("wayline-test-no-such-tool"),
        "{error}"
    );
    assert!(!data.join(CURRENT_LINK).exists());
    assert!(!data.join(WORK_FOLDER).exists());
}

#[test]
fn a_second_sync_in_the_same_folder_waits_its_turn() {
    let folder = tempfolder("lock");
    let extract = folder.join("region.osm.pbf");
    write_extract(&extract, "Opera House");
    let data = folder.join("data");
    fs::create_dir_all(&data).expect("the data folder");
    // This test's own process holds the lock, as a running sync would.
    fs::write(data.join(".sync.lock"), format!("{}\n", std::process::id())).expect("a lock");
    let error = sync(&plan(&data, Extract::File(extract.clone())), &stages::all())
        .expect_err("the folder is locked");
    assert!(error.to_string().contains("another sync"), "{error}");

    // A lock left by a process that has stopped is taken over.
    if cfg!(target_os = "linux") {
        fs::write(data.join(".sync.lock"), "4194304999\n").expect("a stale lock");
        sync(&plan(&data, Extract::File(extract)), &stages::all()).expect("a sync");
    }
}

#[test]
fn the_extract_is_downloaded_again_only_when_it_changed() {
    let folder = tempfolder("download");
    let extract = folder.join("served.osm.pbf");
    write_extract(&extract, "Opera House");
    let body = fs::read(&extract).expect("the extract");
    let (url, requests, not_modified) = serve_once_with_etag(body, 2);
    let data = folder.join("data");

    let first = sync(&plan(&data, Extract::Url(url.clone())), &stages::all()).expect("first");
    assert!(first.published);
    let second = sync(&plan(&data, Extract::Url(url)), &stages::all()).expect("second");
    assert!(!second.published);
    assert_eq!(requests.load(Ordering::SeqCst), 2);
    assert_eq!(
        not_modified.load(Ordering::SeqCst),
        1,
        "the second asked with its ETag"
    );
    assert!(data.join("inputs").join("extract.osm.pbf").is_file());
}

/// Serves `body` with an ETag for `count` requests, answering 304 to a request that sends it
/// back. Gives the address, the number of requests, and the number answered 304.
fn serve_once_with_etag(
    body: Vec<u8>,
    count: usize,
) -> (String, Arc<AtomicUsize>, Arc<AtomicUsize>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("a port");
    let address = listener.local_addr().expect("an address");
    let requests = Arc::new(AtomicUsize::new(0));
    let not_modified = Arc::new(AtomicUsize::new(0));
    let (seen, unchanged) = (Arc::clone(&requests), Arc::clone(&not_modified));
    std::thread::spawn(move || {
        for stream in listener.incoming().take(count) {
            let mut stream = stream.expect("a connection");
            let mut request = Vec::new();
            let mut buffer = [0; 1024];
            while !request.windows(4).any(|window| window == b"\r\n\r\n") {
                let read = stream.read(&mut buffer).expect("a request");
                if read == 0 {
                    break;
                }
                request.extend_from_slice(&buffer[..read]);
            }
            seen.fetch_add(1, Ordering::SeqCst);
            let text = String::from_utf8_lossy(&request).to_lowercase();
            if text.contains("if-none-match: \"v1\"") {
                unchanged.fetch_add(1, Ordering::SeqCst);
                let _ = stream.write_all(
                    b"HTTP/1.1 304 Not Modified\r\nETag: \"v1\"\r\nConnection: close\r\n\r\n",
                );
            } else {
                let head = format!(
                    "HTTP/1.1 200 OK\r\nETag: \"v1\"\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(&body);
            }
        }
    });
    (
        format!("http://{address}/region.osm.pbf"),
        requests,
        not_modified,
    )
}

/// A stage that needs a program no machine has.
struct NeedsATool;

impl Stage for NeedsATool {
    fn name(&self) -> &'static str {
        "needs-a-tool"
    }
    fn version(&self) -> u32 {
        1
    }
    fn inputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.extract.clone()]
    }
    fn outputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.work_file("tool-output")]
    }
    fn tools(&self) -> &'static [&'static str] {
        &["wayline-test-no-such-tool"]
    }
    fn run(&self, _context: &Context) -> anyhow::Result<()> {
        anyhow::bail!("never runs")
    }
}

fn tempfolder(name: &str) -> PathBuf {
    let folder = std::env::temp_dir().join(format!("wayline-sync-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a test folder");
    folder
}

#[cfg(unix)]
#[test]
fn published_release_makes_private_files_readable() {
    use std::os::unix::fs::PermissionsExt as _;

    struct PrivateOutput;

    impl Stage for PrivateOutput {
        fn name(&self) -> &'static str {
            "private-output"
        }
        fn version(&self) -> u32 {
            1
        }
        fn inputs(&self, context: &Context) -> Vec<PathBuf> {
            vec![context.extract.clone()]
        }
        fn outputs(&self, context: &Context) -> Vec<PathBuf> {
            vec![context.work_file("secret-mode/file.json")]
        }
        fn release_files(&self, context: &Context) -> Vec<PathBuf> {
            vec![context.work_file("secret-mode")]
        }
        fn run(&self, context: &Context) -> anyhow::Result<()> {
            let dir = context.work_file("secret-mode");
            fs::create_dir_all(&dir)?;
            let file = dir.join("file.json");
            fs::write(&file, b"{}")?;
            fs::set_permissions(&file, fs::Permissions::from_mode(0o600))?;
            fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))?;
            Ok(())
        }
    }

    let folder = tempfolder("permissions");
    let extract = folder.join("region.osm.pbf");
    write_extract(&extract, "Harbour");
    let data = folder.join("data");
    let stage = PrivateOutput;
    let report = sync(&plan(&data, Extract::File(extract)), &[&stage]).expect("sync");
    let published_dir = data
        .join(RELEASES_FOLDER)
        .join(&report.release)
        .join("secret-mode");
    let published_file = published_dir.join("file.json");
    let dir_mode = fs::metadata(&published_dir)
        .expect("dir meta")
        .permissions()
        .mode();
    let file_mode = fs::metadata(&published_file)
        .expect("file meta")
        .permissions()
        .mode();
    assert_eq!(dir_mode & 0o555, 0o555, "dir mode: {dir_mode:o}");
    assert_eq!(file_mode & 0o444, 0o444, "file mode: {file_mode:o}");
    let _ = fs::remove_dir_all(&folder);
}

#[cfg(unix)]
#[test]
fn real_rebuild_publishes_world_readable_search_index_and_files() {
    use std::os::unix::fs::PermissionsExt as _;

    fn assert_tree_readable(path: &Path) {
        let meta = fs::metadata(path).expect("metadata");
        let mode = meta.permissions().mode();
        if meta.is_dir() {
            assert_eq!(
                mode & 0o555,
                0o555,
                "directory {} mode was {mode:o}",
                path.display()
            );
            for entry in fs::read_dir(path).expect("read_dir") {
                assert_tree_readable(&entry.expect("entry").path());
            }
        } else {
            assert_eq!(
                mode & 0o444,
                0o444,
                "file {} mode was {mode:o}",
                path.display()
            );
        }
    }

    let folder = tempfolder("real-rebuild-perms");
    let extract = folder.join("region.osm.pbf");
    write_extract(&extract, "Harbour Bridge");
    let data = folder.join("data");
    let every = stages::all();

    let first = sync(&plan(&data, Extract::File(extract.clone())), &every).expect("first sync");
    assert!(first.published);

    // Real rebuild from changed extract.
    write_extract(&extract, "Royal Botanic Garden");
    let second = sync(&plan(&data, Extract::File(extract.clone())), &every).expect("rebuild sync");
    assert!(second.published);
    assert_ne!(second.release, first.release);

    // Forced rebuild.
    let mut forced = plan(&data, Extract::File(extract));
    forced.force = true;
    let third = sync(&forced, &every).expect("forced rebuild sync");
    assert!(third.published);
    assert_ne!(third.release, second.release);

    assert_eq!(
        fs::metadata(&data).expect("data dir").permissions().mode() & 0o555,
        0o555
    );
    assert_eq!(
        fs::metadata(data.join(RELEASES_FOLDER))
            .expect("releases dir")
            .permissions()
            .mode()
            & 0o555,
        0o555
    );

    let current = data.join(CURRENT_LINK);
    assert_tree_readable(&current);

    for rel in [
        "search/meta.json",
        "search/.managed.json",
        "search/wayline-index.json",
        PLACE_STORE_FILE,
        "release.json",
        "site/maps/main-roads.pmtiles",
    ] {
        let path = current.join(rel);
        assert!(path.is_file(), "expected published file {}", path.display());
        let mode = fs::metadata(&path).expect("file meta").permissions().mode();
        assert_eq!(mode & 0o444, 0o444, "{} mode was {mode:o}", path.display());
    }

    let index = wayline_search::SearchIndex::open(&current.join(SEARCH_INDEX_FOLDER))
        .expect("open published search index");
    let hits = index
        .search(&wayline_search::Query {
            text: "Royal Botanic Garden".into(),
            near: None,
            limit: 5,
            prefix: false,
            kinds: Vec::new(),
        })
        .expect("search rebuilt index");
    assert!(
        hits.iter().any(|hit| hit.name == "Royal Botanic Garden"),
        "expected updated place in rebuilt index, got {hits:?}"
    );
    let _ = fs::remove_dir_all(&folder);
}

#[test]
fn sync_cleans_up_leftover_partial_files_from_previous_run() {
    let folder = tempfolder("cleanup-part");
    let extract = folder.join("region.osm.pbf");
    write_extract(&extract, "Harbour");
    let data = folder.join("data");
    let every = stages::all();

    let first = sync(&plan(&data, Extract::File(extract.clone())), &every).expect("first sync");
    assert!(first.published);

    let basemap_part = data
        .join(WORK_FOLDER)
        .join("site/maps/basemap/old.pmtiles.part");
    let search_part_dir = data.join(WORK_FOLDER).join("search.part");
    let input_part = data.join("inputs/extract.osm.pbf.part");
    fs::create_dir_all(basemap_part.parent().expect("parent")).expect("basemap dir");
    fs::write(&basemap_part, b"partial").expect("basemap part");
    fs::create_dir_all(&search_part_dir).expect("search part dir");
    fs::write(search_part_dir.join("stale"), b"partial").expect("search stale");
    fs::create_dir_all(input_part.parent().expect("parent")).expect("inputs dir");
    fs::write(&input_part, b"partial").expect("input part");

    // Even when every stage is skipped, leftover .part files from a killed run are cleaned up.
    let second = sync(&plan(&data, Extract::File(extract)), &every).expect("second sync");
    assert!(!second.published);
    assert!(!basemap_part.exists(), "basemap .part should be removed");
    assert!(
        !search_part_dir.exists(),
        "search.part dir should be removed"
    );
    assert!(!input_part.exists(), "input .part should be removed");
    let _ = fs::remove_dir_all(&folder);
}
