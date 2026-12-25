use crate::{Result, V, json, live, selector, sources};
use std::{
    collections::HashSet,
    fs::{self, OpenOptions},
    io::Write,
    os::unix::fs::OpenOptionsExt,
    path::Path,
    process::{Command, Stdio},
    time::Duration,
};

const FILE: &str = "/etc/config/podkop";
const ROOT: &str = "/etc/podkop-hub";
const PENDING: &str = "/etc/podkop-hub/.pending";
const BACKUP: &str = "/etc/podkop-hub/.previous";
const STAGE: &str = "/etc/podkop-hub/podkop";
fn save(path: &str, bytes: &[u8]) -> Result<()> {
    let tmp = format!("{path}.new");
    let mut f = OpenOptions::new()
        .create(true)
        .truncate(true)
        .write(true)
        .mode(0o600)
        .open(&tmp)
        .map_err(|_| "storage")?;
    f.write_all(bytes)
        .and_then(|_| f.sync_all())
        .and_then(|_| fs::rename(tmp, path))
        .map_err(|_| "storage")
}
fn no_changes() -> Result<()> {
    let o = Command::new("uci")
        .args(["changes", "podkop"])
        .output()
        .map_err(|_| "uci")?;
    if !o.status.success() || !o.stdout.is_empty() {
        return Err("uncommitted");
    }
    Ok(())
}
fn link(mut u: url::Url) -> Result<String> {
    u.set_fragment(None);
    if !matches!(u.scheme(), "vless" | "trojan" | "hy2" | "hysteria2")
        || u.as_str().contains(['\'', '"', '\\', '`', '$', '\n', '\r'])
        || u.as_str().len() > 16384
    {
        return Err("link");
    }
    Ok(u.into())
}
const MASK_WARNING: &[u8] = b"warning: fm (finalmask): the delays of the fragment mask are not applied, a pause of this host is not a link's to set";
fn valid_diagnostics(stderr: &[u8]) -> bool {
    stderr.is_empty() || stderr.strip_suffix(b"\n").unwrap_or(stderr) == MASK_WARNING
}
#[test]
fn only_known_mask_warning_is_nonfatal() {
    assert!(valid_diagnostics(b""));
    assert!(valid_diagnostics(MASK_WARNING));
    assert!(!valid_diagnostics(
        &[MASK_WARNING, b"\nother warning"].concat()
    ));
}
fn check(raw: &str) -> Result<()> {
    let mut child = Command::new("sing-box")
        .args(["tools", "decode-link", "--compact"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| "engine")?;
    let write = child.stdin.take().ok_or("stdin")?.write_all(raw.as_bytes());
    let out = child.wait_with_output().map_err(|_| "decode")?;
    if write.is_err() || !out.status.success() || !valid_diagnostics(&out.stderr) {
        return Err("unsupported");
    }
    let decoded: V = serde_json::from_slice(&out.stdout).map_err(|_| "decode")?;
    let scheme = raw.split_once("://").ok_or("link")?.0;
    if decoded["type"] != if scheme == "hy2" { "hysteria2" } else { scheme }
        || (scheme != "vless" && decoded["tls"]["enabled"] != true)
        || decoded["tls"]["insecure"] == true
    {
        return Err("unsupported");
    }
    let mut check = Command::new("sing-box")
        .args(["check", "-c", "/dev/stdin"])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "check")?;
    let write = check
        .stdin
        .take()
        .ok_or("stdin")?
        .write_all(json!({"outbounds":[decoded]}).to_string().as_bytes());
    if !check.wait().map_err(|_| "check")?.success() || write.is_err() {
        return Err("check");
    }
    Ok(())
}

