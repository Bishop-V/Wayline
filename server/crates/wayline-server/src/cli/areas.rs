//! `wayline data areas`: lists the areas there are, and puts the chosen ones in the settings
//! file without touching the rest of it.

use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    process::ExitCode,
};

use toml_edit::{Array, DocumentMut, Item, Table, value};
use wayline_build::fetch::content_length;
use wayline_kit::{Area, Settings, all_areas, find_area};

use super::{say, show};

/// `wayline data areas`.
#[derive(Debug, clap::Subcommand)]
pub(crate) enum AreasCommand {
    /// Shows every area there is, with `*` beside the ones this server builds.
    List {
        /// As JSON, for another program.
        #[arg(long)]
        json: bool,
        /// Ask how big each province's download is.
        #[arg(long)]
        sizes: bool,
    },
    /// Builds exactly these areas, such as: alberta "british columbia"
    Set(Names),
    /// Adds areas to the ones built.
    Add(Names),
    /// Takes areas out of the ones built.
    Remove(Names),
}

#[derive(Debug, clap::Args)]
pub(crate) struct Names {
    /// Provinces, states, countries or cities, separated by spaces or commas. Quote a name of
    /// two or more words.
    #[arg(required = true, value_name = "AREA")]
    names: Vec<String>,
}

/// Where downloads come from, for their sizes.
const SOURCE: &str = "https://download.geofabrik.de";

/// The name to write in a settings file: the area's own, or with its province when two share it.
fn written(area: &Area) -> String {
    let name = area.name.to_lowercase();
    match (&area.within, find_area(&name)) {
        (Some(within), Err(_)) => format!("{}/{name}", within.to_lowercase()),
        _ => name,
    }
}

/// The areas named by `words`, each of which may hold several separated by commas.
fn named(words: &[String]) -> Result<Vec<&'static Area>, String> {
    words
        .iter()
        .flat_map(|word| word.split(','))
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(find_area)
        .collect()
}

/// The list after `command`, given the one the settings hold.
fn changed(command: &AreasCommand, current: &[String]) -> Result<Vec<String>, String> {
    // A name in the file that is no area stays until it is removed or the list is set anew.
    let canonical = |name: &str| find_area(name).map_or_else(|_| name.to_owned(), written);
    let mut list: Vec<String> = current.iter().map(|name| canonical(name)).collect();
    match command {
        AreasCommand::List { .. } => {}
        AreasCommand::Set(names) => list = named(&names.names)?.into_iter().map(written).collect(),
        AreasCommand::Add(names) => list.extend(named(&names.names)?.into_iter().map(written)),
        AreasCommand::Remove(names) => {
            for area in named(&names.names)? {
                let name = written(area);
                if !list.contains(&name) {
                    return Err(format!("{name} isn't one of the areas built"));
                }
                list.retain(|other| *other != name);
            }
        }
    }
    let mut seen = Vec::new();
    list.retain(|name| {
        let new = !seen.contains(name);
        seen.push(name.clone());
        new
    });
    if list.is_empty() {
        return Err("that leaves no areas; name at least one with `wayline data areas set`".into());
    }
    Ok(list)
}

fn current_areas(document: &DocumentMut) -> Vec<String> {
    document
        .get("data")
        .and_then(|data| data.get("areas"))
        .and_then(Item::as_array)
        .into_iter()
        .flatten()
        .filter_map(|name| name.as_str().map(str::to_owned))
        .collect()
}

/// Puts `areas` in the document, and takes out what can't be set beside them. Gives the keys
/// taken out.
fn put_areas(document: &mut DocumentMut, areas: &[String]) -> Result<Vec<&'static str>, String> {
    let data = document
        .entry("data")
        .or_insert_with(|| Item::Table(Table::new()))
        .as_table_like_mut()
        .ok_or("data in the settings file isn't a section")?;
    let mut removed = Vec::new();
    for key in ["extract", "extract_url"] {
        let set = data
            .get(key)
            .and_then(Item::as_str)
            .is_some_and(|found| !found.is_empty());
        if set {
            data.remove(key);
            removed.push(key);
        }
    }
    let list: Array = areas.iter().map(String::as_str).collect();
    data.insert("areas", value(list));
    Ok(removed)
}

