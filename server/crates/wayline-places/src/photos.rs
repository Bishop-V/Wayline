//! `GET /places/{id}/photos`: photos of a place from Wikimedia Commons.
//!
//! A place's photos are found through its links: its Wikidata item's main image (P18) and
//! Commons category (P373), files on Commons that say they depict the item, and the place's own
//! `wikimedia_commons` tag. Only freely licensed photos that credit their author (or need no
//! credit) are kept, the same rule the web app's photo import uses. Lists are kept for a while,
//! so a busy place page asks Wikimedia once, not once per visitor. Nothing of the visitor's is
//! passed on.

use std::{sync::Arc, time::Duration};

use serde::Deserialize;
use serde_json::Value;
use wayline_kit::{Cache, FAILURE_MEMORY, Upstream, UpstreamError};
use wayline_model::PlacePhoto;

/// The most photos in one list.
pub(crate) const MOST_PHOTOS: usize = 24;

/// How long a list is kept: new uploads show up within this.
const FRESH_FOR: Duration = Duration::from_secs(6 * 3_600);

/// How long an empty list is kept, since a photo may be added soon after a place gets its
/// link.
const EMPTY_FRESH_FOR: Duration = Duration::from_secs(3_600);

/// How long a list is kept when some of its lookups failed, so it is soon asked for again.
const PARTIAL_FRESH_FOR: Duration = Duration::from_secs(300);

/// The width asked for, in pixels, enough for a place page on a large phone.
const WIDTH: &str = "960";

/// How many files each category or depicts search may add.
const PER_SEARCH: &str = "12";

/// The same for a named area, whose files include many that aren't photos, so the list still
/// fills once those are left out.
const PER_AREA_SEARCH: &str = "40";

/// Kinds that are areas with a name, not places to visit: the web app's `isNamedArea`.
const AREA_KINDS: &[&str] = &[
    "country",
    "region",
    "state",
    "province",
    "county",
    "macroregion",
    "district",
    "borough",
    "island",
    "islet",
    "city",
    "town",
    "village",
    "hamlet",
    "locality",
    "suburb",
    "neighbourhood",
    "quarter",
    "macrohood",
    "administrative",
    "aboriginal_lands",
];

/// Words in a file's name that say it isn't a photo of an area, even as a JPEG.
const NOT_PHOTO_WORDS: &[&str] = &[
    "chart", "charts", "diagram", "diagrams", "graph", "map", "maps", "locator", "flag", "flags",
    "logo", "logos", "emblem",
];

/// The metadata fields read for each file.
const METADATA: &str = "LicenseShortName|LicenseUrl|Artist|Attribution|DateTimeOriginal";

/// The Wikimedia services the module asks.
pub(crate) struct Photos {
    wikidata: Upstream,
    commons: Upstream,
    wikidata_url: String,
    commons_url: String,
    cache: Cache<String, Arc<Vec<PlacePhoto>>, UpstreamError>,
}

/// What a place offers to find its photos by.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub(crate) struct Links {
    /// Its Wikidata item, such as `Q42`.
    pub(crate) wikidata: Option<String>,
    /// Commons files named by its `wikimedia_commons` tag, as `File:...` titles.
    pub(crate) files: Vec<String>,
    /// A Commons category named by its `wikimedia_commons` tag, without `Category:`.
    pub(crate) category: Option<String>,
    /// Whether the place is a named area, which shows photographs only.
    pub(crate) area: bool,
}

impl Links {
    /// The links a place's Wikidata item and tags give. Anything that isn't a valid item id or
    /// Commons title is left out.
    pub(crate) fn of(wikidata: Option<&str>, commons_tag: Option<&str>) -> Self {
        let mut links = Self {
            wikidata: wikidata
                .map(str::trim)
                .filter(|id| is_item(id))
                .map(str::to_owned),
            ..Self::default()
        };
        for value in commons_tag.unwrap_or_default().split(';') {
            let value = value.trim();
            if let Some(name) = strip_prefix_ignore_case(value, "File:") {
                if let Some(title) = clean_title(name) {
                    links.files.push(format!("File:{title}"));
                }
            } else if let Some(name) = strip_prefix_ignore_case(value, "Category:") {
                links.category = links.category.or_else(|| clean_title(name));
            }
        }
        links
    }