// Cache only hashes of validated links in RAM, invalidated on engine replacement.
const CACHE: &str = "/var/run/podkop-hub-validated";
fn fingerprint(raw: &str) -> Result<String> {
    use std::os::unix::fs::MetadataExt;
    let meta = fs::metadata("/usr/bin/sing-box").map_err(|_| "engine")?;
    Ok(crate::digest(
        format!("{}:{}:{}:{raw}", meta.ino(), meta.mtime(), meta.size()).as_bytes(),
    ))
}
fn validated() -> HashSet<String> {
    fs::read_to_string(CACHE)
        .unwrap_or_default()
        .lines()
        .map(str::to_owned)
        .collect()
}
fn rewrite(raw: &str, links: &[String], remove: &HashSet<usize>, updates: &V) -> Result<String> {
    let mut index = 0;
    let mut filtered = String::new();
    let mut active = false;

    let mut last = 0;
    for line in raw.split_inclusive('\n') {
        let mut words = line.split_whitespace();
        if words.next() == Some("config") {
            active = words.next() == Some("section")
                && words
                    .next()
                    .is_some_and(|s| s.trim_matches(['\'', '"']) == "main");
        }
        if active
            && line
                .split_whitespace()
                .take(2)
                .eq(["list", "urltest_proxy_links"])
        {
            if let Some(link) = updates[index.to_string()].as_str() {
                filtered.push_str(&format!("\tlist urltest_proxy_links '{link}'\n"));
                last = filtered.len();
                index += 1;
                continue;
            }
            let skip = remove.contains(&index);
            index += 1;
            if skip {
                continue;
            }
            last = filtered.len() + line.len();
        }
        filtered.push_str(line);
    }
    if last == 0 || remove.iter().any(|i| *i >= index) {
        return Err("section");
    }
    let mut extra = String::new();
    if !filtered[..last].ends_with('\n') {
        extra.push('\n')
    }
    for link in links {
        extra.push_str(&format!("\tlist urltest_proxy_links '{link}'\n"))
    }
    filtered.insert_str(last, &extra);
    Ok(filtered)
}
fn reload() -> Result<()> {
    let mut cmd = Command::new("/etc/init.d/podkop");
    cmd.arg("reload")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    // rpcd must return the confirmation token before Podkop finishes reloading.
    let _reload = cmd.spawn().map_err(|_| "reload")?;
    Ok(())
}
pub fn pending() -> bool {
    Path::new(PENDING).exists()
}
fn state() -> Result<V> {
    serde_json::from_slice(&fs::read(PENDING).map_err(|_| "expired")?).map_err(|_| "invalid")
}
fn direct_ok() -> bool {
    Command::new("curl")
        .args([
            "-q",
            "--noproxy",
            "*",
            "-fsS",
            "--max-time",
            "3",
            "-o",
            "/dev/null",
            "https://example.com/",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}
fn trial_seconds(count: u64) -> u64 {
    // Large URLTest groups can take over 90 seconds to reload on OpenWrt.
    if count > 80 { 240 } else { 90 }
}
#[test]
fn large_group_has_time_to_reload() {
    assert_eq!(trial_seconds(7), 90);
    assert_eq!(trial_seconds(131), 240);
}
fn finish(t: &V, confirm: bool, boot: bool) -> Result<V> {
    let current = fs::read(FILE).map_err(|_| "config")?;
    let revision = crate::digest(&current);
    if t["after"] == revision {
        if confirm {
            if fs::metadata(PENDING)
                .and_then(|m| m.modified())
                .map_err(|_| "time")?
                .elapsed()
                .map_err(|_| "time")?
                .as_secs()
                >= trial_seconds(t["count"].as_u64().ok_or("state")?)
            {
                return Err("expired");
            }
            no_changes()?;
            let actual = live()?;
            if actual["active"].is_null()
                || actual["nodes"].as_array().map(Vec::len)
                    != t["count"].as_u64().map(|n| n as usize)
            {
                return Err("engine");
            }
            selector::latency("main-out")?;
            if t["direct"] == true && !direct_ok() {
                return Err("connectivity");
            }
            if crate::digest(&fs::read(FILE).map_err(|_| "config")?) != revision {
                return Err("changed");
            }
        } else {
            let backup = fs::read(BACKUP).map_err(|_| "backup")?;
            if t["before"] != crate::digest(&backup) {
                return Err("backup");
            }
            save(FILE, &backup)?;
        }
    } else if confirm || t["before"] != revision {
        return Err("external change");
    }
    if !confirm && !boot {
        reload()?
    }
    fs::remove_file(PENDING).map_err(|_| "storage")?;
    Ok(json!({"ok":true}))
}
pub fn recover(token: Option<&str>) -> Result<V> {
    if token.is_some() {
        let t = state()?;
        std::thread::sleep(Duration::from_secs(trial_seconds(
            t["count"].as_u64().ok_or("state")?,
        )))
    }
    if !pending() {
        return Ok(V::Null);
    }
    for _ in 0..15 {
        if let Ok(_lock) = selector::lock() {
            if !pending() {
                return Ok(V::Null);
            }
            let t = state()?;
            if token.is_some_and(|v| t["token"] != v) {
                return Ok(V::Null);
            }
            return finish(&t, false, token.is_none());
        }
        std::thread::sleep(Duration::from_secs(1))
    }
    Err("busy")
}
pub fn run(method: &str, r: &V) -> Result<V> {
    let _lock = selector::lock()?;
    if !matches!(method, "apply" | "validate_nodes") {
        let t = state()?;
        if t["token"] != r["token"] {
            return Err("token");
        }
        return finish(&t, method == "confirm_apply", false);
    }
    if pending() || selector::pending_exists() {
        return Err("busy");
    }
    no_changes()?;
    let raw = fs::read_to_string(FILE).map_err(|_| "config")?;
    let before = crate::digest(raw.as_bytes());
    let data = live()?;
    let mode = Command::new("uci")
        .args(["-q", "get", "podkop.main.proxy_config_type"])
        .output()
        .map_err(|_| "uci")?;
    if mode.stdout != b"urltest\n" {
        return Err("section");
    }
    if r["revision"] != before || data["revision"] != before || data["active"].is_null() {
        return Err("stale");
    }
    let existing = data["nodes"].as_array().ok_or("empty")?;
    let mut ids = r["ids"]
        .as_str()
        .ok_or("ids")?
        .split(',')
        .collect::<HashSet<_>>();
    let checking = method == "validate_nodes";
    if ids.is_empty() || ids.len() > 2000 || (checking && ids.len() > 8) || ids.contains("") {
        return Err("batch");
    }
    let mut remove = HashSet::new();
    let name = r["name"].as_str().ok_or("name")?;
    let mut updates = json!({});
    let mut expected = existing.iter().map(|n| n["id"].clone()).collect::<Vec<_>>();
    let sync = name.strip_prefix("@sync:");
    let pairs = if let Some(source) = sync {
        if data["selector"] != "main-urltest-out" || checking {
            return Err("automatic required");
        }
        sources::run("read_source", &json!({"name":source}))?["pairs"].take()
    } else {
        V::Null
    };
    let profiles = if method == "apply" && name == "@disable" {
        if data["selector"] != "main-urltest-out" {
            return Err("automatic required");
        }
        for (i, node) in existing.iter().enumerate() {
            if ids.remove(node["id"].as_str().ok_or("id")?) {
                remove.insert(i);
            }
        }
        if remove.len() >= existing.len() {
            return Err("last node");
        }
        Vec::new()
    } else {
        sources::candidates(sync.unwrap_or(name))?
    };
    let mut links = Vec::new();
    let mut cache = validated();
    let mut skipped = Vec::new();
    let bulk = ids.len() > 8;
    if checking && cache.len() > 4096 {
        cache.clear()
    }
    for (row, u) in profiles {
        let id = row["id"].as_str().ok_or("id")?;
        if !ids.remove(id) {
            continue;
        }
        if checking && row["reason"] == "excluded" {
            skipped.push(id.to_owned());
            continue;
        }
        if existing.iter().any(|n| n["id"] == id)
            || !(row["enabled"] == true || row["reason"] == "unverified")
        {
            return Err("unsupported");
        }
        let raw = match link(u) {
            Err(_) if checking => {
                skipped.push(id.to_owned());
                continue;
            }
            result => result?,
        };
        let key = fingerprint(&raw)?;
        if !cache.contains(&key) {
            if !checking && bulk {
                return Err("validation required");
            }
            match check(&raw) {
                Ok(()) => {
                    cache.insert(key);
                }
                Err("unsupported" | "check" | "decode") if checking => {
                    skipped.push(id.to_owned());
                    continue;
                }
                Err(e) => return Err(e),
            }
        }
        let safe_name = percent_encoding::utf8_percent_encode(
            row["name"].as_str().unwrap_or("Hub"),
            percent_encoding::NON_ALPHANUMERIC,
        );
        let link = format!("{raw}#{safe_name}");
        if sync.is_some() {
            let old = pairs[id].as_str().ok_or("changed")?;
            let index = existing
                .iter()
                .position(|n| n["id"] == old)
                .ok_or("changed")?;
            expected[index] = json!(id);
            updates[index.to_string()] = json!(link);
        } else {
            links.push(link)
        }
    }
    if checking && ids.is_empty() {
        save(
            CACHE,
            cache.into_iter().collect::<Vec<_>>().join("\n").as_bytes(),
        )?;
        return Ok(json!({"skipped":skipped,"accepted":links.len()}));
    }
    if !ids.is_empty() || (links.is_empty() && remove.is_empty() && updates == json!({})) {
        return Err("changed");
    }
    let candidate = rewrite(&raw, &links, &remove, &updates)?;
    let retained = expected
        .iter()
        .enumerate()
        .filter(|(i, _)| !remove.contains(i))
        .map(|(_, n)| n)
        .collect::<Vec<_>>();
    if retained.len() + links.len() > 2000 || candidate.len() > crate::LIMIT as usize {
        return Err("limit");
    }
    save(STAGE, candidate.as_bytes())?;
    let staged = Command::new("uci")
        .args([
            "-c",
            ROOT,
            "-d",
            "\n",
            "get",
            "podkop.main.urltest_proxy_links",
        ])
        .output()
        .map_err(|_| "uci")?;
    let _ = fs::remove_file(STAGE);
    let value = String::from_utf8(staged.stdout).map_err(|_| "uci")?;
    let list = value.lines().collect::<Vec<_>>();
    let count = retained.len() + links.len();
    let parsed = crate::parse(&value)?;
    if !staged.status.success()
        || list.len() != count
        || list[retained.len()..] != links
        || parsed.len() != count
        || !parsed
            .iter()
            .take(retained.len())
            .map(|n| &n["id"])
            .eq(retained)
    {
        return Err("candidate");
    }
    save(BACKUP, raw.as_bytes())?;
    if fs::read(BACKUP).map_err(|_| "backup")? != raw.as_bytes() {
        return Err("backup");
    }
    let token = fs::read_to_string("/proc/sys/kernel/random/uuid").map_err(|_| "token")?;
    let token = token.trim();
    let t = json!({"token":token,"before":before,"after":crate::digest(candidate.as_bytes()),"count":count,"direct":direct_ok()});
    no_changes()?;
    if fs::read(FILE).map_err(|_| "config")? != raw.as_bytes() {
        return Err("stale");
    }
    save(PENDING, t.to_string().as_bytes())?;
    if Command::new("/proc/self/exe")
        .args(["guard", token])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .is_err()
    {
        let _ = fs::remove_file(PENDING);
        return Err("guard");
    }
    save(FILE, candidate.as_bytes())?;
    if reload().is_err() {
        finish(&t, false, false)?;
        return Err("reload");
    }
    Ok(json!({"token":token,"seconds":trial_seconds(count as u64)}))
}
#[test]
fn append_preserves_other_sections() {
    let config = "config section 'main'\n list urltest_proxy_links 'first'\nconfig section other\n list urltest_proxy_links 'another'\n";
    let result = rewrite(config, &["new".into()], &HashSet::new(), &V::Null).unwrap();
    assert_eq!(
        result,
        config.replace(
            "config section other",
            "\tlist urltest_proxy_links 'new'\nconfig section other"
        )
    );
    assert!(
        rewrite(
            "config section other",
            &["new".into()],
            &HashSet::new(),
            &V::Null
        )
        .is_err()
    );
}

#[test]
fn disabling_is_scoped_and_keeps_one() {
    let raw = "config section 'main'\n list urltest_proxy_links 'a'\n list urltest_proxy_links 'b'\nconfig section other\n list urltest_proxy_links 'a'\n";
    assert_eq!(
        rewrite(raw, &[], &HashSet::from([0]), &V::Null).unwrap(),
        raw.replacen(" list urltest_proxy_links 'a'\n", "", 1)
    );
    assert!(rewrite(raw, &[], &HashSet::from([0, 1]), &V::Null).is_err());
    assert!(rewrite(raw, &[], &HashSet::from([2]), &V::Null).is_err());
}

#[test]
fn sync_retains_custom_lines_in_place() {
    let raw = "config section 'main'\n list urltest_proxy_links 'custom'\n\tlist urltest_proxy_links 'old'\n list urltest_proxy_links 'local'\n";
    assert_eq!(
        rewrite(raw, &[], &HashSet::new(), &json!({"1":"new"})).unwrap(),
        raw.replace("'old'", "'new'")
    );
}
