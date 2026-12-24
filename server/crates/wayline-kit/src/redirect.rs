//! Following a redirect to another host, for the few services that hand their downloads to one,
//! as open data sites do with file storage.
//!
//! The first host gets the request as the module built it. Every later one gets a new request
//! with only the headers in [`goes_along`], so an API key set for the service stays with it.
//! A later host must be on the public internet: the answer to a redirect is chosen by someone
//! else, and must not reach this machine or its network.

use std::{
    error::Error,
    fmt,
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
};

use reqwest::{
    ClientBuilder, Method, Response, Url,
    dns::{Addrs, Name, Resolve, Resolving},
    header::{ACCEPT, HeaderMap, IF_MODIFIED_SINCE, IF_NONE_MATCH, LOCATION},
    redirect::Policy,
};

use crate::http::UpstreamError;

/// The most redirects followed after the first host's own.
const MOST_HOPS: usize = 5;

/// How calls go on to another host.
pub(crate) struct Elsewhere {
    client: reqwest::Client,
    /// Whether a redirect from the first address to the second may be followed.
    allowed: fn(&Url, &Url) -> bool,
}

impl Elsewhere {
    /// Follows redirects from https to https on public hosts. `client` comes from
    /// [`public_only`].
    pub(crate) fn new(client: reqwest::Client) -> Self {
        Self {
            client,
            allowed: is_public_https,
        }
    }

    /// Sends a request with `first`, then follows where the answers point.
    pub(crate) async fn send(
        &self,
        first: &reqwest::Client,
        builder: reqwest::RequestBuilder,
    ) -> Result<Response, UpstreamError> {
        let request = builder.build().map_err(UpstreamError::from_reqwest)?;
        let is_get = request.method() == Method::GET;
        let headers = goes_along(request.headers());
        let mut response = first
            .execute(request)
            .await
            .map_err(UpstreamError::from_reqwest)?;
        let mut hops = 0;
        while let Some(next) = target(&response) {
            if !is_get || hops == MOST_HOPS || !(self.allowed)(response.url(), &next) {
                return Err(UpstreamError::Redirect);
            }
            hops += 1;
            response = self
                .client
                .get(next)
                .headers(headers.clone())
                .send()
                .await
                .map_err(UpstreamError::from_reqwest)?;
        }
        Ok(response)
    }
}

/// Sets a client up for [`Elsewhere`]: it follows nothing by itself and connects to no host
/// name that leads to a private address.
pub(crate) fn public_only(builder: ClientBuilder) -> ClientBuilder {
    builder.redirect(Policy::none()).dns_resolver(PublicOnly)
}

/// The headers another host may see: what kind of answer is wanted, and which one is already
/// here, so an unchanged file isn't sent again.
fn goes_along(headers: &HeaderMap) -> HeaderMap {
    [ACCEPT, IF_NONE_MATCH, IF_MODIFIED_SINCE]
        .into_iter()
        .filter_map(|name| {
            let value = headers.get(&name)?.clone();
            Some((name, value))
        })
        .collect()
}

/// Where a redirect points, or nothing for any other answer.
fn target(response: &Response) -> Option<Url> {
    if !matches!(response.status().as_u16(), 301 | 302 | 303 | 307 | 308) {
        return None;
    }
    let location = response.headers().get(LOCATION)?.to_str().ok()?;
    response.url().join(location).ok()
}

/// The rule for a redirect. A host name is checked again when it is looked up.
fn is_public_https(from: &Url, to: &Url) -> bool {
    from.scheme() == "https"
        && to.scheme() == "https"
        && to.host_str().is_some_and(|host| {
            host.trim_matches(['[', ']'])
                .parse::<IpAddr>()
                .map_or(true, is_public)
        })
}

/// Whether an address is on the public internet, and not this machine, its network or a range
/// kept for special uses.
fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => is_public_v4(ip),
        IpAddr::V6(ip) => is_public_v6(ip),
    }
}

fn is_public_v4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    !(ip.is_private()
        || ip.is_loopback()
        || ip.is_link_local()
        || ip.is_documentation()
        || a == 0
        // Shared by a provider's customers.
        || (a == 100 && (64..128).contains(&b))
        // Protocol assignments, and benchmarks.
        || (a == 192 && b == 0 && c == 0)
        || (a == 198 && (b == 18 || b == 19))
        // Multicast, reserved and broadcast.
        || a >= 224)
}

