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

fn send(stream: &mut UnixStream, id: u64, method: &str, params: Value) {
    writeln!(
        stream,
        "{}",
        json!({
            "token": TOKEN,
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params
        })
    )
    .unwrap();
}

fn receive(reader: &mut BufReader<UnixStream>) -> Value {
    let mut line = String::new();
    reader.read_line(&mut line).unwrap();
    serde_json::from_str(&line).unwrap()
}

#[test]
fn invalid_recording_id_is_rejected_before_capture_then_valid_id_can_record() {
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis();
    let dir = TempDir(std::env::temp_dir().join(format!("capid-{}-{nonce}", std::process::id())));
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

    send(
        &mut stream,
        1,
        "capture.audio.start",
        json!({
            "outputDir": dir.0,
            "captureSystem": false,
            "recordingId": "invalid"
        }),
    );
    let rejected = receive(&mut reader);
    assert_eq!(rejected["error"]["code"], -32602);
    assert_eq!(rejected["error"]["message"], "invalid recording ID");
    let entries = std::fs::read_dir(&dir.0)
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .collect::<Vec<_>>();
    assert_eq!(entries, vec![std::ffi::OsString::from("helper.sock")]);

    send(
        &mut stream,
        2,
        "capture.audio.start",
        json!({
            "outputDir": dir.0,
            "captureSystem": false,
            "recordingId": "00000000-0000-4000-8000-000000000001"
        }),
    );
    let started = receive(&mut reader);
    assert!(started["result"]["handles"]["microphone"].is_string());
    assert!(started.get("token").is_none());

    send(&mut stream, 3, "capture.audio.stop", json!({}));
    let stopped = receive(&mut reader);
    assert!(stopped["result"]["handles"]["microphone"].is_string());
    drop(reader);
    drop(stream);
    drop(helper);
}
