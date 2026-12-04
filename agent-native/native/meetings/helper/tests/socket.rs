use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};
const TOKEN: &str = "0123456789abcdef0123456789abcdef";

#[cfg(target_os = "macos")]
#[test]
fn scheduled_detection_is_pushed_over_the_real_socket() {
    let dir = std::env::temp_dir().join(format!(
        "agent-native-meeting-socket-{}",
        std::process::id()
    ));
    std::fs::create_dir(&dir).unwrap();
    let socket = dir.join("helper.sock");
    let mut helper = Helper(
        Command::new(env!("CARGO_BIN_EXE_agent-native-capture-helper"))
            .env("CAPTURE_HELPER_TOKEN", TOKEN)
            .arg("--socket")
            .arg(&socket)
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
        .set_read_timeout(Some(Duration::from_secs(10)))
        .unwrap();
    let mut reader = BufReader::new(stream.try_clone().unwrap());
    writeln!(
        stream,
        "{}",
        json!({"token":TOKEN,"jsonrpc":"2.0","id":1,"method":"meetings.detect.start"})
    )
    .unwrap();
    let mut line = String::new();
    loop {
        line.clear();
        reader.read_line(&mut line).unwrap();
        let value: Value = serde_json::from_str(&line).unwrap();
        if value["id"] == 1 {
            assert_eq!(value["result"]["started"], true);
            break;
        }
    }
    let start = chrono::Utc::now() + chrono::Duration::seconds(30);
    let end = start + chrono::Duration::minutes(30);
    writeln!(
        stream,
        "{}",
        json!({
            "token":TOKEN,"jsonrpc":"2.0","id":2,"method":"meetings.detect.updateCalendar",
            "params":{"owner":"app-a","meetings":[{
                "id":"one","title":"Test","scheduledStart":start.to_rfc3339(),"scheduledEnd":end.to_rfc3339()
            }]}
        })
    )
    .unwrap();
    let mut updated = false;
    let mut delivered = false;
    while !updated || !delivered {
        line.clear();
        reader.read_line(&mut line).unwrap();
        let value: Value = serde_json::from_str(&line).unwrap();
        if value["id"] == 2 {
            assert_eq!(value["result"]["updated"], true);
            updated = true;
        }
        if value["method"] == "meetings.detect.detected" && value["params"]["source"] == "calendar"
        {
            assert_eq!(value["params"]["owner"], "app-a");
            assert_eq!(value["params"]["meeting"]["id"], "one");
            assert_eq!(
                value["params"]["hideAt"],
                (start + chrono::Duration::minutes(4)).timestamp_millis()
            );
            delivered = true;
        }
    }
    writeln!(
        stream,
        "{}",
        json!({"token":TOKEN,"jsonrpc":"2.0","id":3,"method":"meetings.detect.stop"})
    )
    .unwrap();
    loop {
        line.clear();
        reader.read_line(&mut line).unwrap();
        let value: Value = serde_json::from_str(&line).unwrap();
        if value["id"] == 3 {
            assert_eq!(value["result"]["stopped"], true);
            break;
        }
    }
    drop(stream);
    drop(reader);
    drop(helper);
    std::fs::remove_file(socket).unwrap();
    std::fs::remove_dir(dir).unwrap();
}

#[cfg(all(target_os = "macos", feature = "fake-capture"))]
#[test]
fn fake_capture_finalizes_two_private_tracks_over_socket() {
    use std::os::unix::fs::PermissionsExt;
    let dir = std::env::temp_dir().join(format!("agent-native-fake-audio-{}", std::process::id()));
    std::fs::create_dir(&dir).unwrap();
    let socket = dir.join("helper.sock");
    let mut helper = Helper(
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
    writeln!(
        stream,
        "{}",
        json!({"token":TOKEN,"jsonrpc":"2.0","id":1,"method":"capture.audio.start","params":{"outputDir":dir}})
    )
    .unwrap();
    let mut line = String::new();
    reader.read_line(&mut line).unwrap();
    let start: Value = serde_json::from_str(&line).unwrap();
    let handles = &start["result"]["handles"];
    assert!(handles["microphone"].is_string());
    assert!(handles["system"].is_string());
    assert!(dir.join("capture-helper.pid").exists());
    let mut other = UnixStream::connect(&socket).unwrap();
    other
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let mut other_reader = BufReader::new(other.try_clone().unwrap());
    writeln!(
        other,
        "{}",
        json!({"token":TOKEN,"jsonrpc":"2.0","id":3,"method":"capture.audio.stop"})
    )
    .unwrap();
    let mut other_line = String::new();
    other_reader.read_line(&mut other_line).unwrap();
    let rejected: Value = serde_json::from_str(&other_line).unwrap();
    assert_eq!(
        rejected["error"]["message"],
        "capture belongs to another connection"
    );
    drop(other_reader);
    drop(other);
    writeln!(
        stream,
        "{}",
        json!({"token":TOKEN,"jsonrpc":"2.0","id":2,"method":"capture.audio.stop"})
    )
    .unwrap();
    line.clear();
    reader.read_line(&mut line).unwrap();
    let stop: Value = serde_json::from_str(&line).unwrap();
    assert_eq!(&stop["result"]["handles"], handles);
    assert!(!dir.join("capture-helper.pid").exists());
    for (source, samples) in [("microphone", vec![8192]), ("system", vec![-8192])] {
        let file = handles[source].as_str().unwrap();
        assert_eq!(
            std::fs::metadata(file).unwrap().permissions().mode() & 0o777,
            0o600
        );
        let mut wav = hound::WavReader::open(file).unwrap();
        assert_eq!(wav.spec().sample_rate, 16_000);
        assert_eq!(wav.spec().bits_per_sample, 16);
        assert_eq!(
            wav.samples::<i16>().collect::<Result<Vec<_>, _>>().unwrap(),
            samples
        );
        std::fs::remove_file(file).unwrap();
    }
    drop(reader);
    drop(stream);
    drop(helper);
    std::fs::remove_file(socket).unwrap();
    std::fs::remove_dir(dir).unwrap();
}

#[cfg(all(target_os = "macos", feature = "fake-capture"))]
#[test]
fn fake_capture_closes_chunks_before_stop_and_flushes_final_chunks() {
    use std::os::unix::fs::PermissionsExt;
    let dir = std::env::temp_dir().join(format!("agent-native-chunk-audio-{}", std::process::id()));
    std::fs::create_dir(&dir).unwrap();
    let socket = dir.join("helper.sock");
    let mut helper = Helper(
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
        .set_read_timeout(Some(Duration::from_secs(30)))
        .unwrap();
    let mut reader = BufReader::new(stream.try_clone().unwrap());
    writeln!(stream, "{}", json!({"token":TOKEN,"jsonrpc":"2.0","id":1,"method":"capture.audio.start","params":{"outputDir":dir,"chunked":true}})).unwrap();
    let mut line = String::new();
    reader.read_line(&mut line).unwrap();
    let start: Value = serde_json::from_str(&line).unwrap();
    assert!(start.get("result").is_some(), "{start}");
    assert!(dir.join("capture-helper.pid").is_file());
    for source in ["microphone", "system"] {
        for (seq, samples) in [(0, 160000), (1, 960000)] {
            let file = dir.join(format!("{source}-{seq}-{samples}.wav"));
            assert!(file.is_file());
        }
        assert!(!dir.join(format!("{source}-2-816000.wav")).exists());
    }
    writeln!(
        stream,
        "{}",
        json!({"token":TOKEN,"jsonrpc":"2.0","id":2,"method":"capture.audio.stop"})
    )
    .unwrap();
    line.clear();
    reader.read_line(&mut line).unwrap();
    let stop: Value = serde_json::from_str(&line).unwrap();
    assert!(stop.get("result").is_some(), "{stop}");
    assert!(!dir.join("capture-helper.pid").exists());
    for source in ["microphone", "system"] {
        for (seq, samples) in [(0, 160000), (1, 960000), (2, 816000)] {
            let file = dir.join(format!("{source}-{seq}-{samples}.wav"));
            assert_eq!(
                std::fs::metadata(&file).unwrap().permissions().mode() & 0o777,
                0o600
            );
            let wav = hound::WavReader::open(&file).unwrap();
            assert_eq!(wav.spec().sample_rate, 16000);
            assert_eq!(wav.spec().channels, 1);
            assert_eq!(wav.duration(), samples);
            assert!(std::fs::metadata(&file).unwrap().len() <= 4 * 1024 * 1024);
            std::fs::remove_file(file).unwrap();
        }
    }
    drop(reader);
    drop(stream);
    drop(helper);
    std::fs::remove_file(socket).unwrap();
    std::fs::remove_dir(dir).unwrap();
}

struct Helper(Child);
impl Drop for Helper {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
fn call_and_server_push_over_socket() {
    let dir = std::env::temp_dir().join(format!("agent-native-helper-test-{}", std::process::id()));
    std::fs::create_dir(&dir).unwrap();
    let socket = dir.join("helper.sock");
    let mut helper = Helper(
        Command::new(env!("CARGO_BIN_EXE_agent-native-capture-helper"))
            .env("CAPTURE_HELPER_TOKEN", TOKEN)
            .arg("--socket")
            .arg(&socket)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
    );
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut stream = loop {
        match UnixStream::connect(&socket) {
            Ok(stream) => break stream,
            Err(err) => {
                assert!(Instant::now() < deadline, "socket not ready: {err}");
                assert!(helper.0.try_wait().unwrap().is_none(), "helper exited");
                std::thread::sleep(Duration::from_millis(10));
            }
        }
    };
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let mut reader = BufReader::new(stream.try_clone().unwrap());
    writeln!(
        stream,
        "{}",
        json!({"token":TOKEN,"jsonrpc":"2.0","id":1,"method":"health.ping"})
    )
    .unwrap();
    let mut line = String::new();
    reader.read_line(&mut line).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&line).unwrap(),
        json!({"jsonrpc":"2.0","id":1,"result":{"ready":true}})
    );
    writeln!(
        stream,
        "{}",
        json!({"token":TOKEN,"jsonrpc":"2.0","id":2,"method":"events.test"})
    )
    .unwrap();
    line.clear();
    reader.read_line(&mut line).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&line).unwrap(),
        json!({"jsonrpc":"2.0","method":"events.test","params":{"message":"ready"}})
    );
    line.clear();
    reader.read_line(&mut line).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&line).unwrap(),
        json!({"jsonrpc":"2.0","id":2,"result":{"sent":true}})
    );
    writeln!(
        stream,
        "{}",
        json!({"token":TOKEN,"jsonrpc":"2.0","id":3,"method":"capture.audio.start","params":{}})
    )
    .unwrap();
    line.clear();
    reader.read_line(&mut line).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&line).unwrap(),
        json!({"jsonrpc":"2.0","id":3,"error":{"code":-32602,"message":"outputDir is required"}})
    );
    writeln!(
        stream,
        "{}",
        json!({"token":TOKEN,"jsonrpc":"2.0","id":4,"method":"capture.audio.stop"})
    )
    .unwrap();
    line.clear();
    reader.read_line(&mut line).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&line).unwrap(),
        json!({"jsonrpc":"2.0","id":4,"error":{"code":-32000,"message":"no capture active"}})
    );
    writeln!(
        stream,
        "{}",
        json!({"token":TOKEN,"jsonrpc":"2.0","id":5,"method":"capture.audio.start","params":{"outputDir":"relative"}})
    ).unwrap();
    line.clear();
    reader.read_line(&mut line).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&line).unwrap(),
        json!({"jsonrpc":"2.0","id":5,"error":{"code":-32602,"message":"outputDir must be absolute"}})
    );
    writeln!(
        stream,
        "{}",
        json!([
            {"token":TOKEN,"jsonrpc":"2.0","id":6,"method":"health.ping"},
            {"token":TOKEN,"jsonrpc":"2.0","id":7,"method":"unknown"},
            {"jsonrpc":"2.0","method":"health.ping"}
        ])
    )
    .unwrap();
    line.clear();
    reader.read_line(&mut line).unwrap();
    // A batch is authorized per request: the third element carries no token, so it is refused and answered
    // with a null id (the helper never echoes its token back).
    assert_eq!(
        serde_json::from_str::<Value>(&line).unwrap(),
        json!([
            {"jsonrpc":"2.0","id":6,"result":{"ready":true}},
            {"jsonrpc":"2.0","id":7,"error":{"code":-32601,"message":"Method not found"}},
            {"jsonrpc":"2.0","id":null,"error":{"code":-32001,"message":"Unauthorized"}}
        ])
    );
    drop(helper);
    std::fs::remove_file(socket).unwrap();
    std::fs::remove_dir(dir).unwrap();
}