fn is_public_v6(ip: Ipv6Addr) -> bool {
    if let Some(ip) = ip.to_ipv4_mapped() {
        return is_public_v4(ip);
    }
    let [a, b, c, d, e, f, g, h] = ip.segments();
    if [a, b, c, d, e, f] == [0x64, 0xff9b, 0, 0, 0, 0] {
        // An IPv4 address as a network with only IPv6 reaches it.
        let [[g1, g2], [h1, h2]] = [g.to_be_bytes(), h.to_be_bytes()];
        return is_public_v4(Ipv4Addr::new(g1, g2, h1, h2));
    }
    // Global addresses, without documentation and the tunnels that carry an IPv4 address.
    a & 0xe000 == 0x2000
        && !(a == 0x2001 && (b == 0 || b == 0xdb8))
        && a != 0x2002
        && !(a == 0x3fff && b < 0x1000)
}

/// Looks host names up and keeps only public addresses. The connection uses the addresses
/// checked here, so a name can't change between the check and the call.
#[derive(Debug)]
struct PublicOnly;

impl Resolve for PublicOnly {
    fn resolve(&self, name: Name) -> Resolving {
        Box::pin(public_addresses(name))
    }
}

async fn public_addresses(name: Name) -> Result<Addrs, Box<dyn Error + Send + Sync>> {
    let addresses: Vec<SocketAddr> = tokio::net::lookup_host((name.as_str(), 0))
        .await?
        .filter(|address| is_public(address.ip()))
        .collect();
    if addresses.is_empty() {
        return Err(Box::new(NotPublic));
    }
    Ok(Box::new(addresses.into_iter()))
}

/// A host name that leads only to private addresses.
#[derive(Debug)]
struct NotPublic;

impl fmt::Display for NotPublic {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("the host has no public address")
    }
}

impl Error for NotPublic {}

/// Whether a call failed because its host has no public address.
pub(crate) fn was_not_public(error: &reqwest::Error) -> bool {
    let mut cause = error.source();
    while let Some(error) = cause {
        if error.is::<NotPublic>() {
            return true;
        }
        cause = error.source();
    }
    false
}

#[cfg(test)]
mod tests {
    use std::{
        net::IpAddr,
        sync::{Arc, Mutex, PoisonError},
    };

    use axum::{
        Router,
        extract::{Path, State},
        http::{
            HeaderMap, StatusCode,
            header::{AUTHORIZATION, HeaderName, HeaderValue, IF_NONE_MATCH, LOCATION},
        },
        response::{IntoResponse, Response},
        routing::get,
    };
    use reqwest::Url;
    use tokio::net::TcpListener;

    use super::{Elsewhere, is_public, is_public_https, public_only};
    use crate::{
        Metrics,
        http::{Upstream, UpstreamError, UpstreamSettings, client_builder, same_host_redirects},
    };

    const API_KEY: HeaderName = HeaderName::from_static("x-api-key");

    /// Which file was asked for under which host name, with which headers.
    type Calls = Arc<Mutex<Vec<(String, HeaderMap)>>>;

    /// A made-up site. `/feed` answers 302 to the same server under another name, which is
    /// another host, and that answers 303 to the file. `/loop` never ends.
    async fn site() -> (String, Calls) {
        async fn answer(
            State((calls, away)): State<(Calls, String)>,
            Path(path): Path<String>,
            headers: HeaderMap,
        ) -> Response {
            let (status, next) = match path.as_str() {
                "feed" => (StatusCode::FOUND, "storage"),
                "storage" => (StatusCode::SEE_OTHER, "file"),
                "loop" => (StatusCode::SEE_OTHER, "loop"),
                _ => (StatusCode::OK, ""),
            };
            calls
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .push((path, headers));
            if next.is_empty() {
                return "the file".into_response();
            }
            (status, [(LOCATION, format!("{away}/{next}"))]).into_response()
        }
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = listener.local_addr().expect("address").port();
        let calls = Calls::default();
        let app = Router::new()
            .route("/{path}", get(answer))
            .with_state((Arc::clone(&calls), format!("http://localhost:{port}")));
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://127.0.0.1:{port}"), calls)
    }

    fn upstream(elsewhere: Elsewhere) -> Upstream {
        let first = client_builder()
            .redirect(same_host_redirects())
            .no_proxy()
            .build()
            .expect("client");
        Upstream::new(
            "fake",
            first,
            Some(elsewhere),
            &UpstreamSettings::default(),
            Arc::new(Metrics::default()),
        )
    }

    /// The real client, which refuses this machine's own address.
    fn guarded() -> reqwest::Client {
        public_only(client_builder())
            .no_proxy()
            .build()
            .expect("client")
    }