    /// Marks the links as a named area's when `kind` is one.
    pub(crate) fn for_kind(mut self, kind: &str) -> Self {
        self.area = AREA_KINDS.contains(&kind);
        self
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.wikidata.is_none() && self.files.is_empty() && self.category.is_none()
    }
}

fn strip_prefix_ignore_case<'a>(value: &'a str, prefix: &str) -> Option<&'a str> {
    let head = value.get(..prefix.len())?;
    head.eq_ignore_ascii_case(prefix)
        .then(|| &value[prefix.len()..])
}

/// A Wikidata item id: `Q` and a number without leading zeros.
fn is_item(id: &str) -> bool {
    let Some(number) = id.strip_prefix('Q') else {
        return false;
    };
    !number.is_empty()
        && !number.starts_with('0')
        && number.len() <= 12
        && number.bytes().all(|byte| byte.is_ascii_digit())
}

/// A Commons page name with underscores as spaces, or `None` if it can't be a title.
fn clean_title(name: &str) -> Option<String> {
    let name = name.replace('_', " ");
    let name = name.trim();
    let bad = |character: char| "#<>[]|{}".contains(character) || character.is_control();
    (!name.is_empty() && name.len() <= 240 && !name.contains(bad)).then(|| name.to_owned())
}

impl Photos {
    pub(crate) fn new(
        wikidata: Upstream,
        commons: Upstream,
        wikidata_url: String,
        commons_url: String,
        cache_entries: usize,
    ) -> Self {
        Self {
            wikidata,
            commons,
            wikidata_url,
            commons_url,
            cache: Cache::new(cache_entries).remember_failures(FAILURE_MEMORY),
        }
    }

    /// The photos of the place `id`, from its links. Fails only when every request failed.
    pub(crate) async fn of(
        &self,
        id: &str,
        links: &Links,
    ) -> Result<Arc<Vec<PlacePhoto>>, UpstreamError> {
        if let Some((photos, _)) = self.cache.get(&id.to_owned()) {
            return Ok(photos);
        }
        if links.is_empty() {
            return Ok(Arc::new(Vec::new()));
        }
        // Visitors opening the same place at once share one lookup.
        self.cache
            .get_or_fetch(id.to_owned(), || self.lookup(links))
            .await
            .map(|(photos, _)| photos)
    }

    /// Looks the photos up, with how long to keep them.
    async fn lookup(
        &self,
        links: &Links,
    ) -> Result<(Arc<Vec<PlacePhoto>>, Duration), UpstreamError> {
        let mut files = links.files.clone();
        let mut category = links.category.clone();
        let mut failure = None;
        let mut succeeded = 0;
        if let Some(item) = &links.wikidata {
            match self.item_links(item).await {
                Ok((item_files, item_category)) => {
                    succeeded += 1;
                    // The item's main image leads, then the place's own tag.
                    files.splice(0..0, item_files);
                    category = item_category.or(category);
                }
                Err(error) => failure = Some(error),
            }
        }

        let mut found: Vec<PlacePhoto> = Vec::new();
        let per_search = if links.area {
            PER_AREA_SEARCH
        } else {
            PER_SEARCH
        };
        let mut searches: Vec<Vec<(&str, String)>> = Vec::new();
        if !files.is_empty() {
            files.dedup();
            files.truncate(40);
            searches.push(vec![("titles", files.join("|"))]);
        }
        if let Some(category) = &category {
            searches.push(vec![
                ("generator", "categorymembers".to_owned()),
                ("gcmtitle", format!("Category:{category}")),
                ("gcmtype", "file".to_owned()),
                ("gcmsort", "timestamp".to_owned()),
                ("gcmdir", "desc".to_owned()),
                ("gcmlimit", per_search.to_owned()),
            ]);
        }
        if let Some(item) = &links.wikidata {
            searches.push(vec![
                ("generator", "search".to_owned()),
                ("gsrsearch", format!("haswbstatement:P180={item}")),
                ("gsrnamespace", "6".to_owned()),
                ("gsrlimit", per_search.to_owned()),
            ]);
        }
        for search in &searches {
            match self.files(search, links.area).await {
                Ok(photos) => {
                    succeeded += 1;
                    for photo in photos {
                        let key = page_key(&photo.page);
                        if !found.iter().any(|known| page_key(&known.page) == key) {
                            found.push(photo);
                        }
                    }
                }
                Err(error) => failure = Some(error),
            }
        }
        let fresh_for = match failure {
            // Nothing came back at all: say the service is unavailable, and keep nothing.
            Some(error) if succeeded == 0 => return Err(error),
            Some(error) => {
                tracing::warn!(error = %error, "some Wikimedia photo lookups failed");
                PARTIAL_FRESH_FOR
            }
            None if found.is_empty() => EMPTY_FRESH_FOR,
            None => FRESH_FOR,
        };
        found.truncate(MOST_PHOTOS);
        Ok((Arc::new(found), fresh_for))
    }

