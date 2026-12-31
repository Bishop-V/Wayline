//! Terminal styling, human-readable formatting, live spinners, progress bars, and a
//! `wayline_build::progress::Reporter` for the `wayline` command.
//!
//! Uses standard 16-color ANSI codes only when the target stream is a terminal (or
//! `CLICOLOR_FORCE` is set) and neither `NO_COLOR` nor `CLICOLOR=0` disables color.

use std::{
    io::{IsTerminal as _, Write as _},
    sync::{Arc, Mutex},
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

use clap::builder::styling::{AnsiColor, Effects, Styles};
use wayline_build::progress::{Event, Reporter};

const SPINNER_FRAMES: &[&str] = &["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const SPINNER_INTERVAL: Duration = Duration::from_millis(80);
const BAR_WIDTH: usize = 24;
const BAR_REDRAW_INTERVAL: Duration = Duration::from_millis(65);
const NON_TTY_PROGRESS_INTERVAL: Duration = Duration::from_secs(15);

/// Whether ANSI escape codes should be emitted for a stream.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Style {
    pub(crate) color: bool,
    pub(crate) interactive: bool,
}

impl Style {
    /// Style for `stderr` (headers, spinners, progress bars, status messages).
    pub(crate) fn stderr() -> Self {
        let is_tty = std::io::stderr().is_terminal();
        Self {
            color: color_enabled(is_tty),
            interactive: is_tty && !env_is_set("RUST_LOG"),
        }
    }

    /// Style for `stdout` (tables, reports, doctor output).
    pub(crate) fn stdout() -> Self {
        let is_tty = std::io::stdout().is_terminal();
        Self {
            color: color_enabled(is_tty),
            interactive: is_tty,
        }
    }

    #[cfg(test)]
    pub(crate) fn plain() -> Self {
        Self {
            color: false,
            interactive: false,
        }
    }

    fn wrap(self, code: &str, text: &str) -> String {
        if self.color {
            format!("\x1b[{code}m{text}\x1b[0m")
        } else {
            text.to_owned()
        }
    }

    pub(crate) fn bold(self, text: &str) -> String {
        self.wrap("1", text)
    }

    pub(crate) fn dim(self, text: &str) -> String {
        self.wrap("2", text)
    }

    pub(crate) fn cyan(self, text: &str) -> String {
        self.wrap("36", text)
    }

    pub(crate) fn cyan_bold(self, text: &str) -> String {
        self.wrap("1;36", text)
    }

    pub(crate) fn green(self, text: &str) -> String {
        self.wrap("32", text)
    }

    pub(crate) fn yellow(self, text: &str) -> String {
        self.wrap("33", text)
    }

    pub(crate) fn red_bold(self, text: &str) -> String {
        self.wrap("1;31", text)
    }
}

fn env_is_set(name: &str) -> bool {
    std::env::var_os(name).is_some_and(|value| !value.is_empty())
}

fn color_enabled(is_tty: bool) -> bool {
    color_enabled_with(
        is_tty,
        std::env::var_os("NO_COLOR").is_some_and(|v| !v.is_empty()),
        std::env::var_os("CLICOLOR").as_deref() == Some(std::ffi::OsStr::new("0")),
        std::env::var_os("CLICOLOR_FORCE").is_some_and(|v| !v.is_empty()),
    )
}

fn color_enabled_with(
    is_tty: bool,
    no_color: bool,
    clicolor_zero: bool,
    clicolor_force: bool,
) -> bool {
    if no_color || clicolor_zero {
        false
    } else if clicolor_force {
        true
    } else {
        is_tty
    }
}

/// Cohesive `clap` help styling matching the rest of the CLI.
pub(crate) fn clap_styles() -> Styles {
    Styles::styled()
        .header(AnsiColor::Cyan.on_default() | Effects::BOLD)
        .usage(AnsiColor::Cyan.on_default() | Effects::BOLD)
        .literal(AnsiColor::Green.on_default() | Effects::BOLD)
        .placeholder(AnsiColor::Cyan.on_default())
        .valid(AnsiColor::Green.on_default())
        .invalid(AnsiColor::Red.on_default() | Effects::BOLD)
        .error(AnsiColor::Red.on_default() | Effects::BOLD)
}

/// Formats a byte count using base-10 units (`B`, `KB`, `MB`, `GB`).
pub(crate) fn format_bytes(bytes: u64) -> String {
    const KB: f64 = 1_000.0;
    const MB: f64 = 1_000_000.0;
    const GB: f64 = 1_000_000_000.0;
    let value = bytes as f64;
    if bytes < 1_000 {
        format!("{bytes} B")
    } else if value < MB {
        format!("{:.1} KB", value / KB)
    } else if value < GB {
        format!("{:.1} MB", value / MB)
    } else {
        format!("{:.2} GB", value / GB)
    }
}

/// Formats a duration concisely (`0.4s`, `12.3s`, `2m 14s`, `1h 05m`).
pub(crate) fn format_duration(duration: Duration) -> String {
    let total_secs = duration.as_secs();
    if total_secs < 60 {
        format!("{:.1}s", duration.as_secs_f64())
    } else if total_secs < 3_600 {
        let mins = total_secs / 60;
        let secs = total_secs % 60;
        format!("{mins}m {secs:02}s")
    } else {
        let hours = total_secs / 3_600;
        let mins = (total_secs % 3_600) / 60;
        format!("{hours}h {mins:02}m")
    }
}

/// Formats a transfer rate (`18.4 MB/s`).
pub(crate) fn format_rate(bytes_per_sec: f64) -> String {
    if !bytes_per_sec.is_finite() || bytes_per_sec <= 0.0 {
        return "0 B/s".to_owned();
    }
    format!("{}/s", format_bytes(bytes_per_sec.round() as u64))
}

/// Writes a line to `stderr`, ignoring write errors.
fn ewrite_line(line: &str) {
    let mut err = std::io::stderr().lock();
    let _ = writeln!(err, "{line}");
    let _ = err.flush();
}

/// Replaces ASCII control characters so untrusted labels or details cannot inject terminal escapes.
fn sanitize(text: &str) -> String {
    text.chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .collect()
}

/// Replaces the current terminal line on `stderr`, disabling autowrap so long lines clip in place.
fn ewrite_live(line: &str) {
    let mut err = std::io::stderr().lock();
    let _ = write!(err, "\r\x1b[2K\x1b[?7l{line}\x1b[?7h");
    let _ = err.flush();
}

/// Clears the current terminal line on `stderr`.
fn eclear_live() {
    let mut err = std::io::stderr().lock();
    let _ = write!(err, "\r\x1b[2K");
    let _ = err.flush();
}

/// Prints a crisp command header on interactive stderr.
pub(crate) fn header(command: &str, subtitle: Option<&str>) {
    let style = Style::stderr();
    if !style.interactive {
        return;
    }
    let mut line = format!("{} {}", style.cyan_bold("wayline"), style.bold(command));
    if let Some(sub) = subtitle.filter(|s| !s.is_empty()) {
        line.push_str(&format!("  {}", style.dim(&sanitize(sub))));
    }
    ewrite_line(&line);
}

/// Writes a completed success line (`  ✓ ...`).
pub(crate) fn ok(message: &str) {
    let style = Style::stderr();
    ewrite_line(&format!("  {} {}", style.green("✓"), message));
}

/// Writes a skipped line (`  · ...`).
pub(crate) fn skip(message: &str) {
    let style = Style::stderr();
    ewrite_line(&format!("  {} {}", style.dim("·"), style.dim(message)));
}

/// Writes a warning line (`  ! ...`).
pub(crate) fn warn(message: &str) {
    let style = Style::stderr();
    ewrite_line(&format!("  {} {}", style.yellow("!"), message));
}

/// Writes an error line (`  ✗ ...`).
pub(crate) fn err(message: &str) {
    let style = Style::stderr();
    ewrite_line(&format!("  {} {}", style.red_bold("✗"), message));
}

fn format_step_line(
    style: Style,
    symbol: &str,
    label: &str,
    detail: Option<&str>,
    elapsed: Option<Duration>,
    dim_label: bool,
) -> String {
    let clean_label = sanitize(label);
    let mut out = format!("  {symbol} ");
    if dim_label {
        out.push_str(&style.dim(&clean_label));
    } else {
        out.push_str(&clean_label);
    }
    if let Some(detail) = detail.filter(|d| !d.is_empty()) {
        out.push_str(&format!("  {}", style.dim(&sanitize(detail))));
    }
    if let Some(elapsed) = elapsed {
        out.push_str(&format!("  {}", style.dim(&format_duration(elapsed))));
    }
    out
}

#[derive(Debug)]
struct SpinnerState {
    label: String,
    detail: String,
    done: bool,
}

/// Live terminal spinner with elapsed timer. Automatically cleans up on drop.
#[derive(Debug)]
pub(crate) struct Spinner {
    style: Style,
    started: Instant,
    state: Arc<Mutex<SpinnerState>>,
    handle: Option<JoinHandle<()>>,
    finished: bool,
}

impl Spinner {
    /// Starts a spinner on `stderr` when interactive; otherwise records the label silently
    /// until finished (so piped logs stay clean).
    pub(crate) fn start(label: impl Into<String>) -> Self {
        Self::start_with_detail(label, "")
    }

    /// Starts a spinner with an initial dimmed detail string.
    pub(crate) fn start_with_detail(label: impl Into<String>, detail: impl Into<String>) -> Self {
        let style = Style::stderr();
        let label = label.into();
        let detail = detail.into();
        let started = Instant::now();
        let state = Arc::new(Mutex::new(SpinnerState {
            label: label.clone(),
            detail,
            done: false,
        }));
        let handle = if style.interactive {
            let thread_state = Arc::clone(&state);
            Some(thread::spawn(move || {
                let mut frame_idx = 0_usize;
                loop {
                    let (label, detail, done) = match thread_state.lock() {
                        Ok(guard) => (guard.label.clone(), guard.detail.clone(), guard.done),
                        Err(_) => break,
                    };
                    if done {
                        break;
                    }
                    let frame = SPINNER_FRAMES[frame_idx % SPINNER_FRAMES.len()];
                    frame_idx = frame_idx.wrapping_add(1);
                    let line = format_step_line(
                        style,
                        &style.cyan(frame),
                        &label,
                        Some(&detail),
                        Some(started.elapsed()),
                        false,
                    );
                    ewrite_live(&line);
                    thread::sleep(SPINNER_INTERVAL);
                }
            }))
        } else {
            None
        };
        Self {
            style,
            started,
            state,
            handle,
            finished: false,
        }
    }

    /// Updates the label shown by the spinner.
    pub(crate) fn set_label(&self, label: impl Into<String>) {
        if let Ok(mut guard) = self.state.lock() {
            guard.label = label.into();
        }
    }

    /// Updates the dimmed detail text shown beside the spinner label.
    pub(crate) fn set_detail(&self, detail: impl Into<String>) {
        if let Ok(mut guard) = self.state.lock() {
            guard.detail = detail.into();
        }
    }

    fn stop_thread(&mut self) -> (String, String) {
        let (label, detail) = if let Ok(mut guard) = self.state.lock() {
            guard.done = true;
            (guard.label.clone(), guard.detail.clone())
        } else {
            (String::new(), String::new())
        };
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
        if self.style.interactive {
            eclear_live();
        }
        (label, detail)
    }

    /// Stops the spinner and clears the line without printing a final status line.
    pub(crate) fn clear(mut self) {
        self.finished = true;
        let _ = self.stop_thread();
    }

    /// Stops the spinner and prints a green check line.
    pub(crate) fn finish_ok(mut self, label: impl Into<String>, detail: Option<&str>) {
        self.finished = true;
        let _ = self.stop_thread();
        let line = format_step_line(
            self.style,
            &self.style.green("✓"),
            &label.into(),
            detail,
            Some(self.started.elapsed()),
            false,
        );
        ewrite_line(&line);
    }

    /// Stops the spinner and prints a yellow warning line.
    pub(crate) fn finish_warn(mut self, label: impl Into<String>, detail: Option<&str>) {
        self.finished = true;
        let _ = self.stop_thread();
        let line = format_step_line(
            self.style,
            &self.style.yellow("!"),
            &label.into(),
            detail,
            Some(self.started.elapsed()),
            false,
        );
        ewrite_line(&line);
    }

    /// Stops the spinner and prints a red error line.
    pub(crate) fn finish_err(mut self, label: impl Into<String>, detail: Option<&str>) {
        self.finished = true;
        let _ = self.stop_thread();
        let line = format_step_line(
            self.style,
            &self.style.red_bold("✗"),
            &label.into(),
            detail,
            Some(self.started.elapsed()),
            false,
        );
        ewrite_line(&line);
    }
}

impl Drop for Spinner {
    fn drop(&mut self) {
        if !self.finished {
            let _ = self.stop_thread();
        }
    }
}

/// Live terminal download progress bar with bytes, speed, and ETA.
#[derive(Debug)]
pub(crate) struct ProgressBar {
    style: Style,
    label: String,
    total: Option<u64>,
    started: Instant,
    last_draw: Instant,
    pulse: usize,
    finished: bool,
}

impl ProgressBar {
    /// Starts rendering a progress bar on `stderr` for a transfer.
    pub(crate) fn start(
        label: impl Into<String>,
        total: Option<u64>,
        index: Option<(usize, usize)>,
    ) -> Self {
        let raw_label = sanitize(&label.into());
        let label = match index {
            Some((current, count)) => format!("[{current}/{count}] {raw_label}"),
            None => raw_label,
        };
        let style = Style::stderr();
        let now = Instant::now();
        let bar = Self {
            style,
            label,
            total,
            started: now,
            last_draw: now.checked_sub(BAR_REDRAW_INTERVAL).unwrap_or(now),
            pulse: 0,
            finished: false,
        };
        if style.interactive {
            bar.draw(0, total);
        } else {
            let size = total
                .map(|bytes| format!(" ({})", format_bytes(bytes)))
                .unwrap_or_default();
            ewrite_line(&format!("  ↓ downloading {}{size}", bar.label));
        }
        bar
    }

    /// Updates progress for the transfer, throttling redraws.
    pub(crate) fn update(&mut self, downloaded: u64, total: Option<u64>) {
        if total.is_some() {
            self.total = total;
        }
        let interval = if self.style.interactive {
            BAR_REDRAW_INTERVAL
        } else {
            NON_TTY_PROGRESS_INTERVAL
        };
        if self.last_draw.elapsed() < interval {
            return;
        }
        self.last_draw = Instant::now();
        self.pulse = self.pulse.wrapping_add(1);
        if self.style.interactive {
            self.draw(downloaded, self.total);
        } else {
            let progress = match self.total {
                Some(total) if total > 0 => {
                    let pct = (downloaded as f64 / total as f64 * 100.0).min(100.0);
                    format!(
                        "{pct:.0}% ({} / {})",
                        format_bytes(downloaded),
                        format_bytes(total)
                    )
                }
                _ => format_bytes(downloaded),
            };
            ewrite_line(&format!("  ↓ {}  {}", self.label, progress));
        }
    }

    fn draw(&self, downloaded: u64, total: Option<u64>) {
        let elapsed = self.started.elapsed().as_secs_f64();
        let line = render_progress_line(
            self.style,
            &self.label,
            downloaded,
            total,
            elapsed,
            self.pulse,
        );
        ewrite_live(&line);
    }

    /// Completes the bar and prints a permanent summary line.
    pub(crate) fn finish(mut self, bytes: u64, seconds: f64) {
        self.finished = true;
        if self.style.interactive {
            eclear_live();
        }
        let rate = if seconds > 0.05 {
            format!(" ({})", format_rate(bytes as f64 / seconds))
        } else {
            String::new()
        };
        let detail = format!(
            "{} in {}{rate}",
            format_bytes(bytes),
            format_duration(Duration::from_secs_f64(seconds.max(0.0)))
        );
        let line = format_step_line(
            self.style,
            &self.style.green("✓"),
            &self.label,
            Some(&detail),
            None,
            false,
        );
        ewrite_line(&line);
    }
}

impl Drop for ProgressBar {
    fn drop(&mut self) {
        if !self.finished && self.style.interactive {
            eclear_live();
        }
    }
}

fn render_progress_line(
    style: Style,
    label: &str,
    downloaded: u64,
    total: Option<u64>,
    elapsed: f64,
    pulse: usize,
) -> String {
    let rate = if elapsed > 0.1 {
        downloaded as f64 / elapsed
    } else {
        0.0
    };
    let rate_str = if rate > 0.0 {
        format!("  {}", format_rate(rate))
    } else {
        String::new()
    };
    match total.filter(|&t| t > 0) {
        Some(total) => render_determinate_bar(style, label, downloaded, total, rate, &rate_str),
        None => render_indeterminate_bar(style, label, downloaded, elapsed, pulse, &rate_str),
    }
}

fn render_determinate_bar(
    style: Style,
    label: &str,
    downloaded: u64,
    total: u64,
    rate: f64,
    rate_str: &str,
) -> String {
    let ratio = (downloaded as f64 / total as f64).clamp(0.0, 1.0);
    let filled = (ratio * BAR_WIDTH as f64).round() as usize;
    let empty = BAR_WIDTH.saturating_sub(filled);
    let bar = format!(
        "{}{}",
        style.cyan(&"━".repeat(filled)),
        style.dim(&"─".repeat(empty))
    );
    let pct = (ratio * 100.0).round() as u64;
    let eta = if rate > 1.0 && downloaded < total {
        let remaining = (total - downloaded) as f64 / rate;
        format!(
            "  ETA {}",
            format_duration(Duration::from_secs_f64(remaining))
        )
    } else {
        String::new()
    };
    format!(
        "  {} {}  {}  {:>3}%  {} / {}{}{}",
        style.cyan("↓"),
        label,
        bar,
        pct,
        format_bytes(downloaded),
        format_bytes(total),
        style.dim(rate_str),
        style.dim(&eta),
    )
}

fn render_indeterminate_bar(
    style: Style,
    label: &str,
    downloaded: u64,
    elapsed: f64,
    pulse: usize,
    rate_str: &str,
) -> String {
    let pos = pulse % BAR_WIDTH;
    let bar: String = (0..BAR_WIDTH)
        .map(|i| {
            if i == pos || i + 1 == pos {
                style.cyan("━")
            } else {
                style.dim("─")
            }
        })
        .collect();
    let elapsed_str = format!(
        "  {}",
        format_duration(Duration::from_secs_f64(elapsed.max(0.0)))
    );
    format!(
        "  {} {}  {}  {}{}{}",
        style.cyan("↓"),
        label,
        bar,
        format_bytes(downloaded),
        style.dim(rate_str),
        style.dim(&elapsed_str),
    )
}

#[derive(Debug, Default)]
enum ActiveDisplay {
    #[default]
    None,
    Spinner(Spinner),
    Bar(ProgressBar),
}

impl ActiveDisplay {
    fn clear(&mut self) {
        match std::mem::replace(self, Self::None) {
            Self::None => {}
            Self::Spinner(spinner) => spinner.clear(),
            Self::Bar(bar) => drop(bar),
        }
    }
}

#[derive(Debug, Default)]
struct ReporterState {
    active: ActiveDisplay,
    active_stage: Option<(usize, usize, String)>,
}

impl ReporterState {
    fn restore_stage_spinner(&mut self) {
        if let Some((index, total, name)) = &self.active_stage {
            let label = format!("[{index}/{total}] {name}");
            self.active = ActiveDisplay::Spinner(Spinner::start(label));
        }
    }

    fn handle_step(&mut self, event: Event<'_>) {
        match event {
            Event::StepStart { label, detail } => {
                self.active.clear();
                self.active = ActiveDisplay::Spinner(Spinner::start_with_detail(
                    label,
                    detail.unwrap_or_default(),
                ));
            }
            Event::StepUpdate { detail } => {
                if let ActiveDisplay::Spinner(spinner) = &self.active {
                    spinner.set_detail(detail);
                }
            }
            Event::StepDone { label, detail } => {
                if let ActiveDisplay::Spinner(spinner) =
                    std::mem::replace(&mut self.active, ActiveDisplay::None)
                {
                    spinner.finish_ok(label, detail);
                } else {
                    let line = format_step_line(
                        Style::stderr(),
                        &Style::stderr().green("✓"),
                        label,
                        detail,
                        None,
                        false,
                    );
                    ewrite_line(&line);
                }
            }
            Event::StepSkip { label, detail } => {
                self.active.clear();
                let line = format_step_line(
                    Style::stderr(),
                    &Style::stderr().dim("·"),
                    label,
                    detail,
                    None,
                    true,
                );
                ewrite_line(&line);
            }
            Event::StepWarn { label, detail } => {
                self.active.clear();
                warn(&format!("{label}: {detail}"));
            }
            Event::StepFail { label, detail } => {
                if let ActiveDisplay::Spinner(spinner) =
                    std::mem::replace(&mut self.active, ActiveDisplay::None)
                {
                    spinner.finish_err(label, Some(detail));
                } else {
                    err(&format!("{label}: {detail}"));
                }
            }
            _ => {}
        }
    }

    fn handle_stage(&mut self, event: Event<'_>) {
        match event {
            Event::StageStart { index, total, name } => {
                self.active.clear();
                self.active_stage = Some((index, total, name.to_owned()));
                let label = format!("[{index}/{total}] {name}");
                self.active = ActiveDisplay::Spinner(Spinner::start(label));
            }
            Event::StageHash { name, file, bytes } => {
                let short = file.rsplit('/').next().unwrap_or(file);
                let detail = format!("hashing {short} ({})", format_bytes(bytes));
                if let ActiveDisplay::Spinner(spinner) = &self.active {
                    spinner.set_detail(detail);
                } else {
                    self.active = ActiveDisplay::Spinner(Spinner::start_with_detail(name, detail));
                }
            }
            Event::StageDone {
                index,
                total,
                name,
                seconds,
                peak_mb,
            } => {
                self.active_stage = None;
                let label = format!("[{index}/{total}] {name}");
                let detail = match peak_mb {
                    Some(mb) => format!(
                        "{}, {mb} MB peak",
                        format_duration(Duration::from_secs_f64(seconds.max(0.0)))
                    ),
                    None => format_duration(Duration::from_secs_f64(seconds.max(0.0))),
                };
                if let ActiveDisplay::Spinner(spinner) =
                    std::mem::replace(&mut self.active, ActiveDisplay::None)
                {
                    spinner.finish_ok(label, Some(&detail));
                } else {
                    ok(&format!("{label}  {}", Style::stderr().dim(&detail)));
                }
            }
            Event::StageSkip { index, total, name } => {
                self.active.clear();
                self.active_stage = None;
                let label = format!("[{index}/{total}] {name}");
                let line = format_step_line(
                    Style::stderr(),
                    &Style::stderr().dim("·"),
                    &label,
                    Some("up to date"),
                    None,
                    true,
                );
                ewrite_line(&line);
            }
            Event::StageFail {
                index,
                total,
                name,
                seconds,
            } => {
                self.active_stage = None;
                let label = format!("[{index}/{total}] {name}");
                let detail = format!(
                    "failed after {}",
                    format_duration(Duration::from_secs_f64(seconds.max(0.0)))
                );
                if let ActiveDisplay::Spinner(spinner) =
                    std::mem::replace(&mut self.active, ActiveDisplay::None)
                {
                    spinner.finish_err(label, Some(&detail));
                } else {
                    err(&format!("{label}: {detail}"));
                }
            }
            _ => {}
        }
    }

    fn handle_transfer(&mut self, event: Event<'_>) {
        match event {
            Event::TransferStart {
                label,
                total,
                index,
            } => {
                self.active.clear();
                self.active = ActiveDisplay::Bar(ProgressBar::start(label, total, index));
            }
            Event::TransferProgress { downloaded, total } => {
                if let ActiveDisplay::Bar(bar) = &mut self.active {
                    bar.update(downloaded, total);
                }
            }
            Event::TransferDone {
                label,
                bytes,
                seconds,
            } => {
                if let ActiveDisplay::Bar(bar) =
                    std::mem::replace(&mut self.active, ActiveDisplay::None)
                {
                    bar.finish(bytes, seconds);
                } else {
                    ok(&format!("{label}  {}", format_bytes(bytes)));
                }
                self.restore_stage_spinner();
            }
            Event::TransferUnchanged { label } => {
                self.active.clear();
                skip(&format!("{label}  unchanged"));
                self.restore_stage_spinner();
            }
            _ => {}
        }
    }
}

/// Bridges `wayline_build::progress::Event` values to live spinners and progress bars.
#[derive(Debug, Default)]
pub(crate) struct BuildReporter {
    state: Mutex<ReporterState>,
}

impl BuildReporter {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    fn clear_active(&self) {
        if let Ok(mut state) = self.state.lock() {
            state.active.clear();
            state.active_stage = None;
        }
    }
}

impl Reporter for BuildReporter {
    fn report(&self, event: Event<'_>) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        match event {
            Event::StepStart { .. }
            | Event::StepUpdate { .. }
            | Event::StepDone { .. }
            | Event::StepSkip { .. }
            | Event::StepWarn { .. }
            | Event::StepFail { .. } => state.handle_step(event),
            Event::StageStart { .. }
            | Event::StageHash { .. }
            | Event::StageDone { .. }
            | Event::StageSkip { .. }
            | Event::StageFail { .. } => state.handle_stage(event),
            Event::TransferStart { .. }
            | Event::TransferProgress { .. }
            | Event::TransferDone { .. }
            | Event::TransferUnchanged { .. } => state.handle_transfer(event),
        }
    }
}

