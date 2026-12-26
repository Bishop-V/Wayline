//! What `wayline doctor` says about the server running on this machine, asked over its local address.

use super::*;

/// The address to reach a server listening on `listen` from this machine.
pub(crate) fn local_address(listen: SocketAddr) -> SocketAddr {
    let ip = match listen.ip() {
        IpAddr::V4(ip) if ip.is_unspecified() => IpAddr::V4(Ipv4Addr::LOCALHOST),
        IpAddr::V6(ip) if ip.is_unspecified() => IpAddr::V6(Ipv6Addr::LOCALHOST),
        ip => ip,
    };
    SocketAddr::new(ip, listen.port())
}

/// Asks the server running on `listen` for its server document and compares its id.
pub(crate) async fn check_running(listen: SocketAddr, id: &str) -> Finding {
    let address = local_address(listen);
    let answer = match timeout(WAIT, fetch(address, SERVER_DOCUMENT)).await {
        Ok(Ok(answer)) => answer,
        Ok(Err(FetchError::NotRunning)) | Err(_) => {
            return Finding::new(
                Level::Warning,
                format!(
                    "no server answers at {address}; start it with `wayline serve`, then run `wayline doctor` again"
                ),
            );
        }
        Ok(Err(FetchError::Unreadable(why))) => {
            return Finding::new(
                Level::Problem,
                format!("the server at {address} answered something unreadable: {why}"),
            );
        }
    };
    let (status, body) = answer;
    if status != 200 {
        return Finding::new(
            Level::Problem,
            format!("the server at {address} answered {SERVER_DOCUMENT} with status {status}"),
        );
    }
    let answered_id = serde_json::from_str::<serde_json::Value>(&body)
        .ok()
        .and_then(|document| document.get("id")?.as_str().map(str::to_owned));
    match answered_id {
        Some(answered) if answered == id => check_ready(address, id).await,
        Some(answered) => Finding::new(
            Level::Problem,
            format!(
                "the server at {address} answers as {answered}, but the settings say {id}; restart it to use these settings, or check that it is this server"
            ),
        ),
        None => Finding::new(
            Level::Problem,
            format!("the server at {address} answered {SERVER_DOCUMENT} without an id"),
        ),
    }
}

/// Asks the running server's `/readyz` whether every module can answer, and names the ones
/// that can't, with their reasons.
async fn check_ready(address: SocketAddr, id: &str) -> Finding {
    let running = format!("the server at {address} is running and answers as {id}");
    let Ok(Ok((status, body))) = timeout(WAIT, fetch(address, "/readyz")).await else {
        return Finding::new(
            Level::Warning,
            format!("{running}, but /readyz didn't answer"),
        );
    };
    match serde_json::from_str::<ReadyReport>(&body) {
        Ok(report) if status == 200 && report.ready => {
            Finding::new(Level::Ok, format!("{running}, and every module is ready"))
        }
        Ok(report) if !report.not_ready.is_empty() => {
            let reasons: Vec<String> = report
                .not_ready
                .iter()
                .map(|module| format!("{}: {}", module.module, module.reason))
                .collect();
            Finding::new(
                Level::Problem,
                format!(
                    "{running}, but not every module is ready ({})",
                    reasons.join("; ")
                ),
            )
        }
        _ => Finding::new(
            Level::Problem,
            format!("{running}, but /readyz answered status {status} without a readiness report"),
        ),
    }
}

#[derive(Debug)]
enum FetchError {
    NotRunning,
    Unreadable(String),
}

/// A plain HTTP/1.1 request for the server document. The server is local and speaks plain
/// HTTP, so this needs no HTTP client.
async fn fetch(address: SocketAddr, path: &str) -> Result<(u16, String), FetchError> {
    let mut stream = TcpStream::connect(address)
        .await
        .map_err(|_| FetchError::NotRunning)?;
    let request = format!(
        "GET {path} HTTP/1.1\r\nHost: {address}\r\nAccept: application/json\r\nUser-Agent: wayline-doctor\r\nConnection: close\r\n\r\n"
    );
    stream
        .write_all(request.as_bytes())
        .await
        .map_err(|error| FetchError::Unreadable(error.to_string()))?;
    let mut bytes = Vec::new();
    stream
        .take(1 << 20)
        .read_to_end(&mut bytes)
        .await
        .map_err(|error| FetchError::Unreadable(error.to_string()))?;
    parse_response(&bytes).map_err(FetchError::Unreadable)
}

/// The status and body of an HTTP/1.1 response, undoing chunked transfer encoding.
pub(crate) fn parse_response(bytes: &[u8]) -> Result<(u16, String), String> {
    let end = find(bytes, b"\r\n\r\n").ok_or("the response has no end of headers")?;
    let head = String::from_utf8_lossy(&bytes[..end]);
    let body = &bytes[end + 4..];
    let mut lines = head.split("\r\n");
    let status = lines
        .next()
        .and_then(|line| line.split(' ').nth(1))
        .and_then(|code| code.parse::<u16>().ok())
        .ok_or("the response has no status")?;
    let chunked = lines.any(|line| {
        line.split_once(':').is_some_and(|(name, value)| {
            name.trim().eq_ignore_ascii_case("transfer-encoding")
                && value.to_ascii_lowercase().contains("chunked")
        })
    });
    let body = if chunked {
        unchunk(body)?
    } else {
        body.to_vec()
    };
    let body = String::from_utf8(body).map_err(|_| "the body is not UTF-8")?;
    Ok((status, body))
}

/// Where `needle` first starts in `haystack`.
fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

/// Joins the chunks of a chunked body. Sizes count bytes, so this works on bytes.
fn unchunk(mut rest: &[u8]) -> Result<Vec<u8>, String> {
    let mut body = Vec::new();
    loop {
        let line_end = find(rest, b"\r\n").ok_or("a chunk has no size")?;
        let size_line = String::from_utf8_lossy(&rest[..line_end]);
        let size = usize::from_str_radix(size_line.split(';').next().unwrap_or("").trim(), 16)
            .map_err(|_| "a chunk size is not a number")?;
        let after = &rest[line_end + 2..];
        if size == 0 {
            return Ok(body);
        }
        let chunk = after.get(..size).ok_or("a chunk is cut short")?;
        body.extend_from_slice(chunk);
        rest = after
            .get(size..)
            .and_then(|tail| tail.strip_prefix(b"\r\n"))
            .ok_or("a chunk is cut short")?;
    }
}