#[test]
fn helper_exits_when_its_owner_dies() {
    let dir =
        std::env::temp_dir().join(format!("agent-native-helper-owner-{}", std::process::id()));
    std::fs::create_dir(&dir).unwrap();
    let socket = dir.join("rpc.sock");
    // The shell owns the helper and the read end of its stderr, waits for its socket, then dies
    // without stopping it, as a crashed app does.
    let owner = Command::new("/bin/sh")
        .arg("-c")
        .arg(
            r#"mkfifo "$2"; cat "$2" >/dev/null & reader=$!
"$0" --socket "$1" >/dev/null 2>"$2" & echo $!
while [ ! -S "$1" ]; do sleep 0.05; done; kill $reader"#,
        )
        .arg(env!("CARGO_BIN_EXE_agent-native-capture-helper"))
        .arg(&socket)
        .arg(dir.join("stderr"))
        .env("CAPTURE_HELPER_TOKEN", TOKEN)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .unwrap();
    assert!(owner.status.success());
    let pid: i32 = String::from_utf8(owner.stdout)
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(3);
    while unsafe { libc::kill(pid, 0) } == 0 {
        assert!(Instant::now() < deadline, "helper {pid} outlived its owner");
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(!socket.exists());
    let _ = std::fs::remove_dir_all(dir);
}
