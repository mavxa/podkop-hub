use crate::{Result, V, feed, json, parse};
use std::{
    fs::{self, DirBuilder, File, OpenOptions},
    io::Write,
    os::unix::fs::{DirBuilderExt, OpenOptionsExt},
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};
const ROOT: &str = "/etc/podkop-hub";

const MANUAL: &str = "@manual";
fn source_path(name: &str) -> Result<std::path::PathBuf> {
    if name == MANUAL {
        return Ok(Path::new(ROOT).join(".manual"));
    }
    if !valid(name) {
        return Err("name");
    }
    Ok(Path::new(ROOT).join(format!("{name}.json")))
}
fn manual_body(old: &str, input: &str, remove: Option<&str>) -> Result<String> {
    if remove.is_none() && (input.trim().is_empty() || input.len() > 65536) {
        return Err("keys");
    }
    let mut ids = std::collections::HashSet::new();
    let mut links = Vec::new();
    for raw in old
        .lines()
        .chain(input.lines())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if raw.len() > 16384 || raw.chars().any(char::is_control) {
            return Err("invalid link");
        }
        let u = url::Url::parse(raw).map_err(|_| "invalid link")?;
        let row = crate::node(u.clone(), u.fragment().unwrap_or(""))?;
        if !row["reason"].is_null() && row["reason"] != "unverified" {
            return Err("unsupported");
        }
        let id = row["id"].as_str().ok_or("id")?;
        if Some(id) != remove && ids.insert(id.to_owned()) {
            links.push(raw)
        }
    }
    let body = links.join("\n");
    if body.len() > crate::LIMIT as usize || links.len() > 2000 {
        return Err("limit");
    }
    Ok(body)
}
fn valid(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 48
        && name.trim() == name
        && name
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | ' '))
}
fn read(path: &Path) -> Result<V> {
    let data = fs::read(path).map_err(|_| "missing")?;
    serde_json::from_slice(&data).map_err(|_| "storage")
}
fn save(
    path: &Path,
    url: &str,
    body: &str,
    usage: V,
    before: usize,
    device: Option<&str>,
) -> Result<V> {
    let nodes = parse(body)?;
    if nodes.len() * 2 < before
        || !nodes
            .iter()
            .any(|n| n["enabled"] == true || n["reason"] == "unverified")
    {
        return Err("loss");
    }
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "time")?
        .as_secs();
    let manual = path.file_name().is_some_and(|s| s == ".manual");
    let summary = json!({"manual":manual,"name":if manual{Some(MANUAL)}else{path.file_stem().and_then(|s|s.to_str())},"count":nodes.len(),"updated":now,"usage":usage});
    let tmp = path.with_extension("tmp");
    let mut file = OpenOptions::new()
        .mode(0o600)
        .create(true)
        .truncate(true)
        .write(true)
        .open(&tmp)
        .map_err(|_| "storage")?;
    let mut previous = json!({});
    if before > 0 && !manual {
        let old = read(path)?;
        let rows = parse(old["body"].as_str().ok_or("storage")?)?;
        let active = crate::live()?;
        for n in active["nodes"].as_array().ok_or("nodes")? {
            let id = n["id"].as_str().ok_or("id")?;
            if let Some(row) = rows.iter().find(|r| r["id"] == id) {
                if rows.iter().filter(|r| r["name"] == row["name"]).count() == 1 {
                    previous[id] = row["name"].clone();
                }
            } else if old["previous"][id].is_string() {
                previous[id] = old["previous"][id].clone();
            }
        }
    }
    let data = json!({"url":url,"device":device,"body":body,"summary":summary,"previous":previous});
    let result = file
        .write_all(data.to_string().as_bytes())
        .and_then(|_| file.sync_all())
        .and_then(|_| fs::rename(&tmp, path));
    if result.is_err() {
        let _ = fs::remove_file(tmp);
        return Err("storage");
    }
    Ok(summary)
}
const STATUS: &str = "/var/run/podkop-hub-refresh.json";
pub fn worker(name: &str, job: &str) -> Result<V> {
    let result =
        run("refresh_source", &json!({"name":name})).unwrap_or_else(|e| json!({"error":e}));
    let tmp = format!("{STATUS}.new");
    fs::write(&tmp, json!({"job":job,"result":result}).to_string()).map_err(|_| "storage")?;
    fs::rename(tmp, STATUS).map_err(|_| "storage")?;
    Ok(V::Null)
}
fn replacements(previous: &V, nodes: &[V], protected: &std::collections::HashSet<String>) -> V {
    let mut pairs = json!({});
    let Some(old) = previous.as_object() else {
        return pairs;
    };
    for (id, name) in old {
        if protected.contains(id)
            || nodes.iter().any(|n| n["id"] == *id)
            || old.values().filter(|v| *v == name).count() != 1
        {
            continue;
        }
        let mut matches = nodes.iter().filter(|n| n["name"] == *name);
        if let Some(node) = matches.next()
            && matches.next().is_none()
            && let Some(new) = node["id"].as_str()
            && !protected.contains(new)
            && (node["reason"].is_null() || node["reason"] == "unverified")
        {
            pairs[new] = json!(id);
        }
    }
    pairs
}
#[test]
fn sync_only_unique_unshared_nodes() {
    let old = json!({"1":"DE","2":"Manual","3":"Duplicate","4":"Missing","5":"Disabled"});
    let nodes = json!([{"id":"a","name":"DE"},{"id":"b","name":"Manual"},{"id":"c","name":"Duplicate"},{"id":"d","name":"Duplicate"},{"id":"e","name":"Disabled","reason":"chain"}]);
    assert_eq!(
        replacements(&old, nodes.as_array().unwrap(), &["2".to_string()].into()),
        json!({"a":"1"})
    );
}
fn policy(path: &Path) -> Result<V> {
    let file = path.with_extension("prefs");
    if file.exists() {
        read(&file)
    } else {
        Ok(json!({"hours":0,"countries":"","exclude":""}))
    }
}
fn checked_policy(r: &V) -> Result<V> {
    let hours = r["hours"].as_u64().ok_or("interval")?;
    let countries = r["countries"]
        .as_str()
        .ok_or("countries")?
        .to_ascii_uppercase();
    let exclude = r["exclude"].as_str().ok_or("exclude")?;
    if !matches!(hours, 0 | 1 | 3 | 6 | 12 | 24)
        || countries.len() > 512
        || exclude.len() > 2048
        || countries
            .split(',')
            .map(str::trim)
            .any(|s| !s.is_empty() && (s.len() != 2 || !s.bytes().all(|b| b.is_ascii_uppercase())))
    {
        return Err("policy");
    }
    Ok(json!({"hours":hours,"countries":countries,"exclude":exclude}))
}
fn filter(row: &mut V, p: &V) {
    let name = row["name"].as_str().unwrap_or("").to_lowercase();
    if p["countries"]
        .as_str()
        .unwrap_or("")
        .split(',')
        .map(str::trim)
        .any(|s| !s.is_empty() && row["region"] == s)
        || p["exclude"]
            .as_str()
            .unwrap_or("")
            .split([',', '\n'])
            .map(str::trim)
            .any(|s| !s.is_empty() && name.contains(&s.to_lowercase()))
    {
        row["reason"] = json!("excluded");
        row["enabled"] = json!(false);
    }
}
pub fn candidates(name: &str) -> Result<Vec<(V, url::Url)>> {
    let p = policy(&source_path(name)?)?;
    let mut nodes = crate::profiles(&stored(name)?)?;
    for (row, _) in &mut nodes {
        filter(row, &p)
    }
    Ok(nodes)
}
fn status_path(name: &str) -> String {
    format!(
        "/var/run/podkop-hub-{}.status",
        crate::digest(name.as_bytes())
    )
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
fn due(s: &V, t: u64) -> bool {
    let h = s["policy"]["hours"].as_u64().unwrap_or(0);
    let last = s["status"]["checked"]
        .as_u64()
        .unwrap_or(0)
        .max(s["updated"].as_u64().unwrap_or(0));
    h > 0
        && (t < last
            || t - last
                >= if s["status"]["error"].is_string() {
                    900
                } else {
                    h * 3600
                })
}
#[test]
fn scheduled_and_excluded() {
    let p = checked_policy(&json!({"hours":6,"countries":"ru, CN","exclude":" LTE ,через РФ"}))
        .unwrap();
    let s = json!({"policy":p,"updated":100});
    assert!(!due(&s, 21699));
    assert!(due(&s, 21700));
    assert!(!due(&json!({}), 99999));
    for mut n in [
        json!({"region":"RU"}),
        json!({"name":"Германия ЧЕРЕЗ рф"}),
        json!({"name":"lte abc"}),
    ] {
        filter(&mut n, &p);
        assert_eq!(n["reason"], "excluded");
    }
    let mut n = json!({"region":"DE","name":"DE"});
    filter(&mut n, &p);
    assert!(n["reason"].is_null());
    assert!(checked_policy(&json!({"hours":2,"countries":"","exclude":""})).is_err());
}
pub fn run(method: &str, request: &V) -> Result<V> {
    if method == "refresh_status" {
        let state = read(Path::new(STATUS))?;
        if state["job"] != request["job"] {
            return Err("expired");
        }
        return Ok(state);
    }
    let dir = Path::new(ROOT);
    if !dir.exists() {
        if method == "list_sources" {
            return Ok(json!({"sources":[]}));
        }
        DirBuilder::new()
            .mode(0o700)
            .create(dir)
            .map_err(|_| "storage")?
    }
    let lock = File::open(dir).map_err(|_| "storage")?;
    lock.try_lock().map_err(|_| "busy")?;
    let mut files = fs::read_dir(dir)
        .map_err(|_| "storage")?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|s| s == "json"))
        .collect::<Vec<_>>();
    if method == "list_sources" {
        files.sort();
        let manual = source_path(MANUAL)?;
        if manual.exists() {
            files.push(manual)
        }
        let mut list = Vec::new();
        for path in files {
            let mut item = read(&path)?["summary"].take();
            if item["manual"] != true {
                item["policy"] = policy(&path)?;
                item["status"] = read(Path::new(&status_path(
                    item["name"].as_str().ok_or("name")?,
                )))
                .unwrap_or(V::Null);
            }
            list.push(item)
        }
        return Ok(json!({"sources":list}));
    }
    if matches!(method, "add_keys" | "remove_key") {
        let path = source_path(MANUAL)?;
        let old = if path.exists() {
            stored(MANUAL)?
        } else {
            String::new()
        };
        let (input, remove) = if method == "add_keys" {
            (request["keys"].as_str().ok_or("keys")?, None)
        } else {
            ("", Some(request["id"].as_str().ok_or("id")?))
        };
        let body = manual_body(&old, input, remove)?;
        if body.is_empty() {
            fs::remove_file(path).map_err(|_| "storage")?;
            return Ok(json!({"count":0}));
        }
        if old == body {
            return Ok(read(&path)?["summary"].take());
        }
        return save(&path, "", &body, json!({}), 0, None);
    }
    let name = request["name"].as_str().ok_or("name")?;
    if name == MANUAL && method != "read_source" {
        return Err("manual");
    }
    let path = source_path(name)?;
    if method == "set_policy" {
        if !path.is_file() {
            return Err("missing");
        }
        let value = checked_policy(request)?;
        let tmp = path.with_extension("prefs.tmp");
        let mut file = OpenOptions::new()
            .mode(0o600)
            .create(true)
            .write(true)
            .truncate(true)
            .open(&tmp)
            .map_err(|_| "storage")?;
        file.write_all(value.to_string().as_bytes())
            .and_then(|_| file.sync_all())
            .and_then(|_| fs::rename(tmp, path.with_extension("prefs")))
            .map_err(|_| "storage")?;
        return Ok(value);
    }
    if method == "start_refresh" {
        use std::process::{Command, Stdio};
        if !path.is_file() {
            return Err("missing");
        }
        let job = fs::read_to_string("/proc/sys/kernel/random/uuid").map_err(|_| "job")?;
        let state = json!({"job":job.trim()});
        fs::write(STATUS, state.to_string()).map_err(|_| "storage")?;
        drop(lock);
        let _worker = Command::new("/proc/self/exe")
            .args(["refresh-worker", name, job.trim()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "worker")?;
        return Ok(state);
    }
    if method == "save_source" {
        if path.exists() || files.len() >= 8 {
            return Err("exists or limit");
        }
        let url = request["url"].as_str().ok_or("url")?;
        let (body, usage) = feed::download(url)?;
        return save(&path, url, &body, usage, 0, None);
    }
    let stored = read(&path)?;
    match method {
        "read_source" => {
            let mut nodes = parse(stored["body"].as_str().ok_or("storage")?)?;
            let prefs = policy(&path)?;
            for node in &mut nodes {
                filter(node, &prefs)
            }
            let mut protected = std::collections::HashSet::new();
            if stored["previous"]
                .as_object()
                .is_some_and(|o| !o.is_empty())
            {
                let manual = source_path(MANUAL)?;
                if manual.exists() {
                    files.push(manual)
                }
                for other in files.iter().filter(|p| **p != path) {
                    let source = read(other)?;
                    for n in parse(source["body"].as_str().ok_or("storage")?)? {
                        protected.insert(n["id"].as_str().ok_or("id")?.to_owned());
                    }
                }
            }
            Ok(json!({"pairs":replacements(&stored["previous"],&nodes,&protected),"nodes":nodes}))
        }
        "remove_source" => {
            let _ = fs::remove_file(path.with_extension("prefs"));
            let _ = fs::remove_file(status_path(name));
            fs::remove_file(path).map_err(|_| "storage")?;
            Ok(json!({"removed":true}))
        }
        "refresh_source" => {
            let url = stored["url"].as_str().ok_or("storage")?;
            let before = stored["summary"]["count"].as_u64().ok_or("storage")? as usize;
            let device = stored["device"].as_str();
            let downloading = File::open(&path).map_err(|_| "storage")?;
            downloading.try_lock().map_err(|_| "busy")?;
            drop(lock);
            let result = (|| {
                let (body, usage) = feed::download_as(url, device)?;
                let lock = File::open(dir).map_err(|_| "storage")?;
                lock.try_lock().map_err(|_| "busy")?;
                if read(&path)? != stored {
                    return Err("changed");
                }
                if stored["body"] == body && stored["summary"]["usage"] == usage {
                    return Ok(stored["summary"].clone());
                }
                save(&path, url, &body, usage, before, device)
            })();
            let _ = fs::write(
                status_path(name),
                json!({"checked":now(),"error":result.as_ref().err()}).to_string(),
            );
            result
        }
        _ => Err("method"),
    }
}
#[test]
fn protects_previous_cache() {
    use std::os::unix::fs::PermissionsExt;
    assert!(!valid("../bad"));
    assert!(valid("Мой VPN"));
    let dir = std::env::temp_dir().join(format!("podkop-hub-test-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    let p = dir.join("Test.json");
    let body = include_str!("../../tests/xray.json");
    let info = save(&p, "private", body, json!({}), 0, Some("sensitive")).unwrap();
    assert!(!info.to_string().contains("private"));
    assert!(!info.to_string().contains("sensitive"));
    assert_eq!(
        fs::metadata(&p).unwrap().permissions().mode() & 0o777,
        0o600
    );
    assert!(save(&p, "other", body, json!({}), 5, None).is_err());
    assert_eq!(read(&p).unwrap()["url"], "private");
    fs::remove_file(p).unwrap();
    fs::remove_dir(dir).unwrap();
}

pub fn stored(name: &str) -> Result<String> {
    let v = read(&source_path(name)?)?;
    Ok(v["body"].as_str().ok_or("storage")?.to_owned())
}

pub fn refresh_all(scheduled: bool) -> Result<V> {
    let job = OpenOptions::new()
        .mode(0o600)
        .create(true)
        .truncate(false)
        .write(true)
        .open("/var/run/podkop-hub-refresh.lock")
        .map_err(|_| "lock")?;
    job.try_lock().map_err(|_| "busy")?;
    let list = run("list_sources", &json!({}))?;
    let mut updated = 0;
    let mut failed = 0;
    for source in list["sources"].as_array().ok_or("list")? {
        if source["manual"] == true || (scheduled && !due(source, now())) {
            continue;
        }
        if run("refresh_source", source).is_ok() {
            updated += 1
        } else {
            failed += 1
        }
    }
    Ok(json!({"updated":updated,"failed":failed}))
}

// CLI only. Keep the existing registration bound to the exact original URL.
pub fn migrate() -> Result<V> {
    let out = std::process::Command::new("uci")
        .args(["-q", "get", "obhodiq.main.subscription_url"])
        .output()
        .map_err(|_| "uci")?;
    if !out.status.success() {
        return Err("source");
    }
    let url = std::str::from_utf8(&out.stdout).map_err(|_| "url")?.trim();
    let device = fs::read_to_string("/etc/obhodiq/device.id").map_err(|_| "device")?;
    let dir = Path::new(ROOT);
    if !dir.exists() {
        DirBuilder::new()
            .mode(0o700)
            .create(dir)
            .map_err(|_| "storage")?
    }
    let lock = File::open(dir).map_err(|_| "storage")?;
    lock.try_lock().map_err(|_| "busy")?;
    let path = dir.join("Primary.json");
    if path.exists() {
        return Err("exists");
    }
    let old = fs::read_to_string("/etc/obhodiq/subscription.raw").map_err(|_| "snapshot")?;
    let before = parse(&old)?.len();
    let (body, usage) = feed::download_as(url, Some(device.trim()))?;
    save(&path, url, &body, usage, before, Some(device.trim()))
}

const LABELS: &str = "/etc/podkop-hub/legacy-labels";
pub fn migrate_labels() -> Result<V> {
    let raw = fs::read("/etc/obhodiq/servers.json").map_err(|_| "catalog")?;
    let old: V = serde_json::from_slice(&raw).map_err(|_| "catalog")?;
    let mut labels = json!({});
    for entry in old["servers"].as_array().ok_or("catalog")? {
        let Some(link) = entry["link"].as_str() else {
            continue;
        };
        let Ok(u) = url::Url::parse(link) else {
            continue;
        };
        let row = crate::node(u, entry["name"].as_str().unwrap_or(""))?;
        if let Some(id) = row["id"].as_str() {
            labels[id] = json!({"name":row["name"],"region":row["region"],"excluded":entry["excluded"]==true});
        }
    }
    let count = labels.as_object().map_or(0, |m| m.len());
    if count == 0 {
        return Err("empty");
    }
    let mut f = OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(LABELS)
        .map_err(|_| "storage")?;
    f.write_all(labels.to_string().as_bytes())
        .and_then(|_| f.sync_all())
        .map_err(|_| "storage")?;
    Ok(json!({"count":count}))
}
pub fn restore_labels(rows: &mut [V]) {
    let Ok(labels) = read(Path::new(LABELS)) else {
        return;
    };
    for row in rows {
        let Some(id) = row["id"].as_str() else {
            continue;
        };
        if let Some(name) = labels[id]["name"].as_str() {
            let region = labels[id]["region"].clone();
            row["name"] = json!(name);
            row["region"] = region;
        }
    }
}

#[test]
fn manual_keys_are_atomic_and_deduplicated() {
    let one = include_str!("../../tests/xhttp.txt").trim();
    let two = one.replace("19882", "19883");
    assert_eq!(
        manual_body(one, &one.replace("#DE", "#New"), None).unwrap(),
        one
    );
    assert!(manual_body(one, &format!("{two}\nhttps://invalid"), None).is_err());
    let both = manual_body(one, &two, None).unwrap();
    let rows = parse(&both).unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(manual_body(&both, "", rows[0]["id"].as_str()).unwrap(), two);
    assert!(!valid(MANUAL));
}
