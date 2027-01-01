//! `wayline init`: writes a short settings file for a new server.

use std::{
    fs::OpenOptions,
    io::{BufRead, IsTerminal, Write},
    net::SocketAddr,
    path::{Path, PathBuf},
    process::ExitCode,
};

use wayline_kit::{DataSettings, Settings, Validate, WebSettings, find_area};

use super::{say, show};

/// Options for `wayline init`. Anything not given is asked for at a terminal, and otherwise
/// left at its default.
#[derive(Debug, clap::Args)]
pub(crate) struct InitArgs {
    /// Where to write the settings.
    #[arg(long, short, default_value = "wayline.toml", value_name = "PATH")]
    output: PathBuf,
    /// Replace the file if it exists.
    #[arg(long)]
    force: bool,
    /// The server's id: the domain it is reached at, like maps.example.org.
    #[arg(long)]
    id: Option<String>,
    /// The name people see as the source of answers.
    #[arg(long)]
    name: Option<String>,
    /// Who runs the server.
    #[arg(long)]
    operator: Option<String>,
    /// An email address or web page to reach the operator.
    #[arg(long)]
    contact: Option<String>,
    /// "region" answers everything for its area; "overlay" adds to the map in a small area.
    #[arg(long, value_parser = ["region", "overlay"])]
    kind: Option<String>,
    /// The area the server has data for, as a box: west,south,east,north in degrees.
    #[arg(long, value_name = "WEST,SOUTH,EAST,NORTH", allow_hyphen_values = true)]
    coverage_bbox: Option<String>,
    /// Where the API listens. Keep the default, 127.0.0.1:8100, behind a proxy on the same
    /// machine, including the compose setup.
    #[arg(long)]
    listen: Option<SocketAddr>,
    /// Where `wayline data sync` writes its data.
    #[arg(long)]
    data_folder: Option<String>,
    /// Provinces, states, countries or cities to build, separated by commas, such as
    /// "alberta,vermont". `wayline data areas list` shows them.
    #[arg(long, conflicts_with = "extract")]
    areas: Option<String>,
    /// A local .osm.pbf file or an https:// address to a map extract.
    #[arg(long)]
    extract: Option<String>,
    /// The folder containing the built web app.
    #[arg(long)]
    web_root: Option<String>,
    /// The path under which to serve the web app.
    #[arg(long)]
    web_base_path: Option<String>,
    /// Ask nothing, and use the defaults for anything not given.
    #[arg(long, short)]
    yes: bool,
}

/// What goes into a new settings file.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Answers {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) operator: String,
    pub(crate) contact: String,
    pub(crate) kind: String,
    pub(crate) coverage: Option<[f64; 4]>,
    pub(crate) listen: SocketAddr,
    pub(crate) data_folder: String,
    pub(crate) areas: Vec<String>,
    pub(crate) extract: String,
    pub(crate) extract_url: String,
    pub(crate) web_root: String,
    pub(crate) web_base_path: String,
}

impl Default for Answers {
    fn default() -> Self {
        let defaults = Settings::default().server;
        Self {
            id: defaults.identity.id,
            name: defaults.identity.name,
            operator: String::new(),
            contact: String::new(),
            kind: "region".to_owned(),
            coverage: None,
            listen: defaults.listen,
            data_folder: "/var/lib/wayline/data".to_owned(),
            areas: Vec::new(),
            extract: String::new(),
            extract_url: String::new(),
            web_root: String::new(),
            web_base_path: "/".to_owned(),
        }
    }
}

impl Answers {
    /// Whether `wayline data sync` has something to build the map data from.
    fn has_data_source(&self) -> bool {
        !self.areas.is_empty() || !self.extract.is_empty() || !self.extract_url.is_empty()
    }
}

/// What to do once the settings are written.
fn next_steps(output: &Path, answers: &Answers) -> String {
    // The other commands find these two by themselves.
    let config = if output == Path::new("wayline.toml")
        || output == Path::new("/etc/wayline/wayline.toml")
    {
        String::new()
    } else {
        format!(" --config {}", output.display())
    };
    let data = if answers.has_data_source() {
        format!("  `wayline data sync{config}` builds the map data\n")
    } else {
        format!(
            "  give `areas` or `extract` under [data], switch the modules on, then run \
             `wayline data sync{config}`; until then there is no search or places\n"
        )
    };
    format!(
        "Wrote {}.\nNext:\n{data}  `wayline serve{config}` starts the server\n  \
         `wayline doctor{config}` says what to fix before going public\n",
        output.display()
    )
}

