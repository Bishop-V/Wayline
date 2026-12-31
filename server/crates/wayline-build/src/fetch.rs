//! Downloads the OpenStreetMap extract, again only when the server says it changed.
//!
//! The extract is the one thing `wayline data sync` downloads. It asks with the `ETag` and
//! `Last-Modified` of the copy it has, so an unchanged extract costs one small request, and it
//! writes a new copy under a temporary name, so a cut-short download never replaces a whole one.

use std::{
    fs,
    io::Write as _,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use anyhow::Context as _;
use serde::{Deserialize, Serialize};

use crate::stage::{RemoveFileOnDrop, write_atomically};

/// The downloaded extract, in the folder given to [`download_extract`].
pub const EXTRACT_FILE: &str = "extract.osm.pbf";
/// What the server said about the copy on disk, beside it.
const RECORD_FILE: &str = "extract.json";

/// The `User-Agent` sent with the download.
const USER_AGENT: &str = concat!(
    "Wayline/",
    env!("CARGO_PKG_VERSION"),
    " (+https://github.com/Bishop-V/Wayline)"
);

/// How long the extract's server may send nothing before the download is given up on. There is
/// no limit on the whole download, which can be large and slow.
const IDLE_LIMIT: Duration = Duration::from_secs(120);

/// What happened to the extract.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fetched {
    /// A new copy was downloaded.
    Downloaded,
    /// The server said the copy on disk is current.
    Unchanged,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Record {
    url: String,
    etag: Option<String>,
    last_modified: Option<String>,
    size: u64,
}

/// Downloads the extract at `url` into `folder` as [`EXTRACT_FILE`], unless the copy there is
/// current. Gives the file's path and whether it changed.
pub fn download_extract(url: &str, folder: &Path) -> anyhow::Result<(PathBuf, Fetched)> {
    download_cached(url, folder, EXTRACT_FILE, RECORD_FILE)
}

/// Downloads `url` into `folder/file_name`, storing conditional-request metadata in
/// `folder/record_name` so unchanged files are not downloaded again.
pub fn download_cached(
    url: &str,
    folder: &Path,
    file_name: &str,
    record_name: &str,
) -> anyhow::Result<(PathBuf, Fetched)> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?
        .block_on(download(url, folder, file_name, record_name, IDLE_LIMIT))
}