    /// Lets a test reach the made-up site, which has neither https nor a public address.
    fn anywhere() -> Elsewhere {
        Elsewhere {
            client: client_builder()
                .redirect(reqwest::redirect::Policy::none())
                .no_proxy()
                .build()
                .expect("client"),
            allowed: |_, _| true,
        }
    }

    fn paths(calls: &Calls) -> Vec<String> {
        calls
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .iter()
            .map(|(path, _)| path.clone())
            .collect()
    }

    #[tokio::test]
    async fn follows_to_another_host_and_leaves_the_key_behind() {
        let (base, calls) = site().await;
        let answer = upstream(anywhere())
            .get(&format!("{base}/feed"))
            .header(API_KEY, HeaderValue::from_static("secret"))
            .header(AUTHORIZATION, HeaderValue::from_static("Bearer secret"))
            .header(IF_NONE_MATCH, HeaderValue::from_static("\"seen\""))
            .send()
            .await
            .expect("answer")
            .ok()
            .expect("success");
        assert_eq!(answer.body().as_ref(), b"the file");
        assert_eq!(paths(&calls), ["feed", "storage", "file"]);

        let calls = calls.lock().unwrap_or_else(PoisonError::into_inner);
        for (path, headers) in calls.iter() {
            let is_first = path == "feed";
            assert_eq!(headers.contains_key(API_KEY), is_first, "{path}");
            assert_eq!(headers.contains_key(AUTHORIZATION), is_first, "{path}");
            assert!(headers.contains_key(IF_NONE_MATCH), "{path}");
            assert!(!headers.contains_key("referer"), "{path}");
        }
    }

    #[tokio::test]
    async fn refuses_a_redirect_without_https() {
        let (base, calls) = site().await;
        let error = upstream(Elsewhere::new(guarded()))
            .get(&format!("{base}/feed"))
            .send()
            .await
            .expect_err("refused");
        assert_eq!(error, UpstreamError::Redirect);
        assert_eq!(paths(&calls), ["feed"]);
    }

    #[tokio::test]
    async fn refuses_a_host_name_that_leads_to_a_private_address() {
        let (base, calls) = site().await;
        let elsewhere = Elsewhere {
            client: guarded(),
            allowed: |_, _| true,
        };
        let error = upstream(elsewhere)
            .get(&format!("{base}/feed"))
            .send()
            .await
            .expect_err("refused");
        assert_eq!(error, UpstreamError::Redirect);
        assert_eq!(paths(&calls), ["feed"]);
    }

    #[tokio::test]
    async fn gives_up_on_a_loop() {
        let (base, calls) = site().await;
        let error = upstream(anywhere())
            .get(&format!("{base}/loop"))
            .send()
            .await
            .expect_err("refused");
        assert_eq!(error, UpstreamError::Redirect);
        assert_eq!(paths(&calls).len(), 1 + super::MOST_HOPS);
    }

    #[test]
    fn allows_only_https_to_public_hosts() {
        let allowed = |from: &str, to: &str| {
            is_public_https(
                &Url::parse(from).expect("address"),
                &Url::parse(to).expect("address"),
            )
        };
        let feed = "https://data.example/feed";
        assert!(allowed(feed, "https://files.example/feed"));
        assert!(allowed(feed, "https://1.1.1.1/feed"));
        assert!(!allowed(feed, "http://files.example/feed"));
        assert!(!allowed("http://data.example/", "https://files.example/"));
        assert!(!allowed(feed, "file:///etc/passwd"));
        for host in ["127.0.0.1", "127.1", "2130706433", "[::1]", "10.0.0.8"] {
            assert!(!allowed(feed, &format!("https://{host}/")), "{host}");
        }
    }

    #[test]
    fn knows_public_addresses() {
        let public = |ip: &str| is_public(ip.parse::<IpAddr>().expect("address"));
        for ip in [
            "1.1.1.1",
            "100.128.0.1",
            "172.32.0.1",
            "2606:4700:4700::1111",
            "::ffff:1.1.1.1",
            "64:ff9b::101:101",
        ] {
            assert!(public(ip), "{ip}");
        }
        for ip in [
            "0.0.0.0",
            "10.1.2.3",
            "100.64.0.1",
            "127.0.0.1",
            "169.254.169.254",
            "172.16.0.1",
            "192.168.1.1",
            "198.18.0.1",
            "224.0.0.1",
            "255.255.255.255",
            "::",
            "::1",
            "::ffff:127.0.0.1",
            "64:ff9b::7f00:1",
            "2002:7f00:1::",
            "2001:db8::1",
            "fc00::1",
            "fe80::1",
            "ff02::1",
        ] {
            assert!(!public(ip), "{ip}");
        }
    }
}