pub(crate) fn run(args: &InitArgs) -> ExitCode {
    if args.output.exists() && !args.force {
        say(&format!(
            "{} already exists; use --force to replace it",
            args.output.display()
        ));
        return ExitCode::from(2);
    }
    let ask = !args.yes && std::io::stdin().is_terminal();
    if ask {
        super::ui::header("init", Some("configure a new Wayline server"));
    }
    let answers = match gather(args, ask) {
        Ok(answers) => answers,
        Err(message) => {
            say(&message);
            return ExitCode::from(2);
        }
    };
    let text = render(&answers);
    if let Err(error) = Settings::from_toml(&text) {
        say(&error.to_string());
        return ExitCode::from(2);
    }
    let written = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .create_new(!args.force)
        .open(&args.output)
        .and_then(|mut file| file.write_all(text.as_bytes()));
    if let Err(error) = written {
        say(&format!("can't write {}: {error}", args.output.display()));
        return ExitCode::FAILURE;
    }
    let stderr_style = super::ui::Style::stderr();
    let stdout_style = super::ui::Style::stdout();
    if stdout_style.color {
        super::ui::ok(&format!(
            "Wrote {}",
            stderr_style.bold(&args.output.display().to_string())
        ));
        let steps = next_steps(&args.output, &answers);
        let rest = steps.lines().skip(1).collect::<Vec<_>>().join("\n");
        if !rest.is_empty() {
            show(&format!("{rest}\n"));
        }
    } else {
        show(&next_steps(&args.output, &answers));
    }
    ExitCode::SUCCESS
}

/// Takes each answer from the options, asks for what is missing when `ask` is true, and
/// otherwise uses the default.
fn gather(args: &InitArgs, ask: bool) -> Result<Answers, String> {
    let defaults = Answers::default();
    let mut answers = Answers {
        id: args.id.clone().unwrap_or(defaults.id.clone()),
        name: args.name.clone().unwrap_or(defaults.name.clone()),
        operator: args.operator.clone().unwrap_or_default(),
        contact: args.contact.clone().unwrap_or_default(),
        kind: args.kind.clone().unwrap_or(defaults.kind.clone()),
        coverage: args.coverage_bbox.as_deref().map(parse_bbox).transpose()?,
        listen: args.listen.unwrap_or(defaults.listen),
        data_folder: args
            .data_folder
            .clone()
            .unwrap_or_else(|| defaults.data_folder.clone()),
        areas: args.areas.as_deref().map(split_areas).unwrap_or_default(),
        extract: String::new(),
        extract_url: String::new(),
        web_root: args.web_root.clone().unwrap_or_default(),
        web_base_path: args
            .web_base_path
            .clone()
            .unwrap_or_else(|| defaults.web_base_path.clone()),
    };
    if let Some(extract) = &args.extract {
        set_extract(&mut answers, extract)?;
    }
    if !ask {
        if answers.web_root.is_empty() && args.web_base_path.is_some() {
            return Err("--web-base-path requires --web-root".to_owned());
        }
        return validate_answers(answers);
    }
    let mut input = std::io::stdin().lock();
    if args.id.is_none() {
        answers.id = prompt(
            &mut input,
            "Server id, the domain it is reached at",
            &defaults.id,
            |value| {
                wayline_model::is_server_id(value)
                    .then_some(())
                    .ok_or("use a lower-case domain name with a dot, like maps.example.org")
            },
        )?;
    }
    if args.name.is_none() {
        answers.name = prompt(&mut input, "Name people see", &defaults.name, |value| {
            (!value.trim().is_empty())
                .then_some(())
                .ok_or("the name can't be empty")
        })?;
    }
    if args.operator.is_none() {
        answers.operator = prompt(&mut input, "Who runs it", "", |_| Ok(()))?;
    }
    if args.contact.is_none() {
        answers.contact = prompt(
            &mut input,
            "Email or web page to reach them",
            "",
            |_| Ok(()),
        )?;
    }
    if args.kind.is_none() {
        answers.kind = prompt(&mut input, "Kind (region or overlay)", "region", |value| {
            matches!(value, "region" | "overlay")
                .then_some(())
                .ok_or("answer region or overlay")
        })?;
    }
    if args.areas.is_none() && args.extract.is_none() {
        let areas = prompt(
            &mut input,
            "Areas to cover, such as alberta,vermont (blank to give a map extract instead)",
            "",
            |value| {
                split_areas(value)
                    .iter()
                    .all(|name| find_area(name).is_ok())
                    .then_some(())
                    .ok_or("not an area; `wayline data areas list` shows them")
            },
        )?;
        answers.areas = split_areas(&areas);
    }
    // With areas, the coverage follows them.
    if args.coverage_bbox.is_none() && answers.areas.is_empty() {
        let bbox = prompt(
            &mut input,
            "Area as west,south,east,north (blank to leave out)",
            "",
            |value| {
                if value.is_empty() {
                    Ok(())
                } else {
                    parse_bbox(value)
                        .map(|_| ())
                        .map_err(|_| "use four numbers: west,south,east,north")
                }
            },
        )?;
        answers.coverage = (!bbox.is_empty()).then(|| parse_bbox(&bbox)).transpose()?;
    }
    if args.data_folder.is_none() {
        answers.data_folder = prompt(&mut input, "Data folder", &defaults.data_folder, |_| Ok(()))?;
    }
    if args.extract.is_none() && answers.areas.is_empty() {
        let extract = prompt(
            &mut input,
            "Map extract (.osm.pbf path or https:// address)",
            "",
            |value| {
                validate_extract(value)
                    .map(|_| ())
                    .map_err(|_| "use a local path or an https:// address")
            },
        )?;
        set_extract(&mut answers, &extract)?;
    }
    if args.web_root.is_none() {
        answers.web_root = prompt(&mut input, "Built web app folder", "", |_| Ok(()))?;
    }
    if !answers.web_root.is_empty() && args.web_base_path.is_none() {
        answers.web_base_path = prompt(&mut input, "Web app path", "/", |value| {
            WebSettings {
                root: answers.web_root.clone(),
                base_path: value.to_owned(),
                ..WebSettings::default()
            }
            .validate()
            .map_err(|_| "use a path starting and ending with /, like /maps/")
        })?;
    }
    if answers.web_root.is_empty() && args.web_base_path.is_some() {
        return Err("--web-base-path requires --web-root".to_owned());
    }
    validate_answers(answers)
}