/// The line that does the same in a NixOS configuration.
fn nix_line(areas: &[String]) -> String {
    let names: String = areas.iter().map(|name| format!(" \"{name}\"")).collect();
    format!("services.wayline.settings.data.areas = [{names} ];")
}

/// Each province's download for `areas`, and its size when the server says. Blocking.
fn sizes(paths: Vec<String>) -> BTreeMap<String, Option<u64>> {
    let total = paths.len();
    let spinner = super::ui::Spinner::start_with_detail(
        "Checking download sizes",
        if total > 0 {
            format!("0/{total}")
        } else {
            String::new()
        },
    );
    let (tx, rx) = std::sync::mpsc::channel();
    let worker = std::thread::spawn(move || {
        for (idx, path) in paths.into_iter().enumerate() {
            let size = content_length(&format!("{SOURCE}/{path}-latest.osm.pbf"));
            let _ = tx.send((idx + 1, path, size.ok().flatten()));
        }
    });
    let mut found = BTreeMap::new();
    for (done, path, size) in rx {
        spinner.set_detail(format!("{done}/{total} {path}"));
        found.insert(path, size);
    }
    let _ = worker.join();
    spinner.finish_ok("Checked download sizes", Some(&format!("{total} areas")));
    found
}

fn size_text(size: Option<u64>) -> String {
    size.map_or_else(
        || "size unknown".to_owned(),
        |bytes| format!("{} MB", bytes.div_ceil(1_000_000)),
    )
}

/// What the chosen areas download: each province once, with what it is for.
fn downloads(areas: &[String]) -> String {
    let mut wanted: BTreeMap<String, Vec<&str>> = BTreeMap::new();
    for area in areas.iter().filter_map(|name| find_area(name).ok()) {
        wanted
            .entry(area.path.clone())
            .or_default()
            .push(&area.name);
    }
    let found = sizes(wanted.keys().cloned().collect());
    let mut text = String::from("To download:\n");
    for (path, names) in &wanted {
        let size = size_text(found.get(path).copied().flatten());
        text.push_str(&format!("  {path} ({size}), for {}\n", names.join(", ")));
    }
    let total: Option<u64> = found.values().copied().sum();
    if let Some(total) = total {
        text.push_str(&format!("{} in all.\n", size_text(Some(total))));
    }
    text
}

#[cfg(test)]
fn list(current: &[String], json: bool, with_sizes: bool) -> String {
    list_with_style(current, json, with_sizes, super::ui::Style::plain())
}

fn list_with_style(
    current: &[String],
    json: bool,
    with_sizes: bool,
    style: super::ui::Style,
) -> String {
    let chosen: Vec<&Area> = current
        .iter()
        .filter_map(|name| find_area(name).ok())
        .collect();
    let found = if with_sizes {
        sizes(
            all_areas()
                .iter()
                .filter(|area| area.city.is_none())
                .map(|area| area.path.clone())
                .collect(),
        )
    } else {
        BTreeMap::new()
    };
    let size = |area: &Area| found.get(&area.path).copied().flatten();
    if json {
        let areas: Vec<_> = all_areas()
            .iter()
            .map(|area| {
                serde_json::json!({
                    "name": written(area),
                    "label": area.name,
                    "within": area.within,
                    "download": area.path,
                    "bytes": size(area),
                    "chosen": chosen.contains(&area),
                })
            })
            .collect();
        return format!("{}\n", serde_json::Value::Array(areas));
    }
    let mut text = String::new();
    for area in all_areas() {
        let is_chosen = chosen.contains(&area);
        let mark = if is_chosen {
            style.green("*")
        } else {
            " ".to_owned()
        };
        let indent = if area.within.is_some() { "    " } else { "" };
        let name = written(area);
        let display_name = if is_chosen { style.bold(&name) } else { name };
        let big = if with_sizes && area.within.is_none() {
            let size_label = format!(" ({})", size_text(size(area)));
            style.dim(&size_label)
        } else {
            String::new()
        };
        text.push_str(&format!("{mark} {indent}{display_name}{big}\n"));
    }
    text
}

