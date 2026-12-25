//! Tests for `wayline_build::export::export_release` and manifest compatibility.

mod support;

use std::{
    fs,
    path::{Path, PathBuf},
};

use support::node;
use wayline_build::{
    export::{ExportOptions, export_release, validate_relative_path, validate_release_id},
    stage::hash_file,
    stages,
    sync::{
        CURRENT_LINK, Extract, FileEntry, MANIFEST_FILE, Manifest, Plan, RELEASE_FORMAT_VERSION,
        read_manifest, sync,
    },
};

fn tempfolder(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("wayline-export-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn build_sample_release(root: &Path) -> PathBuf {
    let extract = root.join("region.osm.pbf");
    support::write(
        &extract,
        &[node(
            1,
            -58.381_6,
            -34.603_7,
            &[("name", "Café Tortoni"), ("amenity", "cafe")],
        )],
    );
    let data = root.join("data");
    let plan = Plan {
        folder: data.clone(),
        extract: Extract::File(extract),
        keep_releases: 2,
        force: false,
    };
    let report = sync(&plan, &stages::all()).expect("sync");
    assert!(report.published);
    data.join(CURRENT_LINK)
}

#[test]
fn exports_nested_release_with_format_and_sources() {
    let root = tempfolder("nested");
    let current = build_sample_release(&root);
    let output = root.join("exported");

    let report = export_release(&ExportOptions {
        release: current.clone(),
        output: output.clone(),
        flat: false,
    })
    .expect("export");

    assert_eq!(report.manifest.format, RELEASE_FORMAT_VERSION);
    assert!(
        report
            .manifest
            .sources
            .iter()
            .any(|s| s.name == "OpenStreetMap" && s.licence == "ODbL-1.0")
    );
    assert!(
        report
            .manifest
            .sources
            .iter()
            .any(|s| s.name == "timezone-boundary-builder")
    );
    assert!(output.join(MANIFEST_FILE).is_file());
    for entry in &report.manifest.files {
        assert!(entry.asset.is_none());
        let file = output.join(&entry.path);
        assert!(file.is_file(), "missing {}", file.display());
        assert_eq!(hash_file(&file).expect("hash"), entry.sha256);
    }

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn exports_flat_assets_and_records_mapping() {
    let root = tempfolder("flat");
    let current = build_sample_release(&root);
    let output = root.join("flat-out");

    let report = export_release(&ExportOptions {
        release: current,
        output: output.clone(),
        flat: true,
    })
    .expect("flat export");

    assert!(output.join(MANIFEST_FILE).is_file());
    for entry in fs::read_dir(&output).expect("read flat output") {
        let entry = entry.expect("dir entry");
        assert!(entry.file_type().expect("type").is_file(), "must be flat");
    }
    for entry in &report.manifest.files {
        let asset = entry.asset.as_deref().expect("asset name recorded");
        assert!(!asset.contains('/'));
        let file = output.join(asset);
        assert!(file.is_file());
        assert_eq!(hash_file(&file).expect("hash"), entry.sha256);
    }

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn parses_older_manifest_without_format_sources_or_asset() {
    let json = r#"{
        "id": "2026-12-01T000000.000Z-abcdef01",
        "created": "2026-12-01T00:00:00Z",
        "builder": "wayline 0.4.0",
        "fingerprint": "abcdef01",
        "stages": ["places"],
        "files": [
            {
                "path": "places.sqlite",
                "size": 12,
                "sha256": "0000000000000000000000000000000000000000000000000000000000000000"
            }
        ]
    }"#;
    let manifest: Manifest = serde_json::from_str(json).expect("parse older manifest");
    assert_eq!(manifest.format, RELEASE_FORMAT_VERSION);
    assert!(manifest.sources.is_empty());
    assert!(manifest.files[0].asset.is_none());
}

#[test]
fn refuses_corrupted_missing_newer_format_and_unsafe_paths() {
    let root = tempfolder("refuse");
    let release = root.join("rel");
    fs::create_dir_all(&release).expect("create release");
    let file_path = release.join("ok.bin");
    fs::write(&file_path, b"hello").expect("write");
    let ok_hash = hash_file(&file_path).expect("hash");

    let write_manifest = |manifest: &Manifest| {
        fs::write(
            release.join(MANIFEST_FILE),
            serde_json::to_vec_pretty(manifest).expect("json"),
        )
        .expect("write manifest");
    };

    let base = Manifest {
        format: RELEASE_FORMAT_VERSION,
        id: "rel-1".to_owned(),
        created: "2026-12-25T00:00:00Z".to_owned(),
        builder: "wayline 0.5.0".to_owned(),
        fingerprint: "abc".to_owned(),
        stages: vec![],
        sources: vec![],
        files: vec![FileEntry {
            path: "ok.bin".to_owned(),
            size: 5,
            sha256: ok_hash.clone(),
            asset: None,
        }],
    };

    let output = root.join("out");

    // Wrong hash.
    let mut bad_hash = base.clone();
    bad_hash.files[0].sha256 = "f".repeat(64);
    write_manifest(&bad_hash);
    assert!(
        export_release(&ExportOptions {
            release: release.clone(),
            output: output.clone(),
            flat: false,
        })
        .is_err()
    );
    assert!(!output.join(MANIFEST_FILE).exists());

    // Missing file.
    let mut missing = base.clone();
    missing.files[0].path = "gone.bin".to_owned();
    write_manifest(&missing);
    assert!(
        export_release(&ExportOptions {
            release: release.clone(),
            output: output.clone(),
            flat: false,
        })
        .is_err()
    );
    assert!(!output.join(MANIFEST_FILE).exists());

    // Newer format version.
    let mut newer = base.clone();
    newer.format = RELEASE_FORMAT_VERSION + 1;
    write_manifest(&newer);
    assert!(
        export_release(&ExportOptions {
            release: release.clone(),
            output: output.clone(),
            flat: false,
        })
        .is_err()
    );
    assert!(!output.join(MANIFEST_FILE).exists());

    // Unsafe path traversal.
    for bad in [
        "../outside",
        "/abs/path",
        "sub/../../escape",
        "a\\b",
        "release.json",
    ] {
        assert!(
            validate_relative_path(bad).is_err(),
            "expected err for {bad}"
        );
    }
    for bad_id in ["", ".", "..", "../evil", "a/b", "rel.part"] {
        assert!(
            validate_release_id(bad_id).is_err(),
            "expected err for {bad_id}"
        );
    }

    // Valid manifest round-trips cleanly.
    write_manifest(&base);
    assert!(read_manifest(&release).is_ok());

    let _ = fs::remove_dir_all(&root);
}
