use std::net::IpAddr;

use crate::Private;

/// The address a request came from, as the server worked it out: the connection's, or behind a
/// proxy on the same machine, the address the proxy passed on.
///
/// The server puts one in every request's extensions. Modules read it with
/// `Extension<Visitor>` for their own limits, such as sign-in attempts. It is private: use it
/// only as a key in memory, never in a log, a metric or storage.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Visitor(pub Private<IpAddr>);
