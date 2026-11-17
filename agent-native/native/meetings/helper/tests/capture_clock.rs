#![cfg(all(target_os = "macos", feature = "fake-capture"))]

use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const TOKEN: &str = "0123456789abcdef0123456789abcdef";

struct ChildGuard(Child);

impl Drop for ChildGuard {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

struct TempDir(PathBuf);

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn unix_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis()
}

#[test]
fn native_start_acknowledgement_includes_positive_safe_wall_clock() {
    let dir =
        TempDir(std::env::temp_dir().join(format!("capclk-{}-{}", std::process::id(), unix_ms())));
    std::fs::create_dir(&dir.0).unwrap();
    let socket = dir.0.join("helper.sock");
    let mut helper = ChildGuard(
        Command::new(env!("CARGO_BIN_EXE_agent-native-capture-helper"))
            .env("CAPTURE_HELPER_TOKEN", TOKEN)
            .arg("--socket")
            .arg(&socket)
            .arg("--fake-capture")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
    );
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut stream = loop {
        match UnixStream::connect(&socket) {
            Ok(stream) => break stream,
            Err(error) => {
                assert!(Instant::now() < deadline, "socket not ready: {error}");
                assert!(helper.0.try_wait().unwrap().is_none(), "helper exited");
                std::thread::sleep(Duration::from_millis(10));
            }
        }
    };
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let mut reader = BufReader::new(stream.try_clone().unwrap());
    let before_start_ms = unix_ms();
    writeln!(
        stream,
        "{}",
        json!({
            "token": TOKEN,
            "jsonrpc": "2.0",
            "id": 1,
            "method": "capture.audio.start",
            "params": { "outputDir": dir.0, "captureSystem": false }
        })
    )
    .unwrap();
    let mut line = String::new();
    reader.read_line(&mut line).unwrap();
    let acknowledged_at_ms = unix_ms();
    let start: Value = serde_json::from_str(&line).unwrap();
    assert!(
        start.get("token").is_none(),
        "RPC response echoed its auth token"
    );
    let started_at_ms = start["result"]["captureStartedAtUnixMs"]
        .as_u64()
        .expect("start acknowledgement omitted a numeric capture wall clock");
    assert!(started_at_ms > 0);
    assert!(started_at_ms <= 9_007_199_254_740_991);
    assert!(u128::from(started_at_ms) >= before_start_ms);
    assert!(u128::from(started_at_ms) <= acknowledged_at_ms);

    writeln!(
        stream,
        "{}",
        json!({
            "token": TOKEN,
            "jsonrpc": "2.0",
            "id": 2,
            "method": "capture.audio.stop"
        })
    )
    .unwrap();
    line.clear();
    reader.read_line(&mut line).unwrap();
    let stop: Value = serde_json::from_str(&line).unwrap();
    assert!(stop["result"]["handles"]["microphone"].is_string());
    drop(reader);
    drop(stream);
    drop(helper);
}