fn split_areas(text: &str) -> Vec<String> {
    text.split(',')
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(str::to_lowercase)
        .collect()
}

fn validate_extract(value: &str) -> Result<(String, String), String> {
    if value.starts_with("http://") {
        return Err("data.extract_url must start with https://".to_owned());
    }
    if value.starts_with("https://") {
        Ok((String::new(), value.to_owned()))
    } else {
        Ok((value.to_owned(), String::new()))
    }
}

fn set_extract(answers: &mut Answers, value: &str) -> Result<(), String> {
    (answers.extract, answers.extract_url) = validate_extract(value)?;
    Ok(())
}

fn validate_answers(answers: Answers) -> Result<Answers, String> {
    DataSettings {
        folder: answers.data_folder.clone(),
        areas: answers.areas.clone(),
        extract: answers.extract.clone(),
        extract_url: answers.extract_url.clone(),
        ..DataSettings::default()
    }
    .validate()?;
    if !answers.web_root.is_empty() {
        WebSettings {
            root: answers.web_root.clone(),
            base_path: answers.web_base_path.clone(),
            ..WebSettings::default()
        }
        .validate()?;
    }
    Ok(answers)
}

/// Asks one question until the answer passes `check`. An empty answer takes the default.
fn prompt(
    input: &mut impl BufRead,
    question: &str,
    default: &str,
    check: impl Fn(&str) -> Result<(), &'static str>,
) -> Result<String, String> {
    let style = super::ui::Style::stderr();
    loop {
        if style.color {
            let suffix = if default.is_empty() {
                String::new()
            } else {
                format!(" {}", style.dim(&format!("[{default}]")))
            };
            say(&format!("{}{suffix}:", style.bold(question)));
        } else if default.is_empty() {
            say(&format!("{question}:"));
        } else {
            say(&format!("{question} [{default}]:"));
        }
        let mut line = String::new();
        let read = input
            .read_line(&mut line)
            .map_err(|error| format!("can't read the answer: {error}"))?;
        if read == 0 {
            return Err("stopped before every question was answered".to_owned());
        }
        let answer = match line.trim() {
            "" => default.to_owned(),
            text => text.to_owned(),
        };
        match check(&answer) {
            Ok(()) => return Ok(answer),
            Err(hint) => super::ui::warn(hint),
        }
    }
}