    /// The main images and Commons category a Wikidata item names.
    async fn item_links(&self, item: &str) -> Result<(Vec<String>, Option<String>), UpstreamError> {
        let response = self
            .wikidata
            .get(&self.wikidata_url)
            .query(&[
                ("action", "wbgetentities"),
                ("ids", item),
                ("props", "claims"),
                ("format", "json"),
            ])
            .send()
            .await?
            .ok()?;
        let body: Value = response.json()?;
        let claims = &body["entities"][item]["claims"];
        let values = |property: &str| -> Vec<String> {
            claims[property]
                .as_array()
                .map(|claims| {
                    claims
                        .iter()
                        .filter_map(|claim| claim["mainsnak"]["datavalue"]["value"].as_str())
                        .filter_map(clean_title)
                        .collect()
                })
                .unwrap_or_default()
        };
        let files = values("P18")
            .into_iter()
            .map(|name| format!("File:{name}"))
            .collect();
        Ok((files, values("P373").into_iter().next()))
    }

    /// The freely licensed photos among the files one Commons query finds.
    async fn files(
        &self,
        search: &[(&str, String)],
        area: bool,
    ) -> Result<Vec<PlacePhoto>, UpstreamError> {
        let mut query: Vec<(&str, &str)> = vec![
            ("action", "query"),
            ("format", "json"),
            ("formatversion", "2"),
            ("prop", "imageinfo"),
            ("iiprop", "url|extmetadata"),
            ("iiurlwidth", WIDTH),
            ("iiextmetadatafilter", METADATA),
            ("iiextmetadatalanguage", "en"),
        ];
        query.extend(search.iter().map(|(key, value)| (*key, value.as_str())));
        let response = self
            .commons
            .get(&self.commons_url)
            .query(&query)
            .send()
            .await?
            .ok()?;
        let answer: QueryAnswer = response.json()?;
        let mut pages = answer.query.map(|query| query.pages).unwrap_or_default();
        // A search gives its order in `index`; other queries come back in page order.
        pages.sort_by_key(|page| page.index.unwrap_or(i64::MAX));
        Ok(pages
            .into_iter()
            .filter(|page| {
                if area {
                    is_area_photo(&page.title)
                } else {
                    is_photo_file(&page.title)
                }
            })
            .filter_map(|page| page.imageinfo.into_iter().next())
            .filter_map(photo)
            .collect())
    }
}

#[derive(Deserialize)]
struct QueryAnswer {
    query: Option<QueryPages>,
}

#[derive(Deserialize)]
struct QueryPages {
    #[serde(default)]
    pages: Vec<Page>,
}

#[derive(Deserialize)]
struct Page {
    #[serde(default)]
    title: String,
    index: Option<i64>,
    #[serde(default)]
    imageinfo: Vec<ImageInfo>,
}

