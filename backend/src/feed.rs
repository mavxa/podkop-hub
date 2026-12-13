use crate::{LIMIT, Result};
use std::{
    io::Write,
    net::{Ipv4Addr, ToSocketAddrs},
    process::{Command, Stdio},
};
use url::Url;

fn public(ip: Ipv4Addr) -> bool {
    !ip.is_private()
        && !ip.is_loopback()
        && !ip.is_link_local()
        && !ip.is_documentation()
        && !matches!(
            ip.octets(),
            [0 | 224..=255, ..]
                | [100, 64..=127, ..]
                | [192, 0, 0, _]
                | [192, 88, 99, _]
                | [198, 18..=19, ..]
        )
}
fn endpoint(raw: &str) -> Result<Url> {
    if raw.len() > 4096 || raw.contains(['\n', '\r', '"', '\\']) {
        return Err("url");
    }
    let u = Url::parse(raw).map_err(|_| "url")?;
    if u.scheme() != "https"
        || !u.username().is_empty()
        || u.password().is_some()
        || u.port().is_some()
        || u.fragment().is_some()
        || u.domain().is_none()
    {
        return Err("url");
    }
    Ok(u)
}
pub fn download(raw: &str) -> Result<String> {
    let url = endpoint(raw)?;
    let host = url.domain().ok_or("host")?;
    let ip = (host, 443)
        .to_socket_addrs()
        .map_err(|_| "dns")?
        .find_map(|a| match a.ip() {
            std::net::IpAddr::V4(v) if public(v) => Some(v),
            _ => None,
        })
        .ok_or("destination")?;
    // Pin the checked address. Reject redirects, proxies and curlrc overrides.
    let mut child = Command::new("curl")
        .args([
            "-q",
            "-s",
            "--globoff",
            "--proto",
            "=https",
            "--noproxy",
            "*",
            "--max-time",
            "12",
            "--connect-timeout",
            "5",
            "--max-filesize",
            &LIMIT.to_string(),
            "--write-out",
            "%{http_code}",
            "--config",
            "-",
        ])
        .stdin(Stdio::piped())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| "curl")?;
    let written = writeln!(
        child.stdin.take().ok_or("stdin")?,
        "resolve = \"{host}:443:{ip}\"\nurl = \"{url}\""
    );
    let out = child.wait_with_output().map_err(|_| "fetch")?;
    if written.is_err() || !out.status.success() || !out.stdout.ends_with(b"200") {
        return Err("fetch");
    }
    let mut data = out.stdout;
    data.truncate(data.len() - 3);
    String::from_utf8(data).map_err(|_| "encoding")
}
#[test]
fn rejects_local_and_config_injection() {
    for s in [
        "http://example.org",
        "https://127.0.0.1",
        "https://user@example.com",
        "https://example.com:8443",
        "https://example.com/\noutput=x",
    ] {
        assert!(endpoint(s).is_err())
    }
    for ip in [
        "127.0.0.1",
        "10.0.0.1",
        "172.16.0.1",
        "169.254.169.254",
        "100.88.2.3",
        "224.0.0.1",
    ] {
        assert!(!public(ip.parse().unwrap()))
    }
    assert!(public("1.1.1.1".parse().unwrap()))
}
