use crate::{FEED_LIMIT, Result, V, json};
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
pub fn download(raw: &str) -> Result<(String, V)> {
    download_as(raw, None)
}
pub fn download_as(raw: &str, device: Option<&str>) -> Result<(String, V)> {
    let mut profile = String::new();
    if let Some(device) = device {
        let id = uuid::Uuid::parse_str(device).map_err(|_| "device")?;
        profile.push_str("user-agent = \"Happ/1.0\"\n");
        for key in ["X-Hwid", "X-Device-Id", "Device-Id", "Hwid"] {
            profile.push_str(&format!("header = \"{key}: {id}\"\n"));
        }
    }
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
            if std::env::args().nth(1).is_some_and(|s| {
                matches!(s.as_str(), "refresh-worker" | "refresh-all" | "refresh-due")
            }) {
                "60"
            } else {
                "12"
            },
            "--connect-timeout",
            "5",
            "--max-filesize",
            &FEED_LIMIT.to_string(),
            "--write-out",
            "\n%{http_code}:%header{subscription-userinfo}",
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
        "{profile}resolve = \"{host}:443:{ip}\"\nurl = \"{url}\""
    );
    let out = child.wait_with_output().map_err(|_| "fetch")?;
    if out.status.code() == Some(63) {
        return Err("oversized");
    }
    if written.is_err() || !out.status.success() {
        return Err("fetch");
    }
    let data = String::from_utf8(out.stdout).map_err(|_| "encoding")?;
    let (body, status) = data.rsplit_once('\n').ok_or("fetch")?;
    let info = status.strip_prefix("200:").ok_or("fetch")?;
    let mut usage = json!({});
    for part in info.split(';') {
        if let Some((key, value)) = part.trim().split_once('=')
            && matches!(key, "upload" | "download" | "total" | "expire")
            && let Ok(n) = value.trim().parse::<u64>()
        {
            usage[key] = json!(n)
        }
    }
    Ok((body.to_owned(), usage))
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