/// Reads a box given as `west,south,east,north` in degrees.
pub(crate) fn parse_bbox(text: &str) -> Result<[f64; 4], String> {
    let numbers: Vec<f64> = text
        .split(',')
        .map(|part| part.trim().parse::<f64>())
        .collect::<Result<_, _>>()
        .map_err(|_| format!("--coverage-bbox {text}: use four numbers, west,south,east,north"))?;
    let [west, south, east, north] = numbers[..] else {
        return Err(format!(
            "--coverage-bbox {text}: use four numbers, west,south,east,north"
        ));
    };
    let inside = (-180.0..=180.0).contains(&west)
        && (-180.0..=180.0).contains(&east)
        && (-90.0..=90.0).contains(&south)
        && (-90.0..=90.0).contains(&north);
    if !inside || west >= east || south >= north {
        return Err(format!(
            "--coverage-bbox {text}: west must be less than east and south less than north, inside -180..180 and -90..90"
        ));
    }
    Ok([west, south, east, north])
}

/// A TOML string, quoted and escaped.
fn quoted(text: &str) -> String {
    toml::Value::String(text.to_owned()).to_string()
}

/// The settings file for `answers`: only what differs from the example file's defaults, with a
/// pointer to the rest.
pub(crate) fn render(answers: &Answers) -> String {
    let coverage = match answers.coverage {
        Some([west, south, east, north]) => format!(
            "[[[{west}, {south}], [{east}, {south}], [{east}, {north}], [{west}, {north}], [{west}, {south}]]]"
        ),
        None => "[]".to_owned(),
    };
    let data = format!(
        "[data]\nfolder = {}\n{}",
        quoted(&answers.data_folder),
        if !answers.areas.is_empty() {
            let names: Vec<_> = answers.areas.iter().map(|name| quoted(name)).collect();
            format!("areas = [{}]\n", names.join(", "))
        } else if !answers.extract.is_empty() {
            format!("extract = {}\n", quoted(&answers.extract))
        } else if !answers.extract_url.is_empty() {
            format!("extract_url = {}\n", quoted(&answers.extract_url))
        } else {
            String::new()
        }
    );
    let web = if answers.web_root.is_empty() {
        String::new()
    } else {
        format!(
            "\n[web]\nroot = {}\nbase_path = {}\n",
            quoted(&answers.web_root),
            quoted(&answers.web_base_path)
        )
    };
    let search_index = std::path::Path::new(&answers.data_folder)
        .join("current")
        .join("search");
    let places_store = std::path::Path::new(&answers.data_folder)
        .join("current")
        .join("places.sqlite");
    // With something to build data from, search and places are on; without it they would have
    // nothing to read, and the server would not start.
    let (note, switch) = if answers.has_data_source() {
        (
            "`wayline data sync` builds what they read. Do that before `wayline serve`.",
            "",
        )
    } else {
        (
            "They read what `wayline data sync` builds, so give it a source under [data] first.",
            "# ",
        )
    };
    format!(
        "# Settings for this Wayline server, written by `wayline init`. Any setting not here is at\n\
         # its default; server/config/wayline.example.toml lists them all.\n\
         # `wayline check` checks this file, and `wayline doctor` checks the running server.\n\
         \n\
         [server]\n\
         listen = {listen}\n\
         \n\
         [server.identity]\n\
         id = {id}\n\
         name = {name}\n\
         operator = {operator}\n\
         contact = {contact}\n\
         kind = {kind}\n\
         # The area this server has data for, as polygons of [longitude, latitude] points.\n\
         coverage = {coverage}\n\
         # privacy_policy_url = \"https://maps.example.org/privacy\"\n\
         \n\
         {data}\n\
         {web}\n\
         # Modules are switched on here, one section each. Each module's README lists its settings.\n\
         # {note}\n\
         {switch}[modules.search]\n\
         {switch}enabled = true\n\
         {switch}index = {search_index}\n\
         \n\
         {switch}[modules.places]\n\
         {switch}enabled = true\n\
         {switch}store = {places_store}\n\
         \n\
         # [modules.context]\n\
         # enabled = true\n\
         # This site's own Wikimedia app, for uploading photos without leaving it. Empty sends people\n\
         # to Wikimedia Commons' own upload page; see \"Register your apps\" in server/RUNNING.md.\n\
         # wikimedia_client_id = \"\"\n",
        listen = quoted(&answers.listen.to_string()),
        id = quoted(&answers.id),
        name = quoted(&answers.name),
        operator = quoted(&answers.operator),
        contact = quoted(&answers.contact),
        kind = quoted(&answers.kind),
        data = data,
        web = web,
        search_index = quoted(&search_index.to_string_lossy()),
        places_store = quoted(&places_store.to_string_lossy()),
    )
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;
    use std::path::Path;

    use wayline_kit::Settings;
    use wayline_model::ServerKind;

    use super::{Answers, InitArgs, gather, next_steps, parse_bbox, prompt, render, split_areas};

    #[test]
    fn the_default_file_is_valid() {
        let settings = Settings::from_toml(&render(&Answers::default())).expect("valid settings");
        assert_eq!(settings.server, Settings::default().server);
        assert!(settings.modules.is_empty());
        assert_eq!(settings.data.folder, "/var/lib/wayline/data");
        assert!(settings.web.root.is_empty());
    }

    #[test]
    fn a_data_source_switches_on_search_and_places() {
        let sources = [
            Answers {
                areas: vec!["alberta".to_owned()],
                ..Answers::default()
            },
            Answers {
                extract: "town.osm.pbf".to_owned(),
                ..Answers::default()
            },
            Answers {
                extract_url: "https://example.org/region.osm.pbf".to_owned(),
                ..Answers::default()
            },
        ];
        for answers in sources {
            let settings = Settings::from_toml(&render(&answers)).expect("valid settings");
            assert!(settings.modules.contains_key("search"));
            assert!(settings.modules.contains_key("places"));
            let steps = next_steps(Path::new("wayline.toml"), &answers);
            assert!(steps.contains("`wayline data sync` builds"), "{steps}");
        }
    }

    #[test]
    fn next_steps_name_a_settings_file_the_commands_would_not_find() {
        let answers = Answers::default();
        let steps = next_steps(Path::new("maps.toml"), &answers);
        assert!(
            steps.contains("wayline serve --config maps.toml"),
            "{steps}"
        );
        assert!(steps.contains("switch the modules on"), "{steps}");
        let steps = next_steps(Path::new("/etc/wayline/wayline.toml"), &answers);
        assert!(!steps.contains("--config"), "{steps}");
    }

    #[test]
    fn a_filled_in_file_keeps_every_answer() {
        let answers = Answers {
            areas: Vec::new(),
            id: "maps.example.org".to_owned(),
            name: "Example \"Maps\"".to_owned(),
            operator: "Example Group".to_owned(),
            contact: "maps@example.org".to_owned(),
            kind: "overlay".to_owned(),
            coverage: Some([-1.5, 50.25, -1.25, 50.5]),
            listen: "0.0.0.0:8100".parse().expect("an address"),
            data_folder: "/var/lib/wayline/data".to_owned(),
            extract: String::new(),
            extract_url: "https://example.org/region.osm.pbf".to_owned(),
            web_root: "dist".to_owned(),
            web_base_path: "/maps/".to_owned(),
        };
        let settings = Settings::from_toml(&render(&answers)).expect("valid settings");
        let identity = settings.server.identity;
        assert_eq!(identity.id, "maps.example.org");
        assert_eq!(identity.name, "Example \"Maps\"");
        assert_eq!(identity.operator, "Example Group");
        assert_eq!(identity.contact, "maps@example.org");
        assert_eq!(identity.kind, ServerKind::Overlay);
        assert_eq!(
            identity.coverage,
            vec![vec![
                [-1.5, 50.25],
                [-1.25, 50.25],
                [-1.25, 50.5],
                [-1.5, 50.5],
                [-1.5, 50.25]
            ]]
        );
        assert_eq!(settings.server.listen, answers.listen);
        assert_eq!(settings.data.folder, answers.data_folder);
        assert_eq!(settings.data.extract_url, answers.extract_url);
        assert_eq!(settings.web.root, answers.web_root);
        assert_eq!(settings.web.base_path, answers.web_base_path);
    }

    fn init_args(extract: Option<&str>, web_root: Option<&str>) -> InitArgs {
        InitArgs {
            areas: None,
            output: "wayline.toml".into(),
            force: false,
            id: None,
            name: None,
            operator: None,
            contact: None,
            kind: None,
            coverage_bbox: None,
            listen: None,
            data_folder: Some("/var/lib/wayline/data".to_owned()),
            extract: extract.map(str::to_owned),
            web_root: web_root.map(str::to_owned),
            web_base_path: None,
            yes: true,
        }
    }

    #[test]
    fn an_https_extract_and_web_folder_are_written() {
        let answers = gather(
            &init_args(Some("https://example.org/region.osm.pbf"), Some("dist")),
            false,
        )
        .expect("valid answers");
        let text = render(&answers);
        let settings = Settings::from_toml(&text).expect("valid settings");
        assert_eq!(
            settings.data.extract_url,
            "https://example.org/region.osm.pbf"
        );
        assert!(settings.data.extract.is_empty());
        assert_eq!(settings.web.root, "dist");
        assert_eq!(settings.web.base_path, "/");
        assert!(text.contains("\nindex = \"/var/lib/wayline/data/current/search\""));
        assert!(text.contains("\nstore = \"/var/lib/wayline/data/current/places.sqlite\""));
    }

    #[test]
    fn a_local_extract_is_written_to_extract() {
        let answers =
            gather(&init_args(Some("region.osm.pbf"), None), false).expect("valid answers");
        let settings = Settings::from_toml(&render(&answers)).expect("valid settings");
        assert_eq!(settings.data.extract, "region.osm.pbf");
        assert!(settings.data.extract_url.is_empty());
    }

    #[test]
    fn refuses_http_extracts_and_omits_web_without_a_folder() {
        assert!(
            gather(
                &init_args(Some("http://example.org/map.osm.pbf"), None),
                false
            )
            .is_err()
        );
        let answers = gather(&init_args(None, None), false).expect("valid answers");
        let text = render(&answers);
        assert!(!text.contains("[web]"));
        Settings::from_toml(&text).expect("valid settings");
    }

    #[test]
    fn an_overlay_without_an_area_is_refused() {
        let answers = Answers {
            areas: Vec::new(),
            kind: "overlay".to_owned(),
            ..Answers::default()
        };
        assert!(Settings::from_toml(&render(&answers)).is_err());
    }

    #[test]
    fn reads_a_box() {
        assert_eq!(
            parse_bbox("-1.5,50.25, -1.25 ,50.5"),
            Ok([-1.5, 50.25, -1.25, 50.5])
        );
        for bad in [
            "",
            "1,2,3",
            "1,2,3,4,5",
            "a,b,c,d",
            "10,0,5,1",
            "0,10,1,5",
            "0,0,200,1",
        ] {
            assert!(parse_bbox(bad).is_err(), "{bad} should be refused");
        }
    }

    #[test]
    fn asks_again_until_the_answer_is_good() {
        let mut input = Cursor::new("Not A Domain\nmaps.example.org\n");
        let answer = prompt(&mut input, "Server id", "wayline.test", |value| {
            wayline_model::is_server_id(value).then_some(()).ok_or("no")
        })
        .expect("an answer");
        assert_eq!(answer, "maps.example.org");

        let mut empty = Cursor::new("\n");
        assert_eq!(
            prompt(&mut empty, "Name", "Wayline", |_| Ok(())).expect("an answer"),
            "Wayline"
        );
        assert!(prompt(&mut Cursor::new(""), "Name", "Wayline", |_| Ok(())).is_err());
    }

    #[test]
    fn areas_go_into_the_file_in_place_of_an_extract() {
        let answers = Answers {
            areas: split_areas("Alberta, british columbia"),
            ..Answers::default()
        };
        let settings = Settings::from_toml(&render(&answers)).expect("valid");
        assert_eq!(settings.data.areas, ["alberta", "british columbia"]);
        assert!(settings.data.extract_url.is_empty());
    }
}
