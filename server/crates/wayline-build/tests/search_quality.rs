//! Whether people find what they mean: real places in cities on several continents, searched for
//! with accents and without, in other scripts, misspelt and half typed.

mod support;

use support::cities::{ask, read, server};

#[tokio::test(flavor = "multi_thread")]
async fn searches_in_several_countries_find_the_right_place_first() {
    let cities = read();
    let folder =
        std::env::temp_dir().join(format!("wayline-search-quality-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&folder);
    std::fs::create_dir_all(&folder).expect("a test folder");
    let server = server(&cities, &folder).await;
    let mut wrong = Vec::new();
    for city in &cities.cities {
        for asked in &city.searches {
            let found = ask(&server, city, asked).await;
            if !found.starts_with(&asked.first) {
                wrong.push(format!(
                    "{}, “{}”{}: expected {:?}, found {found:?}",
                    city.city,
                    asked.q,
                    asked
                        .why
                        .as_ref()
                        .map(|why| format!(" ({why})"))
                        .unwrap_or_default(),
                    asked.first,
                ));
            }
        }
    }
    let _ = std::fs::remove_dir_all(&folder);
    assert!(wrong.is_empty(), "\n{}", wrong.join("\n"));
}