#[derive(Deserialize)]
struct ImageInfo {
    thumburl: Option<String>,
    descriptionurl: Option<String>,
    #[serde(default)]
    extmetadata: Value,
}

fn is_photo_file(title: &str) -> bool {
    let lower = title.to_ascii_lowercase();
    [".jpg", ".jpeg", ".png", ".webp"]
        .iter()
        .any(|extension| lower.ends_with(extension))
}

/// Whether a file can stand for a named area: a JPEG that isn't named as a chart, map, flag
/// or the like. Charts and diagrams are mostly PNG, so this keeps photographs.
fn is_area_photo(title: &str) -> bool {
    let lower = title.to_lowercase();
    let words: Vec<&str> = lower
        .split(|character: char| !character.is_alphanumeric())
        .collect();
    (lower.ends_with(".jpg") || lower.ends_with(".jpeg"))
        && !words.iter().any(|word| NOT_PHOTO_WORDS.contains(word))
        && !words
            .windows(3)
            .any(|three| three == ["coat", "of", "arms"])
}

/// A Commons page address compared by its title, since the same file can be written with
/// different escapes.
fn page_key(page: &str) -> String {
    page.rsplit("/wiki/")
        .next()
        .unwrap_or(page)
        .replace('_', " ")
        .to_lowercase()
}

/// The photo, if it is under a licence that lets anyone show it and names its author where the
/// licence asks for one, and both addresses are Wikimedia's own.
fn photo(info: ImageInfo) -> Option<PlacePhoto> {
    let metadata = &info.extmetadata;
    let field = |name: &str| plain_text(metadata[name]["value"].as_str().unwrap_or_default());
    let license = field("LicenseShortName");
    let free = ["CC0", "CC BY ", "CC BY-SA ", "Public domain", "PDM"]
        .iter()
        .any(|prefix| {
            license
                .get(..prefix.len())
                .is_some_and(|head| head.eq_ignore_ascii_case(prefix))
        });
    if !free {
        return None;
    }
    let author = Some(field("Attribution"))
        .filter(|author| !author.is_empty())
        .or_else(|| Some(field("Artist")).filter(|author| !author.is_empty()));
    if license
        .get(..5)
        .is_some_and(|head| head.eq_ignore_ascii_case("CC BY"))
        && author.is_none()
    {
        return None;
    }
    let url = info.thumburl?;
    if !(url.starts_with("https://upload.wikimedia.org/")
        || url.starts_with("https://thumb.wikimedia.org/"))
    {
        return None;
    }
    let page = info.descriptionurl?;
    if !page.starts_with("https://commons.wikimedia.org/wiki/") {
        return None;
    }
    let license_url = Some(field("LicenseUrl"))
        .filter(|address| address.starts_with("https://creativecommons.org/"));
    Some(PlacePhoto {
        url,
        page,
        author,
        license,
        license_url,
        taken: taken(&field("DateTimeOriginal")),
    })
}

