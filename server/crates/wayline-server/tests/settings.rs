//! The example settings file stays valid and matches the defaults it documents.

use std::path::Path;

use wayline_kit::{ServerSettings, Settings, Shared};
use wayline_server::build_modules;

fn example() -> Settings {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../config/wayline.example.toml");
    Settings::from_path(&path).expect("the example settings are valid")
}

#[test]
fn the_example_matches_the_defaults() {
    assert_eq!(example().server, ServerSettings::default());
}

#[tokio::test]
async fn the_example_passes_the_settings_check() {
    let mut settings = example();
    build_modules(&mut settings, &Shared::new(), true)
        .await
        .expect("no unknown modules");
}

#[tokio::test]
async fn unknown_modules_stop_the_server() {
    let mut settings = Settings::from_toml("[modules.serach]\n").expect("valid file");
    let error = build_modules(&mut settings, &Shared::new(), true)
        .await
        .expect_err("serach is no module");
    assert!(error.to_string().contains("serach"));
}