async fn download(
    url: &str,
    folder: &Path,
    file_name: &str,
    record_name: &str,
    idle_limit: Duration,
) -> anyhow::Result<(PathBuf, Fetched)> {
    fs::create_dir_all(folder).with_context(|| format!("creating {}", folder.display()))?;
    let path = folder.join(file_name);
    let record_path = folder.join(record_name);
    let known: Option<Record> = fs::read(&record_path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .filter(|record: &Record| {
            record.url == url && fs::metadata(&path).is_ok_and(|meta| meta.len() == record.size)
        });

    install_tls_provider();
    let client = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .connect_timeout(Duration::from_secs(30))
        .read_timeout(idle_limit)
        .redirect(https_redirects())
        .build()
        .context("setting up the download")?;
    let mut request = client.get(url);
    if let Some(known) = &known {
        if let Some(etag) = &known.etag {
            request = request.header(reqwest::header::IF_NONE_MATCH, etag);
        }
        if let Some(modified) = &known.last_modified {
            request = request.header(reqwest::header::IF_MODIFIED_SINCE, modified);
        }
    }
    let mut response = request
        .send()
        .await
        .with_context(|| format!("downloading {url}"))?;
    let status = response.status();
    if status == reqwest::StatusCode::NOT_MODIFIED && known.is_some() {
        tracing::info!(url, "the extract hasn't changed");
        crate::progress::emit(crate::progress::Event::TransferUnchanged { label: file_name });
        return Ok((path, Fetched::Unchanged));
    }
    if !status.is_success() {
        anyhow::bail!("downloading {url}: the server answered {status}");
    }

    let header = |name| {
        response
            .headers()
            .get(name)
            .and_then(|value: &reqwest::header::HeaderValue| value.to_str().ok())
            .map(str::to_owned)
    };
    let etag = header(reqwest::header::ETAG);
    let last_modified = header(reqwest::header::LAST_MODIFIED);
    let expected = response.content_length();
    tracing::info!(url, bytes = expected, "downloading the extract");
    crate::progress::emit(crate::progress::Event::TransferStart {
        label: file_name,
        total: expected,
        index: None,
    });
    let started = Instant::now();

    let mut part = path.as_os_str().to_owned();
    part.push(".part");
    let part = PathBuf::from(part);
    let _ = fs::remove_file(&part);
    let mut cleanup = RemoveFileOnDrop::new(part.clone());
    let mut file =
        fs::File::create(&part).with_context(|| format!("creating {}", part.display()))?;
    let mut size = 0_u64;
    let mut reported = Instant::now();
    while let Some(chunk) = response
        .chunk()
        .await
        .with_context(|| format!("downloading {url}"))?
    {
        file.write_all(&chunk)
            .with_context(|| format!("writing {}", part.display()))?;
        size += chunk.len() as u64;
        crate::progress::emit(crate::progress::Event::TransferProgress {
            downloaded: size,
            total: expected,
        });
        if reported.elapsed() > Duration::from_secs(30) {
            tracing::info!(bytes = size, of = expected, "still downloading");
            reported = Instant::now();
        }
    }
    if let Some(expected) = expected
        && expected != size
    {
        anyhow::bail!("downloading {url}: got {size} bytes of {expected}");
    }
    file.sync_all()
        .with_context(|| format!("flushing {}", part.display()))?;
    drop(file);
    fs::rename(&part, &path).with_context(|| format!("moving {} into place", path.display()))?;
    cleanup.disarm();
    let elapsed = started.elapsed().as_secs_f64();
    tracing::info!(bytes = size, seconds = elapsed, "downloaded the extract");
    crate::progress::emit(crate::progress::Event::TransferDone {
        label: file_name,
        bytes: size,
        seconds: elapsed,
    });

    let record = Record {
        url: url.to_owned(),
        etag,
        last_modified,
        size,
    };
    write_atomically(&record_path, |part| {
        fs::write(part, serde_json::to_vec_pretty(&record)?)?;
        Ok(())
    })?;
    Ok((path, Fetched::Downloaded))
}

/// How big the file at `url` is, when its server says, without downloading it.
pub fn content_length(url: &str) -> anyhow::Result<Option<u64>> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?
        .block_on(async {
            install_tls_provider();
            let response = reqwest::Client::builder()
                .user_agent(USER_AGENT)
                .connect_timeout(Duration::from_secs(30))
                .timeout(Duration::from_secs(60))
                .redirect(https_redirects())
                .build()
                .context("setting up the request")?
                .head(url)
                .send()
                .await
                .with_context(|| format!("asking for the size of {url}"))?;
            let status = response.status();
            anyhow::ensure!(status.is_success(), "{url}: the server answered {status}");
            // A HEAD answer has no body, so the length is read from its header.
            Ok(response
                .headers()
                .get(reqwest::header::CONTENT_LENGTH)
                .and_then(|value| value.to_str().ok()?.parse().ok()))
        })
}

/// Downloads a small file, such as a GeoJSON outline, into memory, up to `limit` bytes.
pub fn download_small(url: &str, limit: usize) -> anyhow::Result<Vec<u8>> {
    let without_query = url
        .split_once('#')
        .map_or(url, |(before, _)| before)
        .split_once('?')
        .map_or_else(
            || url.split_once('#').map_or(url, |(before, _)| before),
            |(before, _)| before,
        );
    let label = without_query
        .rsplit('/')
        .next()
        .filter(|name| !name.is_empty() && !name.contains('@') && !name.contains(':'))
        .unwrap_or("download");
    download_small_progress(url, limit, label)
}

/// Downloads a file into memory up to `limit` bytes, emitting transfer progress events labeled
/// with `label` when a reporter is installed.
pub fn download_small_progress(url: &str, limit: usize, label: &str) -> anyhow::Result<Vec<u8>> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?
        .block_on(async {
            install_tls_provider();
            let client = reqwest::Client::builder()
                .user_agent(USER_AGENT)
                .connect_timeout(Duration::from_secs(30))
                .timeout(Duration::from_secs(300))
                .redirect(https_redirects())
                .build()
                .context("setting up the download")?;
            let mut response = client
                .get(url)
                .send()
                .await
                .with_context(|| format!("downloading {url}"))?;
            let status = response.status();
            if !status.is_success() {
                anyhow::bail!("downloading {url}: the server answered {status}");
            }
            let expected = response.content_length();
            crate::progress::emit(crate::progress::Event::TransferStart {
                label,
                total: expected,
                index: None,
            });
            let started = Instant::now();
            let mut body = Vec::new();
            while let Some(chunk) = response
                .chunk()
                .await
                .with_context(|| format!("downloading {url}"))?
            {
                body.extend_from_slice(&chunk);
                if body.len() > limit {
                    anyhow::bail!("downloading {url}: larger than {limit} bytes");
                }
                crate::progress::emit(crate::progress::Event::TransferProgress {
                    downloaded: body.len() as u64,
                    total: expected,
                });
            }
            crate::progress::emit(crate::progress::Event::TransferDone {
                label,
                bytes: body.len() as u64,
                seconds: started.elapsed().as_secs_f64(),
            });
            Ok(body)
        })
}