impl Drop for BuildReporter {
    fn drop(&mut self) {
        self.clear_active();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_strips_control_characters() {
        assert_eq!(sanitize("a\x1b[31mb\nc\rd\t"), "a [31mb c d ");
    }

    #[test]
    fn formats_bytes_durations_and_rates() {
        assert_eq!(format_bytes(0), "0 B");
        assert_eq!(format_bytes(512), "512 B");
        assert_eq!(format_bytes(14_200), "14.2 KB");
        assert_eq!(format_bytes(128_400_000), "128.4 MB");
        assert_eq!(format_bytes(1_820_000_000), "1.82 GB");

        assert_eq!(format_duration(Duration::from_millis(400)), "0.4s");
        assert_eq!(format_duration(Duration::from_secs_f64(12.3)), "12.3s");
        assert_eq!(format_duration(Duration::from_secs(134)), "2m 14s");
        assert_eq!(format_duration(Duration::from_secs(3_900)), "1h 05m");

        assert_eq!(format_rate(0.0), "0 B/s");
        assert_eq!(format_rate(18_400_000.0), "18.4 MB/s");
    }

    #[test]
    fn color_detection_respects_no_color_and_force() {
        assert!(color_enabled_with(true, false, false, false));
        assert!(!color_enabled_with(false, false, false, false));
        assert!(!color_enabled_with(true, true, false, false));
        assert!(!color_enabled_with(true, true, false, true));
        assert!(!color_enabled_with(true, false, true, false));
        assert!(color_enabled_with(false, false, false, true));
    }

    #[test]
    fn plain_rendering_has_no_ansi_escapes() {
        let plain = Style::plain();
        let line = render_progress_line(
            plain,
            "extract.osm.pbf",
            50_000_000,
            Some(100_000_000),
            5.0,
            1,
        );
        assert!(!line.contains("\x1b["), "unexpected ANSI escape in: {line}");
        assert!(line.contains("50%"));
        assert!(line.contains("50.0 MB / 100.0 MB"));
        assert!(line.contains("10.0 MB/s"));
        assert!(line.contains("ETA 5.0s"));

        let unknown = render_progress_line(plain, "archive.tar.gz", 2_000_000, None, 2.0, 3);
        assert!(!unknown.contains("\x1b["));
        assert!(unknown.contains("2.0 MB"));
        assert!(unknown.contains("1.0 MB/s"));
    }
}
