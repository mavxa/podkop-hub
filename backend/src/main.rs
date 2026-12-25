mod apply;
mod feed;
mod selector;
mod sources;
use base64::prelude::*;
use percent_encoding::percent_decode_str;
use serde_json::{Value as V, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    io::{self, Read},
    process::Command,
};
use url::Url;
const LIMIT: u64 = 2 * 1024 * 1024;
const FEED_LIMIT: u64 = 8 * 1024 * 1024;
type Result<T> = std::result::Result<T, &'static str>;

fn label(raw: &str) -> String {
    let name = percent_decode_str(raw).decode_utf8_lossy();
    if name.contains("://")
        || name.contains('@')
        || name.contains('=')
        || name
            .split(|c: char| !c.is_alphanumeric() && c != '-')
            .any(|w| (w.is_ascii() && w.len() > 24) || uuid::Uuid::parse_str(w).is_ok())
    {
        return String::new();
    }
    name.chars()
        .filter(|c| {
            !c.is_control() && !matches!(*c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
        })
        .take(64)
        .collect()
}
fn region(name: &str) -> String {
    let mut flag = String::new();
    for c in name.chars() {
        if ('🇦'..='🇿').contains(&c) {
            flag.push((b'A' + (c as u32 - '🇦' as u32) as u8) as char);
            if flag.len() == 2 {
                return flag;
            }
        } else {
            flag.clear()
        }
    }
    name.split(|c: char| !c.is_ascii_alphabetic())
        .find(|s| s.len() == 2 && s.chars().all(|c| c.is_ascii_uppercase()))
        .unwrap_or("")
        .into()
}
fn node(mut u: Url, name: &str) -> Result<V> {
    let name = label(name);
    u.set_fragment(None);
    let mut params = BTreeMap::new();
    for (k, v) in u.query_pairs() {
        if params.insert(k.to_string(), v.to_string()).is_some() {
            return Err("duplicate parameter");
        }
    }
    u.set_query(None);
    let mut transport = params
        .get("type")
        .map(String::as_str)
        .unwrap_or("tcp")
        .to_lowercase();
    let hy2 = matches!(u.scheme(), "hy2" | "hysteria2");
    if hy2 {
        transport = "quic".into();
        u.set_scheme("hysteria2").map_err(|_| "scheme")?;
    }
    if transport == "raw" {
        transport = "tcp".into()
    }
    if transport == "splithttp" {
        transport = "xhttp".into()
    }
    params.insert("type".into(), transport.clone());
    if params.get("encryption").is_some_and(|s| s == "none") {
        params.remove("encryption");
    }
    params.retain(|_, v| !v.is_empty());
    let reason = if !matches!(u.scheme(), "vless" | "trojan" | "hysteria2") {
        Some("protocol")
    } else if u.host_str().is_none()
        || u.port().unwrap_or(0) == 0
        || u.username().is_empty()
        || (u.scheme() == "vless" && uuid::Uuid::parse_str(u.username()).is_err())
        || u.password().is_some()
    {
        Some("invalid")
    } else if !hy2 && !matches!(transport.as_str(), "tcp" | "ws" | "grpc" | "xhttp") {
        Some("transport")
    } else if params
        .get("security")
        .is_some_and(|s| !matches!(s.as_str(), "tls" | "none" | "reality"))
    {
        Some("security")
    } else if params.get("security").is_some_and(|s| s == "reality")
        && ["pbk", "sni"]
            .iter()
            .any(|k| params.get(*k).is_none_or(String::is_empty))
    {
        Some("reality")
    } else if transport == "xhttp" {
        if params
            .get("extra")
            .is_some_and(|s| !serde_json::from_str::<V>(s).is_ok_and(|v| v.is_object()))
        {
            Some("extra")
        } else {
            Some("unverified")
        }
    } else {
        None
    };
    u.query_pairs_mut().extend_pairs(params.iter());
    let id = Sha256::digest(u.as_str())
        .iter()
        .take(12)
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    Ok(
        json!({"id":&id[..24],"name":if name.is_empty(){format!("Node {}",&id[..6])}else{name.clone()},"region":region(&name),"protocol":match u.scheme(){"vless"=>"VLESS","trojan"=>"Trojan","hysteria2"=>"Hysteria2",_=>"?"},"transport":if hy2||matches!(transport.as_str(),"tcp"|"ws"|"grpc"|"xhttp"){transport.as_str()}else{"?"},"reason":reason,"enabled":reason.is_none()}),
    )
}
fn xray(item: &V) -> Result<(V, Url)> {
    let supported = |o: &&V| o["protocol"] == "vless" || o["protocol"] == "trojan";
    let multiple = item["outbounds"]
        .as_array()
        .is_some_and(|a| a.iter().filter(supported).count() > 1);
    let out = item["outbounds"]
        .as_array()
        .and_then(|a| a.iter().find(supported))
        .unwrap_or(item);
    let trojan = out["protocol"] == "trojan";
    if out["protocol"] != "vless" && !trojan {
        return Err("no supported outbound");
    }
    let servers = &out["settings"][if trojan { "servers" } else { "vnext" }];
    let server = &servers[0];
    if trojan && server["password"].as_str().is_none_or(str::is_empty) {
        return Err("no supported outbound");
    }
    let user = &server["users"][0];
    let stream = &out["streamSettings"];
    let net = match stream["network"].as_str() {
        None | Some("raw") => "tcp",
        Some(v) => v,
    };
    let security = stream["security"].as_str().unwrap_or("none");
    let tls = &stream[format!("{security}Settings")];
    let opts = if net == "splithttp" && stream["splithttpSettings"].is_null() {
        &stream["xhttpSettings"]
    } else {
        &stream[format!("{net}Settings")]
    };
    let mut u = Url::parse(if trojan {
        "trojan://localhost"
    } else {
        "vless://localhost"
    })
    .unwrap();
    u.set_host(Some(server["address"].as_str().ok_or("address")?))
        .map_err(|_| "address")?;
    u.set_port(Some(
        server["port"]
            .as_u64()
            .and_then(|n| u16::try_from(n).ok())
            .ok_or("port")?,
    ))
    .map_err(|_| "port")?;
    if trojan && (security != "tls" || tls["allowInsecure"] == true) {
        return Err("no supported outbound");
    }
    let password;
    let username = if trojan {
        password = percent_encoding::utf8_percent_encode(
            server["password"].as_str().ok_or("password")?,
            percent_encoding::NON_ALPHANUMERIC,
        )
        .to_string();
        &password
    } else {
        user["id"].as_str().ok_or("id")?
    };
    u.set_username(username).map_err(|_| "id")?;
    {
        let mut q = u.query_pairs_mut();
        q.append_pair("type", net).append_pair("security", security);
        for (key, value) in [
            ("sni", &tls["serverName"]),
            ("fp", &tls["fingerprint"]),
            ("pbk", &tls["publicKey"]),
            ("sid", &tls["shortId"]),
            ("flow", &user["flow"]),
            ("path", &opts["path"]),
            ("host", &opts["host"]),
            ("mode", &opts["mode"]),
            ("serviceName", &opts["serviceName"]),
            ("authority", &opts["authority"]),
            ("spx", &tls["spiderX"]),
        ] {
            if let Some(v) = value.as_str() {
                q.append_pair(key, v);
            }
        }
        if opts["host"].is_null()
            && let Some(host) = opts["headers"]["Host"].as_str()
        {
            q.append_pair("host", host);
        }
        if !opts["extra"].is_null() {
            q.append_pair("extra", &opts["extra"].to_string());
        }
        if let Some(alpn) = tls["alpn"].as_array() {
            q.append_pair(
                "alpn",
                &alpn
                    .iter()
                    .filter_map(V::as_str)
                    .collect::<Vec<_>>()
                    .join(","),
            );
        }
    }
    let mut row = node(
        u.clone(),
        item["remarks"]
            .as_str()
            .or(out["tag"].as_str())
            .unwrap_or(""),
    )?;
    if multiple
        || !out["proxySettings"]["tag"].is_null()
        || !stream["sockopt"]["dialerProxy"].is_null()
        || server["users"].as_array().is_some_and(|a| a.len() > 1)
        || servers.as_array().is_some_and(|a| a.len() > 1)
    {
        row["reason"] = json!("chain");
        row["enabled"] = json!(false);
        // Keep a chained profile distinct from an equivalent standalone first hop.
        let digest = Sha256::digest(if item["outbounds"].is_null() {
            out.to_string()
        } else {
            item["outbounds"].to_string()
        });
        row["id"] = json!(
            digest
                .iter()
                .take(12)
                .map(|b| format!("{b:02x}"))
                .collect::<String>()
        );
    }
    Ok((row, u))
}
fn parse(input: &str) -> Result<Vec<V>> {
    Ok(profiles(input)?.into_iter().map(|(row, _)| row).collect())
}
fn profiles(input: &str) -> Result<Vec<(V, Url)>> {
    let s = input.trim().trim_start_matches('\u{feff}').trim();
    if s.is_empty() || s.len() > FEED_LIMIT as usize {
        return Err("empty or oversized");
    }
    let decoded;
    let s = if s.starts_with(['[', '{']) || s.contains("://") {
        s
    } else {
        let data = s.split_whitespace().collect::<String>();
        decoded = String::from_utf8(
            [
                BASE64_STANDARD,
                BASE64_STANDARD_NO_PAD,
                BASE64_URL_SAFE,
                BASE64_URL_SAFE_NO_PAD,
            ]
            .iter()
            .find_map(|e| e.decode(&data).ok())
            .ok_or("base64")?,
        )
        .map_err(|_| "encoding")?;
        decoded.trim()
    };
    let mut rows = Vec::new();
    if s.starts_with(['[', '{']) {
        let value: V = serde_json::from_str(s).map_err(|_| "json")?;
        for item in value
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or(std::slice::from_ref(&value))
        {
            if rows.len() >= 2000 {
                return Err("too many nodes");
            }
            match xray(item) {
                Ok(row) => rows.push(row),
                Err("no supported outbound")
                    if value.is_array() && item["outbounds"].is_array() =>
                {
                    continue;
                }
                Err(e) => return Err(e),
            }
        }
    } else {
        for line in s
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty() && !l.starts_with('#'))
        {
            if line.len() > 16384 || rows.len() >= 2000 {
                return Err("limit");
            }
            let u = Url::parse(line).map_err(|_| "invalid link")?;
            let name = u.fragment().unwrap_or("").to_string();
            rows.push((node(u.clone(), &name)?, u));
        }
    }
    let mut ids = HashSet::new();
    rows.retain(|(v, _)| ids.insert(v["id"].clone()));
    if rows.is_empty() {
        Err("no nodes")
    } else {
        Ok(rows)
    }
}
fn digest(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .take(12)
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn live() -> Result<V> {
    let out = Command::new("uci")
        .args(["-q", "-d", "\n", "get", "podkop.main.urltest_proxy_links"])
        .output()
        .map_err(|_| "uci")?;
    if !out.status.success() {
        return Err("section");
    }
    let raw = std::str::from_utf8(&out.stdout).map_err(|_| "encoding")?;
    let mut nodes = parse(raw)?;
    sources::restore_labels(&mut nodes);
    for n in &mut nodes {
        n["enabled"] = json!(true);
    }
    let mut active = V::Null;
    let mut selector = V::Null;
    let revision = digest(&std::fs::read("/etc/config/podkop").map_err(|_| "config")?);
    if nodes.len() == raw.lines().count()
        && let Ok(output) = Command::new("podkop")
            .args(["clash_api", "get_proxies"])
            .output()
        && let Ok(data) = serde_json::from_slice::<V>(&output.stdout)
    {
        active = attach_status(&mut nodes, &data["proxies"]);
        selector = data["proxies"]["main-out"]["now"].clone();
    }
    Ok(
        json!({"nodes":nodes,"section":"main","active":active,"selector":selector,"revision":revision}),
    )
}
fn attach_status(nodes: &mut [V], proxies: &V) -> V {
    let group = &proxies["main-urltest-out"];
    let Some(tags) = group["all"].as_array() else {
        return V::Null;
    };
    if tags.len() != nodes.len()
        || tags
            .iter()
            .enumerate()
            .any(|(i, tag)| tag != &format!("main-{}-out", i + 1))
    {
        return V::Null;
    }
    let mut current = &proxies["main-out"]["now"];
    if current == "main-urltest-out" {
        current = &group["now"];
    }
    let mut active = V::Null;
    for (node, tag) in nodes.iter_mut().zip(tags) {
        if tag == current {
            active = node["id"].clone();
        }
        if let Some(ms) = proxies[tag.as_str().unwrap()]["history"]
            .as_array()
            .and_then(|h| h.last())
            .and_then(|v| v["delay"].as_u64())
        {
            node["ms"] = if ms == 0 { json!(-1) } else { json!(ms) };
        }
    }
    active
}
fn run() -> Result<V> {
    let args = std::env::args().skip(1).collect::<Vec<_>>();
    match args.first().map(String::as_str) {
        Some("migrate-labels") => return sources::migrate_labels(),
        Some("migrate-obhodiq") => return sources::migrate(),
        Some("refresh-worker") if args.len() == 3 => return sources::worker(&args[1], &args[2]),
        Some("refresh-all") => return sources::refresh_all(false),
        Some("refresh-due") => return sources::refresh_all(true),
        Some("guard") if args.len() == 2 => return apply::recover(Some(&args[1])),
        Some("recover") => return apply::recover(None),
        Some("watchdog") if args.len() == 2 => return selector::watchdog(&args[1]),
        Some("list") => {
            return Ok(
                json!({"validate_nodes":{"name":"String","ids":"String","revision":"String"},"apply":{"name":"String","ids":"String","revision":"String"},"confirm_apply":{"token":"String"},"revert_apply":{"token":"String"},"list_servers":{},"select":{"id":"String","revision":"String"},"test_batch":{"ids":"String","revision":"String"},"test_latency":{"id":"String","revision":"String"},"confirm":{"token":"String"},"rollback":{"token":"String"},"preview_source":{"url":"String"},"list_sources":{},"add_keys":{"keys":"String"},"remove_key":{"id":"String"},"save_source":{"name":"String","url":"String"},"read_source":{"name":"String"},"set_policy":{"name":"String","hours":"Integer","countries":"String","exclude":"String"},"start_refresh":{"name":"String"},"refresh_status":{"job":"String"},"refresh_source":{"name":"String"},"remove_source":{"name":"String"}}),
            );
        }
        Some("call") if args.get(1).map(String::as_str) == Some("list_servers") => return live(),
        Some("call") if args.len() == 2 => {}
        Some("import" | "preview" | "fetch") => {}
        _ => return Err("expected import or preview"),
    }
    let mut s = String::new();
    io::stdin()
        .take(LIMIT + 1)
        .read_to_string(&mut s)
        .map_err(|_| "stdin")?;
    if s.len() > LIMIT as usize {
        return Err("limit");
    }
    if args[0] == "fetch" || args[0] == "call" {
        let request: V = serde_json::from_str(&s).map_err(|_| "request")?;
        if args[0] == "call" && args[1] != "preview_source" {
            if matches!(
                args[1].as_str(),
                "validate_nodes" | "apply" | "confirm_apply" | "revert_apply"
            ) {
                return apply::run(&args[1], &request);
            }
            if matches!(
                args[1].as_str(),
                "select" | "test_batch" | "test_latency" | "confirm" | "rollback"
            ) {
                return selector::run(&args[1], &request);
            }
            return sources::run(&args[1], &request);
        }
        let (body, usage) = feed::download(request["url"].as_str().ok_or("url")?)?;
        return Ok(json!({"nodes":parse(&body)?,"usage":usage}));
    }
    if args[0] == "import" {
        return Ok(json!({"nodes":parse(&s)?}));
    }
    let request: V = serde_json::from_str(&s).map_err(|_| "request")?;
    let before = parse(request["current"].as_str().ok_or("current")?)?;
    let after = parse(request["candidate"].as_str().ok_or("candidate")?)?;
    let ids = |rows: &[V]| {
        rows.iter()
            .filter(|v| v["enabled"] == true)
            .map(|v| v["id"].clone())
            .collect::<HashSet<_>>()
    };
    let (a, b) = (ids(&before), ids(&after));
    if b.is_empty() {
        return Err("no compatible nodes");
    }
    Ok(
        json!({"section":"main","added":b.difference(&a).count(),"removed":a.difference(&b).count(),"nodes":after}),
    )
}
fn main() {
    match run() {
        Ok(v) => println!("{v}"),
        Err(e) => {
            println!("{}", json!({"error":e}));
            std::process::exit(1)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const LINK: &str = "vless://00000000-0000-4000-8000-000000000001@de.example:443?security=reality&pbk=example&sni=a.example&type=tcp#DE";
    #[test]
    fn feed_size_boundary() {
        let mut feed = format!("{LINK}\n#");
        feed.push_str(&"x".repeat(3 * 1024 * 1024));
        assert_eq!(parse(&feed).unwrap().len(), 1);
        assert!(parse(&"x".repeat(FEED_LIMIT as usize + 1)).is_err());
    }
    #[test]
    fn mixed_protocol_feed() {
        let other = json!({"outbounds":[{"protocol":"trojan"}]});
        let vless = json!({"outbounds":[{"protocol":"vless","settings":{"vnext":[{"address":"example.org","port":443,"users":[{"id":"00000000-0000-4000-8000-000000000001"}]}]}}]});
        assert_eq!(parse(&json!([other, vless]).to_string()).unwrap().len(), 1);
        assert!(parse(&json!([other]).to_string()).is_err());
    }
    #[test]
    fn extra_protocols() {
        let t = json!({"protocol":"trojan","settings":{"servers":[{"address":"example.org","port":443,"password":"p@ss#word"}]},"streamSettings":{"network":"raw","security":"tls","tlsSettings":{"serverName":"example.org"}}});
        let rows = profiles(&t.to_string()).unwrap();
        assert_eq!(rows[0].0["protocol"], "Trojan");
        assert_eq!(rows[0].1.username(), "p%40ss%23word");
        assert!(!rows[0].0.to_string().contains("word"));
        let hy =
            parse("hy2://demo@example.org:443#one\nhysteria2://demo@example.org:443#two").unwrap();
        assert_eq!(hy.len(), 1);
        assert_eq!(hy[0]["transport"], "quic");
    }
    #[test]
    fn identity() {
        assert_eq!(label("🇷🇺 Санкт-Петербург"), "🇷🇺 Санкт-Петербург");
        let id = |s: &str| parse(s).unwrap()[0]["id"].clone();
        assert_eq!(
            id(LINK),
            id(&LINK.replace("#DE", "&encryption=none&sid=#x"))
        );
        assert_eq!(id(LINK), id(&LINK.replace("#DE", "#New")));
        for (a, b) in [
            ("443", "8443"),
            ("tcp", "grpc"),
            ("example&sni", "rotated&sni"),
            ("a.example", "b.example"),
            ("#", "&path=/a#"),
        ] {
            assert_ne!(id(LINK), id(&LINK.replace(a, b)))
        }
        let data = parse(&BASE64_STANDARD.encode(LINK)).unwrap();
        assert_eq!(data, parse(LINK).unwrap());
        assert!(!json!(data).to_string().contains("example"));
    }
    #[test]
    fn chain_is_not_a_single_server() {
        let mut v: V = serde_json::from_str(include_str!("../../tests/xray.json")).unwrap();
        let first = v["outbounds"][0].clone();
        v["outbounds"].as_array_mut().unwrap().push(first);
        let (row, _) = xray(&v).unwrap();
        assert_eq!(row["reason"], "chain");
        assert_eq!(row["enabled"], false);
    }
    #[test]
    fn matches_only_ordered_tags() {
        let mut nodes = vec![json!({"id":"a"}), json!({"id":"b"})];
        let mut api = json!({"main-out":{"now":"main-urltest-out"},"main-urltest-out":{"now":"main-2-out","all":["main-1-out","main-2-out"]},"main-2-out":{"history":[{"delay":0}]}});
        assert_eq!(attach_status(&mut nodes, &api), "b");
        assert_eq!(nodes[1]["ms"], -1);
        api["main-urltest-out"]["all"] = json!(["main-2-out", "main-1-out"]);
        assert_eq!(attach_status(&mut nodes, &api), V::Null);
    }
    #[test]
    fn formats() {
        let s = LINK
            .replace("tcp", "splithttp")
            .replace("#", "&extra=%7B%7D#");
        assert_eq!(parse(&s).unwrap()[0]["reason"], "unverified");
        assert_eq!(
            parse(&s.replace("%7B%7D", "%257B%257D")).unwrap()[0]["reason"],
            "extra"
        );
        for s in ["", "[]", "bad data", "{}"] {
            assert!(parse(s).is_err())
        }
        let j = include_str!("../../tests/xray.json");
        assert_eq!(parse(j).unwrap()[0]["transport"], "grpc");
    }
}