/// Downloads each `(url, path)` pair to its path, `concurrency` at a time, writing an empty file
/// when the server has no such file (404). Gives how many were downloaded and how many were
/// empty. Each file is written under a temporary name first.
pub fn download_files(
    jobs: Vec<(String, PathBuf)>,
    concurrency: usize,
) -> anyhow::Result<(usize, usize)> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?
        .block_on(async {
            install_tls_provider();
            let client = reqwest::Client::builder()
                .user_agent(USER_AGENT)
                .connect_timeout(Duration::from_secs(30))
                .timeout(Duration::from_secs(120))
                .redirect(https_redirects())
                .build()
                .context("setting up the download")?;
            let limit = std::sync::Arc::new(tokio::sync::Semaphore::new(concurrency.max(1)));
            let mut tasks = tokio::task::JoinSet::new();
            for (url, path) in jobs {
                let client = client.clone();
                let limit = limit.clone();
                tasks.spawn(async move {
                    let _turn = limit.acquire_owned().await?;
                    let response = client
                        .get(&url)
                        .send()
                        .await
                        .with_context(|| format!("downloading {url}"))?;
                    let status = response.status();
                    let body = if status == reqwest::StatusCode::NOT_FOUND {
                        None
                    } else if status.is_success() {
                        Some(
                            response
                                .bytes()
                                .await
                                .with_context(|| format!("downloading {url}"))?,
                        )
                    } else {
                        anyhow::bail!("downloading {url}: the server answered {status}");
                    };
                    let found = body.is_some();
                    write_atomically(&path, |part| {
                        fs::write(part, body.as_deref().unwrap_or_default())?;
                        Ok(())
                    })?;
                    anyhow::Ok(found)
                });
            }
            let (mut downloaded, mut empty) = (0, 0);
            while let Some(result) = tasks.join_next().await {
                if result.context("a download stopped")?? {
                    downloaded += 1;
                } else {
                    empty += 1;
                }
            }
            Ok((downloaded, empty))
        })
}

/// Puts rustls's *ring* provider in place, if none is yet. The server's HTTP client explains
/// why it is *ring*.
#[allow(deprecated)]
pub(crate) fn install_tls_provider() {
    let _ = rustls::crypto::ring::default_provider().install_default();
}

/// Follows up to five redirects, never from `https` to anything else.
pub(crate) fn https_redirects() -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(|attempt| {
        let secure_start = attempt
            .previous()
            .first()
            .is_some_and(|url| url.scheme() == "https");
        if attempt.previous().len() > 5 {
            attempt.error("more than five redirects")
        } else if secure_start && attempt.url().scheme() != "https" {
            attempt.error("a redirect away from https")
        } else {
            attempt.follow()
        }
    })
}

#[cfg(test)]
mod tests {
    use std::{
        io::{Read as _, Write as _},
        net::TcpListener,
        sync::mpsc,
        thread,
    };

    use super::*;

    /// Downloads from a server that sends `answer` and then nothing, keeping the connection
    /// open, and gives the error.
    fn download_from_a_stalled_server(answer: &'static str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").expect("a free port");
        let address = listener.local_addr().expect("an address");
        let (done, wait) = mpsc::channel::<()>();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("a connection");
            let _ = stream.read(&mut [0_u8; 1024]);
            stream.write_all(answer.as_bytes()).expect("to answer");
            let _ = wait.recv_timeout(Duration::from_secs(20));
        });
        let folder = std::env::temp_dir().join(format!(
            "wayline-stalled-{}-{}",
            std::process::id(),
            address.port()
        ));

        let started = Instant::now();
        let error = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("a runtime")
            .block_on(download(
                &format!("http://{address}/region.osm.pbf"),
                &folder,
                EXTRACT_FILE,
                RECORD_FILE,
                Duration::from_millis(200),
            ))
            .expect_err("a stalled download fails");

        assert!(
            started.elapsed() < Duration::from_secs(10),
            "it gave up only when the server did"
        );
        assert!(!folder.join(EXTRACT_FILE).exists());
        assert!(!folder.join(format!("{EXTRACT_FILE}.part")).exists());
        let _ = done.send(());
        server.join().expect("the server ends");
        let _ = fs::remove_dir_all(folder);
        format!("{error:#}")
    }

    #[test]
    fn gives_up_when_the_server_never_answers() {
        let error = download_from_a_stalled_server("");
        assert!(error.contains("timed out"), "{error}");
    }

    #[test]
    fn gives_up_when_the_download_stops_part_way() {
        let error =
            download_from_a_stalled_server("HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nabc");
        assert!(error.contains("timed out"), "{error}");
    }
}
