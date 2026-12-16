//! `wayline init`: writes a short settings file for a new server.

use std::{
    fs::OpenOptions,
    io::{BufRead, IsTerminal, Write},
    net::SocketAddr,
    path::PathBuf,
    process::ExitCode,
};

use wayline_kit::Settings;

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
        }
    }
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
    show(&format!(
        "Wrote {}.\nNext, `wayline doctor` says what to fix before going public, and `wayline serve` starts the server.\n",
        args.output.display()
    ));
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
    };
    if !ask {
        return Ok(answers);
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
    if args.coverage_bbox.is_none() {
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
    Ok(answers)
}

/// Asks one question until the answer passes `check`. An empty answer takes the default.
fn prompt(
    input: &mut impl BufRead,
    question: &str,
    default: &str,
    check: impl Fn(&str) -> Result<(), &'static str>,
) -> Result<String, String> {
    loop {
        if default.is_empty() {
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
            Err(hint) => say(hint),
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
         # Switch modules on here, one section each. Each module's README lists its settings.\n\
         # [modules.search]\n\
         # enabled = true\n",
        listen = quoted(&answers.listen.to_string()),
        id = quoted(&answers.id),
        name = quoted(&answers.name),
        operator = quoted(&answers.operator),
        contact = quoted(&answers.contact),
        kind = quoted(&answers.kind),
    )
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use wayline_kit::Settings;
    use wayline_model::ServerKind;

    use super::{Answers, parse_bbox, prompt, render};

    #[test]
    fn the_default_file_is_valid() {
        let settings = Settings::from_toml(&render(&Answers::default())).expect("valid settings");
        assert_eq!(settings.server, Settings::default().server);
        assert!(settings.modules.is_empty());
    }

    #[test]
    fn a_filled_in_file_keeps_every_answer() {
        let answers = Answers {
            id: "maps.example.org".to_owned(),
            name: "Example \"Maps\"".to_owned(),
            operator: "Example Group".to_owned(),
            contact: "maps@example.org".to_owned(),
            kind: "overlay".to_owned(),
            coverage: Some([-1.5, 50.25, -1.25, 50.5]),
            listen: "0.0.0.0:8100".parse().expect("an address"),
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
    }

    #[test]
    fn an_overlay_without_an_area_is_refused() {
        let answers = Answers {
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
}
