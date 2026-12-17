use crate::{Result, V, json, live};
use std::{
    fs::{self, OpenOptions},
    io::Write,
    os::unix::fs::OpenOptionsExt,
    process::{Command, Stdio},
    time::Duration,
};

const PENDING: &str = "/var/run/podkop-hub-trial";
const AUTO: &str = "main-urltest-out";
fn engine(args: &[&str]) -> Result<V> {
    let out = Command::new("podkop")
        .arg("clash_api")
        .args(args)
        .output()
        .map_err(|_| "podkop")?;
    if !out.status.success() {
        return Err("engine");
    }
    serde_json::from_slice(&out.stdout).map_err(|_| "engine")
}
pub fn latency(tag: &str) -> Result<u64> {
    engine(&["get_proxy_latency", tag, "3000"])?["delay"]
        .as_u64()
        .filter(|v| *v > 0)
        .ok_or("timeout")
}
fn set(tag: &str) -> Result<()> {
    if engine(&["set_group_proxy", "main-out", tag])?["success"] == true {
        Ok(())
    } else {
        Err("selection")
    }
}
fn target(data: &V, id: &str) -> Result<String> {
    if data["active"].is_null() {
        return Err("not synchronized");
    }
    if id == "auto" {
        return Ok(AUTO.into());
    }
    let n = data["nodes"]
        .as_array()
        .and_then(|a| a.iter().position(|v| v["id"] == id))
        .ok_or("missing")?;
    Ok(format!("main-{}-out", n + 1))
}
fn age() -> Result<u64> {
    fs::metadata(PENDING)
        .and_then(|m| m.modified())
        .map_err(|_| "expired")?
        .elapsed()
        .map(|d| d.as_secs())
        .map_err(|_| "clock")
}
pub fn pending_exists() -> bool {
    std::path::Path::new(PENDING).exists()
}
fn pending() -> Result<V> {
    let buf = fs::read(PENDING).map_err(|_| "expired")?;
    serde_json::from_slice(&buf).map_err(|_| "expired")
}
fn finish(trial: &V, confirm: bool) -> Result<V> {
    let current = live()?;
    if current["selector"].is_null() {
        return Err("offline");
    }
    if current["revision"] != trial["revision"] || current["selector"] != trial["next"] {
        fs::remove_file(PENDING).map_err(|_| "expired")?;
        return Err("changed");
    }
    if confirm {
        if age()? >= 60 {
            return Err("expired");
        }
        latency(trial["next"].as_str().ok_or("tag")?)?;
    } else {
        set(trial["old"].as_str().ok_or("tag")?)?;
    }
    fs::remove_file(PENDING).map_err(|_| "expired")?;
    Ok(json!({"ok":true}))
}
pub fn lock() -> Result<std::fs::File> {
    let f = OpenOptions::new()
        .create(true)
        .truncate(false)
        .mode(0o600)
        .write(true)
        .open("/var/run/podkop-hub.lock")
        .map_err(|_| "lock")?;
    f.try_lock().map_err(|_| "busy")?;
    Ok(f)
}
pub fn watchdog(token: &str) -> Result<V> {
    std::thread::sleep(Duration::from_secs(60));
    for _ in 0..120 {
        if let Ok(_lock) = lock() {
            let Ok(t) = pending() else { return Ok(V::Null) };
            if t["token"] != token {
                return Ok(V::Null);
            }
            if let Ok(done) = finish(&t, false) {
                return Ok(done);
            }
        }
        std::thread::sleep(Duration::from_secs(1));
    }
    Err("rollback")
}
fn batch_tags(data: &V, ids: &str) -> Result<Vec<String>> {
    let ids = ids.split(',').collect::<Vec<_>>();
    if ids.len() > 6 || ids.contains(&"auto") || ids.contains(&"") {
        return Err("batch");
    }
    ids.into_iter().map(|id| target(data, id)).collect()
}
#[test]
fn bounded_live_targets() {
    let data = json!({"active":"a","nodes":[{"id":"a"},{"id":"b"}]});
    assert_eq!(
        batch_tags(&data, "b,a").unwrap(),
        ["main-2-out", "main-1-out"]
    );
    for bad in ["", "auto", "a,unknown", "a,a,a,a,a,a,a"] {
        assert!(batch_tags(&data, bad).is_err());
    }
}
pub fn run(method: &str, r: &V) -> Result<V> {
    let _lock = lock()?;
    if crate::apply::pending() {
        return Err("busy");
    }
    if matches!(method, "confirm" | "rollback") {
        let t = pending()?;
        if t["token"] != r["token"] {
            return Err("expired");
        }
        return finish(&t, method == "confirm");
    }
    if let Ok(t) = pending() {
        if age()? < 60 {
            return Err("busy");
        }
        finish(&t, false)?;
    }
    let data = live()?;
    if r["revision"] != data["revision"] {
        return Err("stale");
    }
    if method == "test_batch" {
        let tags = batch_tags(&data, r["ids"].as_str().ok_or("ids")?)?;
        let jobs = tags
            .into_iter()
            .map(|tag| std::thread::spawn(move || latency(&tag)))
            .collect::<Vec<_>>();
        let mut delays = Vec::new();
        for job in jobs {
            delays.push(match job.join() {
                Ok(Ok(ms)) => json!(ms),
                Ok(Err("timeout")) => json!(-1),
                _ => V::Null,
            });
        }
        return Ok(json!({"delays":delays}));
    }
    let tag = target(&data, r["id"].as_str().ok_or("id")?)?;
    let delay = latency(&tag)?;
    if method == "test_latency" {
        return Ok(json!({"ms":delay}));
    }
    if method != "select" {
        return Err("method");
    }
    let old = data["selector"].as_str().ok_or("selector")?;
    if old == tag
        || (old != AUTO
            && !data["nodes"]
                .as_array()
                .is_some_and(|a| (1..=a.len()).any(|i| old == format!("main-{i}-out"))))
    {
        return Err("selector");
    }
    let token = fs::read_to_string("/proc/sys/kernel/random/uuid").map_err(|_| "token")?;
    let token = token.trim();
    let t = json!({"old":old,"next":tag,"token":token,"revision":data["revision"]});
    let mut file = OpenOptions::new()
        .mode(0o600)
        .write(true)
        .create_new(true)
        .open(PENDING)
        .map_err(|_| "busy")?;
    if file.write_all(t.to_string().as_bytes()).is_err()
        || Command::new("/proc/self/exe")
            .args(["watchdog", token])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .is_err()
    {
        let _ = fs::remove_file(PENDING);
        return Err("watchdog");
    }
    let latest = live()?;
    if latest["revision"] != t["revision"] || latest["selector"] != old {
        let _ = fs::remove_file(PENDING);
        return Err("changed");
    }
    if let Err(err) = set(&tag) {
        let _ = finish(&t, false);
        return Err(err);
    }
    Ok(json!({"token":token,"seconds":60}))
}
#[test]
fn rejects_stale_id_and_arbitrary_tags() {
    let d = json!({"active":"first","nodes":[{"id":"first"},{"id":"second"}]});
    assert_eq!(target(&d, "second").unwrap(), "main-2-out");
    assert!(target(&d, "main-1-out").is_err());
    assert!(target(&V::Null, "auto").is_err())
}
