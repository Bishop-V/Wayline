use std::path::{Path, PathBuf};

use sqlx::{
    SqlitePool,
    sqlite::{SqliteConnectOptions, SqlitePoolOptions},
};

use super::{
    migrations::{MIGRATIONS, SCHEMA_VERSION},
    *,
};

/// A database file of its own for one test, removed when dropped.
struct TempFile(PathBuf);

impl TempFile {
    fn new(name: &str) -> Self {
        let unique = format!(
            "wayline-accounts-{name}-{}-{}.db",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |elapsed| elapsed.as_nanos())
        );
        Self(std::env::temp_dir().join(unique))
    }
}

impl Drop for TempFile {
    fn drop(&mut self) {
        for suffix in ["", "-wal", "-shm"] {
            let mut path = self.0.clone().into_os_string();
            path.push(suffix);
            let _ = std::fs::remove_file(PathBuf::from(path));
        }
    }
}

async fn schema_version(store: &SqliteStore) -> i64 {
    sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(&store.pool)
        .await
        .expect("the schema version")
}

async fn raw(path: &Path) -> SqlitePool {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true);
    SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .expect("a raw connection")
}

#[test]
fn steps_are_numbered_in_order_and_record_their_number() {
    for (index, migration) in MIGRATIONS.iter().enumerate() {
        assert_eq!(migration.version, i64::try_from(index).unwrap_or(-1) + 1);
        assert_eq!(
            migration.record,
            format!("PRAGMA user_version = {}", migration.version)
        );
    }
    assert_eq!(
        MIGRATIONS.last().map(|migration| migration.version),
        Some(SCHEMA_VERSION)
    );
}

#[tokio::test]
async fn a_new_database_gets_the_latest_schema() {
    let store = SqliteStore::in_memory().await.expect("a store");
    assert_eq!(schema_version(&store).await, SCHEMA_VERSION);
}

#[tokio::test]
async fn a_file_from_the_node_service_is_brought_up_to_date_and_kept() {
    let file = TempFile::new("node");
    let pool = raw(&file.0).await;
    for statement in MIGRATIONS[0].statements {
        sqlx::query(*statement)
            .execute(&pool)
            .await
            .expect("the old tables");
    }
    sqlx::query("INSERT INTO accounts (username, password, created_at) VALUES ('ada', 'x', 1)")
        .execute(&pool)
        .await
        .expect("an account");
    pool.close().await;

    let store = SqliteStore::open(&file.0).await.expect("opens");
    assert_eq!(schema_version(&store).await, SCHEMA_VERSION);
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM accounts")
        .fetch_one(&store.pool)
        .await
        .expect("a count");
    assert_eq!(count, 1);
    store.pool.close().await;

    // Opening it again changes nothing.
    let again = SqliteStore::open(&file.0).await.expect("opens again");
    assert_eq!(schema_version(&again).await, SCHEMA_VERSION);
    again.pool.close().await;
}

#[tokio::test]
async fn pictures_follow_the_choice_and_the_openstreetmap_link() {
    let store = SqliteStore::in_memory().await.expect("a store");
    let id = store.create("ada", "hash", 1).await.expect("an account");
    let state = |store: &SqliteStore| {
        let store = store.clone();
        async move {
            let account = store.account(id).await.expect("read").expect("found");
            let image = store
                .picture_image(id)
                .await
                .expect("read")
                .map(|(image, _)| image);
            (account.picture, image)
        }
    };
    assert!(
        !store
            .set_picture(id, Picture::Osm, b"osm", 2)
            .await
            .expect("set")
    );
    assert_eq!(state(&store).await, (Picture::Letter, None));

    let first = OsmLink {
        id: 1,
        name: String::from("One"),
    };
    store.link_osm(id, &first, 2).await.expect("linked");
    assert!(
        store
            .set_picture(id, Picture::Osm, b"osm", 3)
            .await
            .expect("set")
    );
    assert_eq!(state(&store).await, (Picture::Osm, Some(b"osm".to_vec())));
    assert_eq!(
        store
            .account(id)
            .await
            .expect("read")
            .expect("found")
            .picture_at,
        Some(3)
    );

    // A link removed without clearing the choice, as the Node service does it.
    sqlx::query("DELETE FROM osm_links WHERE account_id = ?")
        .bind(id)
        .execute(&store.pool)
        .await
        .expect("unlinked");
    let second = OsmLink {
        id: 2,
        name: String::from("Two"),
    };
    store.link_osm(id, &second, 4).await.expect("linked again");
    assert_eq!(state(&store).await, (Picture::Letter, None));

    // An upload stays through unlinking and linking.
    assert!(
        store
            .set_picture(id, Picture::Upload, b"mine", 5)
            .await
            .expect("set")
    );
    store.unlink_osm(id).await.expect("unlinked");
    store.link_osm(id, &first, 6).await.expect("linked");
    assert_eq!(
        state(&store).await,
        (Picture::Upload, Some(b"mine".to_vec()))
    );

    // The OpenStreetMap picture goes with the link; the letter keeps no image.
    assert!(
        store
            .set_picture(id, Picture::Osm, b"osm", 7)
            .await
            .expect("set")
    );
    store.unlink_osm(id).await.expect("unlinked");
    assert_eq!(state(&store).await, (Picture::Letter, None));
    assert!(
        store
            .set_picture(id, Picture::Upload, b"mine", 8)
            .await
            .expect("set")
    );
    assert!(
        store
            .set_picture(id, Picture::Letter, b"", 9)
            .await
            .expect("set")
    );
    assert_eq!(state(&store).await, (Picture::Letter, None));

    // Deleting the account deletes its picture.
    assert!(
        store
            .set_picture(id, Picture::Upload, b"mine", 10)
            .await
            .expect("set")
    );
    store.delete(id).await.expect("deleted");
    let left: i64 = sqlx::query_scalar("SELECT count(*) FROM account_pictures")
        .fetch_one(&store.pool)
        .await
        .expect("a count");
    assert_eq!(left, 0);
}

