//! Whether people find what they mean: real places in cities on several continents, searched for
//! with accents and without, in other scripts, misspelt and half typed.

mod support;

use support::cities::{Asked, Cities, City, Place, ask, read, server};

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

fn place(id: &str, at: [f64; 2], tags: &[(&str, &str)]) -> Place {
    let [lon, lat] = at;
    let tags = tags.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned()));
    Place {
        id: id.to_owned(),
        at,
        bounds: Some([lon - 0.004, lat - 0.0001, lon + 0.004, lat + 0.0001]),
        tags: tags.collect(),
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_street_comes_before_the_shops_named_after_it() {
    let street = |id, lon, lat, name| {
        place(
            id,
            [lon, lat],
            &[("name", name), ("highway", "residential")],
        )
    };
    let shop = |id, lon, name| place(id, [lon, 51.038], &[("name", name), ("shop", "alcohol")]);
    let city = City {
        city: "Calgary".to_owned(),
        at: [-114.07, 51.04],
        places: vec![
            // One street, mapped as three ways.
            street("way/1", -114.09, 51.038, "17 Avenue SW"),
            street("way/2", -114.08, 51.038, "17 Avenue SW"),
            street("way/3", -114.07, 51.038, "17 Avenue SW"),
            street("way/4", -114.06, 51.06, "Centre Street N"),
            shop("node/11", -114.0726, "17th Ave Liquor Boutique"),
            shop("node/12", -114.0791, "Peppino 17th Ave"),
            shop("node/13", -114.0712, "Una Pizza + Wine 17th Ave SW"),
            shop("node/14", -114.0711, "Centre Street Barbers"),
            shop("node/15", -114.0700, "Centre Street Pita"),
            place(
                "node/16",
                [-114.0701, 51.0385],
                &[("name", "Residential School Museum"), ("tourism", "museum")],
            ),
        ],
        searches: Vec::new(),
    };
    let cities = Cities { cities: vec![city] };
    let folder = std::env::temp_dir().join(format!("wayline-streets-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&folder);
    std::fs::create_dir_all(&folder).expect("a test folder");
    let server = server(&cities, &folder).await;
    let found = async |q: &str, typing| {
        let asked = Asked {
            q: q.to_owned(),
            first: Vec::new(),
            at: None,
            typing,
            why: None,
        };
        ask(&server, &cities.cities[0], &asked).await
    };
    for q in [
        "17 ave sw",
        "17 Avenue SW",
        "17th avenue southwest",
        "17 av sw",
    ] {
        let found = found(q, false).await;
        assert_eq!(found[0], "way/2", "{q}: {found:?}");
        // Its other ways aren't results of their own.
        assert!(found[1..].iter().all(|id| id.starts_with("node/")), "{q}");
    }
    assert_eq!(found("17 ave", false).await[0], "way/2");
    assert_eq!(found("17 aven", true).await[0], "way/2");
    assert_eq!(found("centre street", false).await[0], "way/4");
    assert_eq!(found("centre st n", false).await[0], "way/4");
    // The map's words for streets find none.
    assert_eq!(found("residential", false).await, ["node/16"]);
    let _ = std::fs::remove_dir_all(&folder);
}
