//! The parts of the `wayline` command other than serving: writing a settings file, building
//! the data, checking a server before it goes public, and finding and installing a newer release.

pub(crate) mod areas;
pub(crate) mod data;
pub(crate) mod doctor;
pub(crate) mod init;
pub(crate) mod install;
pub(crate) mod ui;
pub(crate) mod update;

/// Writes a message for the person at the terminal, before logging starts.
#[allow(
    clippy::print_stderr,
    reason = "the command's messages to the person running it"
)]
pub(crate) fn say(message: &str) {
    let style = ui::Style::stderr();
    if style.color {
        eprintln!("{} {message}", style.cyan_bold("wayline:"));
    } else {
        eprintln!("wayline: {message}");
    }
}

/// Writes a command's answer, as is.
#[allow(clippy::print_stdout, reason = "the command's answer")]
pub(crate) fn show(text: &str) {
    print!("{text}");
}