/// The settings file, and whether NixOS owns it: then it is a link into the store.
fn settings_file(path: Option<&Path>) -> (Option<PathBuf>, bool) {
    let real = path.and_then(|path| fs::canonicalize(path).ok());
    let nix = real
        .as_ref()
        .is_some_and(|real| real.starts_with("/nix/store"));
    (real, nix)
}

fn replace(path: &Path, text: &str) -> std::io::Result<()> {
    let mut part = path.as_os_str().to_owned();
    part.push(".part");
    let part = PathBuf::from(part);
    fs::write(&part, text)?;
    fs::set_permissions(&part, fs::metadata(path)?.permissions())?;
    fs::rename(&part, path)
}

fn write_failure(path: &Path, error: &std::io::Error) -> String {
    let mut message = format!("can't write {}: {error}", path.display());
    if error.kind() == std::io::ErrorKind::PermissionDenied {
        message.push_str(
            "\nRun this as the user who owns that file. With Docker Compose: \
             `docker compose run --rm --no-deps --user \"$(id -u):$(id -g)\" wayline data areas …`",
        );
    }
    message
}

/// Runs `wayline data areas`. It reads the file as text, so it can mend a list that stops the
/// rest of the program from starting.
pub(crate) fn run(path: Option<&Path>, command: &AreasCommand) -> ExitCode {
    let fail = |message: String| {
        say(&message);
        ExitCode::from(2)
    };
    let (real, nix) = settings_file(path);
    let text = match &real {
        Some(real) => match fs::read_to_string(real) {
            Ok(text) => text,
            Err(error) => return fail(format!("can't read {}: {error}", real.display())),
        },
        None => String::new(),
    };
    let mut document: DocumentMut = match text.parse() {
        Ok(document) => document,
        Err(error) => return fail(format!("the settings file isn't valid TOML: {error}")),
    };
    let current = current_areas(&document);
    if let AreasCommand::List { json, sizes } = command {
        show(&list_with_style(
            &current,
            *json,
            *sizes,
            super::ui::Style::stdout(),
        ));
        return ExitCode::SUCCESS;
    }
    let areas = match changed(command, &current) {
        Ok(areas) => areas,
        Err(message) => return fail(message),
    };
    show(&downloads(&areas));
    if nix {
        show(&format!(
            "NixOS writes this server's settings, so set the areas in your configuration and rebuild:\n  {}\n\
             Remove data.extract and data.extract_url there if they are set. Then run `wayline data sync`.\n",
            nix_line(&areas)
        ));
        return ExitCode::SUCCESS;
    }
    let Some(real) = real else {
        return fail("there is no settings file yet; `wayline init` writes one".into());
    };
    let removed = match put_areas(&mut document, &areas) {
        Ok(removed) => removed,
        Err(message) => return fail(message),
    };
    let new = document.to_string();
    let settings = match Settings::from_toml(&new) {
        Ok(settings) => settings,
        Err(error) => return fail(format!("the settings wouldn't be valid: {error}")),
    };
    if let Err(error) = replace(&real, &new) {
        return fail(write_failure(&real, &error));
    }
    let mut done = format!(
        "Set data.areas to {} in {}.\n",
        areas.join(", "),
        real.display()
    );
    for key in removed {
        done.push_str(&format!("Removed data.{key}, which areas replace.\n"));
    }
    if !settings.server.identity.coverage.is_empty() {
        done.push_str(
            "server.identity.coverage is set by hand, so it won't follow the areas. Remove it unless you mean that.\n",
        );
    }
    done.push_str("Next, run `wayline data sync`.\n");
    show(&done);
    ExitCode::SUCCESS
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(words: &[&str]) -> Names {
        Names {
            names: words.iter().map(|word| (*word).to_owned()).collect(),
        }
    }

    #[test]
    fn a_settings_file_it_may_not_write_says_who_can() {
        let denied = std::io::Error::from(std::io::ErrorKind::PermissionDenied);
        let said = super::write_failure(std::path::Path::new("wayline.toml"), &denied);
        assert!(said.contains("--user"), "{said}");
        let full = std::io::Error::from(std::io::ErrorKind::StorageFull);
        let said = super::write_failure(std::path::Path::new("wayline.toml"), &full);
        assert!(!said.contains("--user"), "{said}");
    }

    #[test]
    fn set_add_and_remove_take_names_with_spaces_or_commas() {
        let set = AreasCommand::Set(names(&["Alberta, toronto", "british columbia"]));
        let list = changed(&set, &["yukon".into()]).expect("set");
        assert_eq!(list, ["alberta", "toronto", "british columbia"]);
        let add = AreasCommand::Add(names(&["TORONTO", "yukon"]));
        let list = changed(&add, &list).expect("add");
        assert_eq!(list, ["alberta", "toronto", "british columbia", "yukon"]);
        let remove = AreasCommand::Remove(names(&["yukon,toronto"]));
        let list = changed(&remove, &list).expect("remove");
        assert_eq!(list, ["alberta", "british columbia"]);
        assert!(changed(&remove, &list).is_err());
        let all = AreasCommand::Remove(names(&["alberta", "british columbia"]));
        assert!(
            changed(&all, &list)
                .expect_err("none left")
                .contains("no areas")
        );
    }

    #[test]
    fn set_replaces_a_list_with_a_name_that_is_no_area() {
        let set = AreasCommand::Set(names(&["alberta"]));
        assert_eq!(
            changed(&set, &["albreta".into()]).expect("set"),
            ["alberta"]
        );
    }

    #[test]
    fn the_rest_of_the_file_is_kept_and_the_extract_taken_out() {
        let mut document: DocumentMut = "# mine\n[data]\nfolder = \"/srv/data\" # keep\nextract = \"\"\nextract_url = \"https://example.org/a.osm.pbf\"\n\n[web]\nroot = \"dist\"\n"
            .parse()
            .expect("toml");
        let removed = put_areas(&mut document, &["alberta".into()]).expect("put");
        assert_eq!(removed, ["extract_url"]);
        assert_eq!(
            document.to_string(),
            "# mine\n[data]\nfolder = \"/srv/data\" # keep\nextract = \"\"\nareas = [\"alberta\"]\n\n[web]\nroot = \"dist\"\n"
        );
        assert_eq!(current_areas(&document), ["alberta"]);
    }

    #[test]
    fn a_file_without_a_data_section_gets_one_and_nixos_gets_its_line() {
        let mut document: DocumentMut = "[server]\n".parse().expect("toml");
        put_areas(&mut document, &["alberta".into()]).expect("put");
        assert!(
            document
                .to_string()
                .contains("[data]\nareas = [\"alberta\"]")
        );
        assert_eq!(
            nix_line(&["alberta".into(), "british columbia".into()]),
            "services.wayline.settings.data.areas = [ \"alberta\" \"british columbia\" ];"
        );
    }

    #[test]
    fn the_list_marks_what_is_built_and_json_has_every_area() {
        let current = ["toronto".to_owned()];
        assert!(list(&current, false, false).contains("*     toronto\n"));
        let json: serde_json::Value =
            serde_json::from_str(&list(&current, true, false)).expect("JSON");
        let all = json.as_array().expect("a list");
        assert_eq!(all.len(), all_areas().len());
        assert_eq!(all.iter().filter(|area| area["chosen"] == true).count(), 1);
    }
}