/// Text from a Commons metadata field, which may hold HTML: tags removed, the common entities
/// read, and spaces collapsed.
fn plain_text(html: &str) -> String {
    let mut text = String::with_capacity(html.len());
    let mut in_tag = false;
    for character in html.chars() {
        match character {
            '<' => in_tag = true,
            '>' if in_tag => in_tag = false,
            _ if !in_tag => text.push(character),
            _ => {}
        }
    }
    let text = text
        .replace("&nbsp;", " ")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&");
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// `YYYY`, `YYYY-MM` or `YYYY-MM-DD` from the start of a Commons date, when it is a real date.
fn taken(value: &str) -> Option<String> {
    let digits = |text: &str| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
    let head: String = value.chars().take(10).collect();
    let rest = value.get(head.len()..).unwrap_or_default();
    if !(rest.is_empty() || rest.starts_with(['T', ' '])) && head.len() == 10 {
        return None;
    }
    let parts: Vec<&str> = head.split(['-', ':']).collect();
    let year = parts
        .first()
        .filter(|year| year.len() == 4 && digits(year))?;
    let month = parts
        .get(1)
        .filter(|month| month.len() == 2 && digits(month))
        .and_then(|month| month.parse::<u32>().ok())
        .filter(|month| (1..=12).contains(month));
    let day = parts
        .get(2)
        .filter(|day| day.len() == 2 && digits(day))
        .and_then(|day| day.parse::<u32>().ok());
    let year_number = year.parse::<i32>().ok()?;
    match (month, day) {
        (Some(month), Some(day)) => chrono::NaiveDate::from_ymd_opt(year_number, month, day)
            .map(|date| date.format("%Y-%m-%d").to_string()),
        (Some(month), None) => Some(format!("{year}-{month:02}")),
        _ if parts.len() == 1 => Some((*year).to_owned()),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{ImageInfo, Links, page_key, photo, plain_text, taken};

    fn info(license: &str, artist: &str) -> ImageInfo {
        ImageInfo {
            thumburl: Some("https://upload.wikimedia.org/a/960px-Cafe.jpg".to_owned()),
            descriptionurl: Some("https://commons.wikimedia.org/wiki/File:Cafe.jpg".to_owned()),
            extmetadata: json!({
                "LicenseShortName": { "value": license },
                "LicenseUrl": { "value": "https://creativecommons.org/licenses/by-sa/4.0" },
                "Artist": { "value": artist },
                "DateTimeOriginal": { "value": "2024-05-06 10:11:12" },
            }),
        }
    }

    #[test]
    fn keeps_free_photos_that_credit_their_author() {
        let kept = photo(info("CC BY-SA 4.0", "<a href=\"//x\">Ana&nbsp;Silva</a>")).expect("kept");
        assert_eq!(kept.author.as_deref(), Some("Ana Silva"));
        assert_eq!(kept.taken.as_deref(), Some("2024-05-06"));
        assert_eq!(
            kept.license_url.as_deref(),
            Some("https://creativecommons.org/licenses/by-sa/4.0")
        );
        assert!(
            photo(info("CC BY-SA 4.0", "")).is_none(),
            "CC BY needs a credit"
        );
        assert!(photo(info("CC0", "")).is_some(), "CC0 needs none");
        assert!(photo(info("Fair use", "Someone")).is_none(), "not free");
        let mut elsewhere = info("CC0", "");
        elsewhere.thumburl = Some("https://example.org/a.jpg".to_owned());
        assert!(
            photo(elsewhere).is_none(),
            "only Wikimedia's own image host"
        );
    }

    #[test]
    fn reads_links_from_the_item_and_the_commons_tag() {
        let links = Links::of(
            Some("Q123"),
            Some("File:Cafe_front.jpg;Category:Cafe Estrela"),
        );
        assert_eq!(links.wikidata.as_deref(), Some("Q123"));
        assert_eq!(links.files, ["File:Cafe front.jpg"]);
        assert_eq!(links.category.as_deref(), Some("Cafe Estrela"));
        assert!(Links::of(Some("Q0123"), Some("https://example.org")).is_empty());
        assert!(Links::of(Some("Q1"), Some("File:[bad]")).files.is_empty());
    }

    #[test]
    fn reads_dates_and_text_the_way_commons_writes_them() {
        assert_eq!(taken("2019:07:01 08:00:00").as_deref(), Some("2019-07-01"));
        assert_eq!(taken("1998-04").as_deref(), Some("1998-04"));
        assert_eq!(taken("1932").as_deref(), Some("1932"));
        assert_eq!(taken("2019-02-30"), None);
        assert_eq!(taken("circa 1900"), None);
        assert_eq!(
            plain_text("A &amp; B <i>(own work)</i>"),
            "A & B (own work)"
        );
        assert_eq!(
            page_key("https://commons.wikimedia.org/wiki/File:Caf%C3%A9_X.jpg"),
            page_key("https://commons.wikimedia.org/wiki/File:Caf%C3%A9 X.jpg"),
        );
    }
}