#[tokio::test]
async fn an_account_keeps_its_first_review_key_and_nobody_else_can_claim_it() {
    let store = SqliteStore::in_memory().await.expect("a store");
    let ada = store.create("ada", "hash", 1).await.expect("an account");
    let bo = store.create("bo", "hash", 1).await.expect("an account");
    assert!(store.review_keys(ada).await.expect("read").is_empty());

    assert!(
        store
            .add_review_key(ada, "pem-1", "jwk-1", 2)
            .await
            .expect("add")
    );
    // A second device's first review: the first key stays the one that signs.
    assert!(
        store
            .add_review_key(ada, "pem-2", "jwk-2", 3)
            .await
            .expect("add")
    );
    let keys = store.review_keys(ada).await.expect("read");
    assert_eq!(keys.len(), 1);
    assert_eq!(
        keys[0],
        StoredReviewKey {
            public_key: String::from("pem-1"),
            private_jwk: String::from("jwk-1"),
            current: true,
            added_at: 2,
        }
    );

    // Another account can't take a reviewer this one holds.
    assert!(
        !store
            .add_review_key(bo, "pem-1", "jwk-1", 4)
            .await
            .expect("add")
    );
    assert!(store.review_keys(bo).await.expect("read").is_empty());

    // Swapping keeps the old one, which can come back later.
    assert!(
        store
            .use_review_key(ada, "pem-3", "jwk-3", 6)
            .await
            .expect("use")
    );
    let keys = store.review_keys(ada).await.expect("read");
    let shown: Vec<(&str, bool)> = keys
        .iter()
        .map(|key| (key.public_key.as_str(), key.current))
        .collect();
    assert_eq!(shown, [("pem-3", true), ("pem-1", false)]);
    assert!(
        !store
            .use_review_key(bo, "pem-3", "jwk-3", 7)
            .await
            .expect("use")
    );
    assert!(
        store
            .use_review_key(ada, "pem-1", "jwk-1", 8)
            .await
            .expect("use")
    );
    assert_eq!(
        store.review_keys(ada).await.expect("read")[0].public_key,
        "pem-1"
    );
    store.retire_review_key(ada).await.expect("retired");
    assert!(
        store
            .review_keys(ada)
            .await
            .expect("read")
            .iter()
            .all(|key| !key.current)
    );

    // A picture shows with reviews only under the account's current key.
    let keys = |list: &[&str]| list.iter().map(|key| (*key).to_owned()).collect::<Vec<_>>();
    assert!(
        store
            .use_review_key(ada, "pem-1", "jwk-1", 9)
            .await
            .expect("use")
    );
    assert!(
        store
            .reviewer_pictures(&keys(&["pem-1"]))
            .await
            .expect("read")
            .is_empty()
    );
    assert!(
        store
            .set_picture(ada, Picture::Upload, b"png", 10)
            .await
            .expect("set")
    );
    assert_eq!(
        store
            .reviewer_pictures(&keys(&["pem-1", "pem-3", "other"]))
            .await
            .expect("read"),
        [(String::from("pem-1"), 10)]
    );
    assert_eq!(
        store.reviewer_picture("pem-1").await.expect("read"),
        Some((b"png".to_vec(), 10))
    );
    assert_eq!(store.reviewer_picture("pem-3").await.expect("read"), None);
    store.retire_review_key(ada).await.expect("retired");
    assert_eq!(store.reviewer_picture("pem-1").await.expect("read"), None);

    // Deleting the account deletes its keys.
    store.delete(ada).await.expect("deleted");
    assert!(store.review_keys(ada).await.expect("read").is_empty());
    assert!(
        store
            .add_review_key(bo, "pem-1", "jwk-1", 5)
            .await
            .expect("add")
    );
}

#[tokio::test]
async fn a_file_from_a_newer_program_is_refused() {
    let file = TempFile::new("newer");
    let pool = raw(&file.0).await;
    sqlx::query("PRAGMA user_version = 999")
        .execute(&pool)
        .await
        .expect("a newer version");
    pool.close().await;

    let error = SqliteStore::open(&file.0)
        .await
        .expect_err("a newer file is refused");
    assert!(error.to_string().contains("newer wayline"), "{error}");
}
