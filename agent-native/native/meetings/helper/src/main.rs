#[cfg(target_os = "macos")]
mod accessibility;
#[cfg(target_os = "macos")]
mod adhoc_meetings_watcher;
#[cfg(target_os = "macos")]
mod audio;
#[cfg(target_os = "macos")]
mod call_activity;
#[cfg(target_os = "macos")]
mod capture_audio_bus;
#[cfg(target_os = "macos")]
mod capture_pcm;
#[cfg(target_os = "macos")]
mod capture_stop;
#[cfg(target_os = "macos")]
mod chunk_audio;
#[cfg(target_os = "macos")]
mod echo_guard;
#[cfg(target_os = "macos")]
mod meeting_levels;
#[cfg(target_os = "macos")]
mod meetings;
#[cfg(target_os = "macos")]
mod meeting_microphone;
#[cfg(target_os = "macos")]
mod meetings_watcher;
#[cfg(target_os = "macos")]
mod system_audio;
#[cfg(target_os = "macos")]
mod voice_microphone;
#[cfg(target_os = "macos")]
mod voice_preroll;

#[cfg(target_os = "macos")]
mod logfile {
    pub(crate) fn diagnostic(message: &str) {
        eprintln!("{message}");
    }
}

use serde_json::{json, Value};
use std::env;
use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
#[cfg(target_os = "macos")]
use std::os::unix::fs::OpenOptionsExt;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread;
#[cfg(target_os = "macos")]
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_MESSAGE_BYTES: u64 = 64 * 1024;
type Client = Arc<Mutex<UnixStream>>;
#[cfg(target_os = "macos")]
struct Session {
    owner: Arc<()>,
    capture: Option<audio::Capture>,
    voice: Option<voice_preroll::VoiceCapture>,
    stop_error: Option<String>,
    _lease: Option<CaptureLease>,
}
#[cfg(target_os = "macos")]
struct CaptureLease(PathBuf);
#[cfg(target_os = "macos")]
impl CaptureLease {
    fn create(directory: &Path) -> io::Result<Self> {
        let path = directory.join("capture-helper.pid");
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&path)?;
        if let Err(error) = writeln!(file, "{}", std::process::id()) {
            let _ = fs::remove_file(&path);
            return Err(error);
        }
        Ok(Self(path))
    }
}
#[cfg(target_os = "macos")]
impl Drop for CaptureLease {
    fn drop(&mut self) {
        if let Err(error) = fs::remove_file(&self.0) {
            if error.kind() != io::ErrorKind::NotFound {
                eprintln!("capture lease cleanup failed: {error}");
            }
        }
    }
}
#[cfg(target_os = "macos")]
type State = Arc<Mutex<Option<Session>>>;
#[cfg(not(target_os = "macos"))]
type State = Arc<Mutex<()>>;

fn send(client: &Client, message: Value) -> io::Result<()> {
    let mut stream = client
        .lock()
        .map_err(|_| io::Error::other("client lock poisoned"))?;
    serde_json::to_writer(&mut *stream, &message)?;
    stream.write_all(b"\n")
}

fn handle(client: UnixStream, state: State, fake_capture: bool) -> io::Result<()> {
    client.set_write_timeout(Some(std::time::Duration::from_secs(2)))?;
    let owner = Arc::new(());
    #[cfg(target_os = "macos")]
    let _connection = Connection {
        state: state.clone(),
        owner: owner.clone(),
    };
    let mut reader = BufReader::new(client.try_clone()?);
    let writer = Arc::new(Mutex::new(client));
    let mut watcher = WatcherState::default();
    loop {
        let mut line = Vec::new();
        let read = reader
            .by_ref()
            .take(MAX_MESSAGE_BYTES + 1)
            .read_until(b'\n', &mut line)?;
        if read == 0 {
            break;
        }
        if read as u64 > MAX_MESSAGE_BYTES || line.last() != Some(&b'\n') {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "message too large",
            ));
        }
        let request: Value = match serde_json::from_slice(&line) {
            Ok(value) => value,
            Err(_) => {
                send(
                    &writer,
                    json!({"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}),
                )?;
                continue;
            }
        };
        let response = if let Value::Array(requests) = request {
            if requests.is_empty() {
                Some(invalid_request())
            } else {
                let mut responses = Vec::new();
                for request in requests {
                    if let Some(response) =
                        dispatch(request, &state, &writer, &owner, &mut watcher, fake_capture)?
                    {
                        responses.push(response);
                    }
                }
                (!responses.is_empty()).then_some(Value::Array(responses))
            }
        } else {
            dispatch(request, &state, &writer, &owner, &mut watcher, fake_capture)?
        };
        if let Some(response) = response {
            send(&writer, response)?;
        }
    }
    Ok(())
}

fn guard_voice_arm(
    fake_capture: bool,
    arm: impl FnOnce() -> Result<Value, Value>,
) -> Result<Value, Value> {
    if fake_capture {
        return Err(
            json!({"code":-32004,"message":"voice pre-roll is unavailable in fake capture mode"}),
        );
    }
    arm()
}

#[cfg(test)]
mod voice_arm_guard_tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn fake_capture_never_invokes_hardware_arm() {
        let called = Cell::new(false);
        let result = guard_voice_arm(true, || {
            called.set(true);
            Ok(json!({"armed":true}))
        });
        assert_eq!(result.unwrap_err()["code"], -32004);
        assert!(!called.get());
    }
    #[cfg(target_os = "macos")]
    #[test]
    fn other_connection_cannot_stop_or_disarm_session() {
        let owner = Arc::new(());
        let other = Arc::new(());
        let state: State = Arc::new(Mutex::new(Some(Session {
            owner,
            capture: None,
            voice: None,
            stop_error: None,
            _lease: None,
        })));
        let level = voice_level(&state, &other).unwrap_err();
        assert_eq!(level["message"], "capture belongs to another connection");
        let mark = voice_mark(&state, &other).unwrap_err();
        let unmark = voice_unmark(&state, &other).unwrap_err();
        let stop = voice_stop(&state, &other).unwrap_err();
        let disarm = voice_disarm(&state, &other).unwrap_err();
        assert_eq!(mark["message"], "capture belongs to another connection");
        assert_eq!(unmark["message"], "capture belongs to another connection");
        assert_eq!(stop["message"], "capture belongs to another connection");
        assert_eq!(disarm["message"], "capture belongs to another connection");
        assert!(state.lock().unwrap().is_some());
    }
}

fn invalid_request() -> Value {
    json!({"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"Invalid Request"}})
}

fn dispatch(
    request: Value,
    state: &State,
    writer: &Client,
    owner: &Arc<()>,
    watcher: &mut WatcherState,
    fake_capture: bool,
) -> io::Result<Option<Value>> {
    let id = request.get("id").cloned();
    let token = std::env::var("CAPTURE_HELPER_TOKEN").unwrap_or_default();
    if token.len() < 32 || request.get("token").and_then(Value::as_str) != Some(token.as_str()) {
        return Ok(Some(
            json!({"jsonrpc":"2.0","id":id,"error":{"code":-32001,"message":"Unauthorized"}}),
        ));
    }
    if request.get("jsonrpc") != Some(&json!("2.0"))
        || !request.get("method").is_some_and(Value::is_string)
        || id
            .as_ref()
            .is_some_and(|id| !(id.is_null() || id.is_string() || id.is_number()))
        || request
            .get("params")
            .is_some_and(|params| !(params.is_array() || params.is_object()))
    {
        return Ok(Some(invalid_request()));
    }
    let result = match request["method"].as_str().unwrap() {
        "health.ping" => Ok(json!({"ready":true})),
        "capture.audio.start" => start_audio(state, writer, &request, owner, fake_capture),
        "capture.audio.stop" => stop_audio(state, owner),
        "capture.voice.arm" => guard_voice_arm(fake_capture, || voice_arm(state, owner, &request)),
        "capture.voice.mark" => voice_mark(state, owner),
        "capture.voice.level" => voice_level(state, owner),
        "capture.voice.unmark" => voice_unmark(state, owner),
        "capture.voice.start" => voice_start(state, owner, &request),
        "capture.voice.stop" => voice_stop(state, owner),
        "capture.voice.disarm" => voice_disarm(state, owner),
        "meetings.detect.start" => start_meetings(watcher, writer),
        "meetings.detect.updateCalendar" => update_meeting_calendar(watcher, &request),
        "meetings.detect.removeCalendar" => remove_meeting_calendar(watcher, &request),
        "meetings.detect.stop" => stop_meetings(watcher),
        "calendar.read.status" => Ok(calendar_status()),
        "calendar.read.list" => calendar_list(&request),
        "calendar.read.requestAccess" => Ok(calendar_request_access()),
        "events.test" => {
            send(
                writer,
                json!({"jsonrpc":"2.0","method":"events.test","params":{"message":"ready"}}),
            )?;
            Ok(json!({"sent":true}))
        }
        _ => Err(json!({"code":-32601,"message":"Method not found"})),
    };
    Ok(id.map(|id| match result {
        Ok(result) => json!({"jsonrpc":"2.0","id":id,"result":result}),
        Err(error) => json!({"jsonrpc":"2.0","id":id,"error":error}),
    }))
}

#[cfg(target_os = "macos")]
type WatcherState = Option<meetings::Watcher>;
#[cfg(not(target_os = "macos"))]
type WatcherState = ();

#[cfg(target_os = "macos")]
fn start_meetings(watcher: &mut WatcherState, writer: &Client) -> Result<Value, Value> {
    if watcher.is_some() {
        return Err(json!({"code":-32000,"message":"meeting detection already active"}));
    }
    *watcher = Some(meetings::Watcher::start(writer.clone()));
    Ok(json!({"started":true,"browserAvailable":accessibility::macos::is_trusted(false)}))
}
#[cfg(not(target_os = "macos"))]
fn start_meetings(_: &mut WatcherState, _: &Client) -> Result<Value, Value> {
    Ok(json!({"status":"unavailable","reason":"meeting detection requires macOS"}))
}
#[cfg(target_os = "macos")]
fn stop_meetings(watcher: &mut WatcherState) -> Result<Value, Value> {
    if watcher.take().is_none() {
        return Err(json!({"code":-32000,"message":"meeting detection not active"}));
    }
    Ok(json!({"stopped":true}))
}
#[cfg(not(target_os = "macos"))]
fn stop_meetings(_: &mut WatcherState) -> Result<Value, Value> {
    Err(json!({"code":-32000,"message":"meeting detection requires macOS"}))
}

#[cfg(target_os = "macos")]
fn meeting_owner(request: &Value) -> Result<&str, Value> {
    request
        .get("params")
        .and_then(|params| params.get("owner"))
        .and_then(Value::as_str)
        .filter(|owner| !owner.is_empty() && owner.len() <= 256)
        .ok_or_else(|| json!({"code":-32602,"message":"owner is required"}))
}
#[cfg(target_os = "macos")]
fn update_meeting_calendar(watcher: &mut WatcherState, request: &Value) -> Result<Value, Value> {
    let owner = meeting_owner(request)?;
    let events = request
        .get("params")
        .and_then(|p| p.get("meetings"))
        .and_then(Value::as_array)
        .filter(|events| events.len() <= 200)
        .ok_or_else(
            || json!({"code":-32602,"message":"meetings must be an array of at most 200 items"}),
        )?;
    let lead_seconds = match request
        .get("params")
        .and_then(|p| p.get("notificationLeadSeconds"))
    {
        None => meetings_watcher::DEFAULT_REMINDER_LEAD_SECS,
        Some(value) => value
            .as_i64()
            .filter(|value| {
                [
                    0,
                    meetings_watcher::DEFAULT_REMINDER_LEAD_SECS,
                    60,
                    300,
                    600,
                ]
                .contains(value)
            })
            .ok_or_else(|| json!({"code":-32602,"message":"invalid notification lead time"}))?,
    };
    let meetings = serde_json::from_value(Value::Array(events.clone()))
        .map_err(|_| json!({"code":-32602,"message":"invalid meetings"}))?;
    let watcher = watcher
        .as_ref()
        .ok_or_else(|| json!({"code":-32000,"message":"meeting detection not active"}))?;
    watcher
        .update_calendar(owner.to_string(), meetings, lead_seconds)
        .map_err(|message| json!({"code":-32603,"message":message}))?;
    Ok(json!({"updated":true}))
}
#[cfg(not(target_os = "macos"))]
fn update_meeting_calendar(_: &mut WatcherState, _: &Value) -> Result<Value, Value> {
    Err(json!({"code":-32000,"message":"meeting detection requires macOS"}))
}
#[cfg(target_os = "macos")]
fn remove_meeting_calendar(watcher: &mut WatcherState, request: &Value) -> Result<Value, Value> {
    let owner = meeting_owner(request)?;
    let watcher = watcher
        .as_ref()
        .ok_or_else(|| json!({"code":-32000,"message":"meeting detection not active"}))?;
    watcher
        .remove_calendar(owner)
        .map_err(|message| json!({"code":-32603,"message":message}))?;
    Ok(json!({"removed":true}))
}
#[cfg(not(target_os = "macos"))]
fn remove_meeting_calendar(_: &mut WatcherState, _: &Value) -> Result<Value, Value> {
    Err(json!({"code":-32000,"message":"meeting detection requires macOS"}))
}

fn calendar_status() -> Value {
    // Older clients must never fall back to an OS calendar or mistake this for a grant.
    json!({"status":"unavailable", "granted":false, "reason":"Connect a calendar provider in your workspace"})
}

fn calendar_request_access() -> Value {
    calendar_status()
}

fn calendar_list(request: &Value) -> Result<Value, Value> {
    let hours = request
        .get("params")
        .and_then(|p| p.get("withinHours"))
        .and_then(Value::as_u64)
        .filter(|hours| (1..=720).contains(hours))
        .ok_or_else(|| json!({"code":-32602,"message":"withinHours must be between 1 and 720"}))?;
    let _ = hours;
    Ok(calendar_result::<Value>(Err(
        "Connect a calendar provider in your workspace".into(),
    )))
}

fn calendar_result<T: serde::Serialize>(result: Result<Vec<T>, String>) -> Value {
    match result {
        Ok(events) => json!({"status":"ok", "events":events}),
        Err(reason) => json!({"status":"unavailable", "reason":reason}),
    }
}

fn bind_meeting_levels_recording_id(
    mut message: Value,
    recording_id: Option<&str>,
) -> Option<Value> {
    if message.get("method").and_then(Value::as_str) != Some("capture.audio.levels") {
        return Some(message);
    }
    let recording_id = recording_id?;
    let params = message.get_mut("params")?.as_object_mut()?;
    params.insert("recordingId".into(), json!(recording_id));
    Some(message)
}

#[cfg(target_os = "macos")]
fn requested_recording_id(request: &Value) -> Result<Option<String>, Value> {
    match request
        .get("params")
        .and_then(|params| params.get("recordingId"))
    {
        None => Ok(None),
        Some(Value::String(id)) if valid_recording_id(id) => Ok(Some(id.clone())),
        Some(_) => Err(json!({"code":-32602,"message":"invalid recording ID"})),
    }
}

#[cfg(target_os = "macos")]
fn valid_recording_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    if bytes.len() != 36
        || bytes[8] != b'-'
        || bytes[13] != b'-'
        || bytes[18] != b'-'
        || bytes[23] != b'-'
    {
        return false;
    }
    bytes.iter().enumerate().all(|(index, byte)| match index {
        8 | 13 | 18 | 23 => *byte == b'-',
        14 => *byte == b'4',
        19 => matches!(*byte, b'8' | b'9' | b'a' | b'b'),
        _ => byte.is_ascii_digit() || (b'a'..=b'f').contains(byte),
    })
}

#[cfg(target_os = "macos")]
fn start_audio(
    state: &State,
    writer: &Client,
    request: &Value,
    owner: &Arc<()>,
    fake_capture: bool,
) -> Result<Value, Value> {
    let recording_id = requested_recording_id(request)?;
    let directory = request
        .get("params")
        .and_then(|p| p.get("outputDir"))
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| json!({"code":-32602,"message":"outputDir is required"}))?;
    if !Path::new(directory).is_absolute() {
        return Err(json!({"code":-32602,"message":"outputDir must be absolute"}));
    }
    let capture_system = match request.get("params").and_then(|p| p.get("captureSystem")) {
        None => true,
        Some(Value::Bool(value)) => *value,
        Some(_) => return Err(json!({"code":-32602,"message":"captureSystem must be a boolean"})),
    };
    let chunked = match request.get("params").and_then(|p| p.get("chunked")) {
        None => false,
        Some(Value::Bool(value)) => *value,
        Some(_) => return Err(json!({"code":-32602,"message":"chunked must be a boolean"})),
    };
    let microphone_target = request["params"]
        .get("microphoneTarget")
        .and_then(meeting_microphone::Target::parse);
    let speaker_target = request["params"]
        .get("speakerTarget")
        .and_then(accessibility::SpeakerTarget::parse);
    let mut active = state
        .lock()
        .map_err(|_| json!({"code":-32603,"message":"capture state lock poisoned"}))?;
    if active.is_some() {
        return Err(json!({"code":-32000,"message":"capture already active"}));
    }
    let lease = Some(CaptureLease::create(Path::new(directory)).map_err(
        |error| json!({"code":-32000,"message":format!("cannot create capture lease: {error}")}),
    )?);
    let (tx, rx) = std::sync::mpsc::sync_channel::<Value>(32);
    let client = writer.clone();
    thread::spawn(move || {
        for event in rx {
            if send(&client, event).is_err() {
                break;
            }
        }
    });
    let event_recording_id = recording_id.clone();
    let event = Arc::new(move |message| {
        let Some(message) =
            bind_meeting_levels_recording_id(message, event_recording_id.as_deref())
        else {
            return;
        };
        let _ = tx.try_send(message);
    });
    #[cfg(feature = "fake-capture")]
    let capture = if fake_capture {
        audio::start_fake(Path::new(directory), capture_system, chunked)
    } else {
        audio::start(
            Path::new(directory),
            capture_system,
            chunked,
            event,
            speaker_target,
            microphone_target,
        )
    };
    #[cfg(not(feature = "fake-capture"))]
    let capture = {
        let _ = fake_capture;
        audio::start(
            Path::new(directory),
            capture_system,
            chunked,
            event,
            speaker_target,
            microphone_target,
        )
    };
    let capture = capture.map_err(|message| json!({"code":-32000,"message":message}))?;
    // This is the helper's acknowledgement-time wall clock, recorded only
    // after audio::start has successfully returned. It is not sample PTS.
    // A clock read failure must not invalidate an already-running capture.
    let capture_started_at_unix_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|duration| u64::try_from(duration.as_millis()).ok())
        .filter(|timestamp| (1..=9_007_199_254_740_991).contains(timestamp));
    let handles = capture.handles();
    *active = Some(Session {
        owner: owner.clone(),
        capture: Some(capture),
        voice: None,
        stop_error: None,
        _lease: lease,
    });
    let mut result = json!({"handles":handles});
    if let Some(timestamp) = capture_started_at_unix_ms {
        result["captureStartedAtUnixMs"] = json!(timestamp);
    }
    Ok(result)
}

#[cfg(target_os = "macos")]
fn stop_audio(state: &State, owner: &Arc<()>) -> Result<Value, Value> {
    let mut active = state
        .lock()
        .map_err(|_| json!({"code":-32603,"message":"capture state lock poisoned"}))?;
    if active
        .as_ref()
        .is_some_and(|session| !Arc::ptr_eq(&session.owner, owner))
    {
        return Err(json!({"code":-32000,"message":"capture belongs to another connection"}));
    }
    let session = active
        .as_mut()
        .ok_or_else(|| json!({"code":-32000,"message":"no capture active"}))?;
    if session.voice.is_some() {
        return Err(json!({"code":-32000,"message":"voice capture active"}));
    }
    if let Some(message) = &session.stop_error {
        return Err(json!({"code":-32000,"message":message}));
    }
    let capture = session
        .capture
        .take()
        .ok_or_else(|| json!({"code":-32000,"message":"capture stop state is unavailable"}))?;
    match capture.stop() {
        Ok(handles) => {
            *active = None;
            Ok(json!({"handles":handles}))
        }
        Err(message) => {
            session.stop_error = Some(message.clone());
            Err(json!({"code":-32000,"message":message}))
        }
    }
}

#[cfg(target_os = "macos")]
fn voice_error(message: impl ToString) -> Value {
    let message = message.to_string();
    let code = if message == "voice-preroll-overflow" {
        -32005
    } else {
        -32000
    };
    json!({"code":code,"message":message})
}
#[cfg(target_os = "macos")]
fn voice_arm(state: &State, owner: &Arc<()>, request: &Value) -> Result<Value, Value> {
    let root = request
        .get("params")
        .and_then(|p| p.get("outputRoot"))
        .and_then(Value::as_str)
        .filter(|v| !v.is_empty() && v.len() <= 4096 && Path::new(v).is_absolute())
        .ok_or_else(|| json!({"code":-32602,"message":"absolute outputRoot is required"}))?;
    let mut active = state.lock().map_err(voice_error)?;
    if active.is_some() {
        return Err(voice_error("capture already active"));
    }
    let device = match request.get("params").and_then(|p| p.get("microphoneId")) {
        None | Some(Value::Null) => None,
        Some(Value::String(value))
            if !value.is_empty() && value.len() <= 512 && !value.chars().any(char::is_control) =>
        {
            Some(value.as_str())
        }
        _ => return Err(json!({"code":-32602,"message":"invalid microphone selection"})),
    };
    let voice = voice_preroll::VoiceCapture::arm(Path::new(root), device).map_err(voice_error)?;
    *active = Some(Session {
        owner: owner.clone(),
        capture: None,
        voice: Some(voice),
        stop_error: None,
        _lease: None,
    });
    Ok(json!({"armed":true}))
}
#[cfg(target_os = "macos")]
fn with_voice<T>(
    state: &State,
    owner: &Arc<()>,
    f: impl FnOnce(&mut voice_preroll::VoiceCapture) -> Result<T, String>,
) -> Result<T, Value> {
    let mut active = state.lock().map_err(voice_error)?;
    let session = active
        .as_mut()
        .ok_or_else(|| voice_error("voice is not armed"))?;
    if !Arc::ptr_eq(&session.owner, owner) {
        return Err(voice_error("capture belongs to another connection"));
    }
    let voice = session
        .voice
        .as_mut()
        .ok_or_else(|| voice_error("audio capture active"))?;
    f(voice).map_err(voice_error)
}
#[cfg(target_os = "macos")]
fn voice_level(state: &State, owner: &Arc<()>) -> Result<Value, Value> {
    let level = with_voice(state, owner, |voice| voice.level())?;
    Ok(json!({"level":level}))
}
#[cfg(not(target_os = "macos"))]
fn voice_level(_: &State, _: &Arc<()>) -> Result<Value, Value> {
    Err(json!({"code":-32000,"message":"voice capture is unavailable"}))
}
#[cfg(target_os = "macos")]
fn voice_mark(state: &State, owner: &Arc<()>) -> Result<Value, Value> {
    with_voice(state, owner, |voice| voice.mark())?;
    Ok(json!({"marked":true}))
}
#[cfg(target_os = "macos")]
fn voice_unmark(state: &State, owner: &Arc<()>) -> Result<Value, Value> {
    with_voice(state, owner, |voice| voice.unmark())?;
    Ok(json!({"marked":false}))
}
#[cfg(not(target_os = "macos"))]
fn voice_mark(_: &State, _: &Arc<()>) -> Result<Value, Value> {
    Err(json!({"code":-32000,"message":"audio capture requires macOS"}))
}
#[cfg(not(target_os = "macos"))]
fn voice_unmark(_: &State, _: &Arc<()>) -> Result<Value, Value> {
    Err(json!({"code":-32000,"message":"audio capture requires macOS"}))
}
#[cfg(target_os = "macos")]
fn voice_start(state: &State, owner: &Arc<()>, request: &Value) -> Result<Value, Value> {
    let directory = request
        .get("params")
        .and_then(|p| p.get("outputDir"))
        .and_then(Value::as_str)
        .filter(|v| !v.is_empty() && v.len() <= 4096 && Path::new(v).is_absolute())
        .ok_or_else(|| json!({"code":-32602,"message":"absolute outputDir is required"}))?;
    with_voice(state, owner, |voice| voice.start(Path::new(directory)))?;
    Ok(json!({"recording":true}))
}
#[cfg(target_os = "macos")]
fn voice_stop(state: &State, owner: &Arc<()>) -> Result<Value, Value> {
    let path = with_voice(state, owner, |voice| voice.stop())?;
    Ok(json!({"handles":{"microphone":path}}))
}
#[cfg(target_os = "macos")]
fn voice_disarm(state: &State, owner: &Arc<()>) -> Result<Value, Value> {
    let mut active = state.lock().map_err(voice_error)?;
    let session = active
        .as_ref()
        .ok_or_else(|| voice_error("voice is not armed"))?;
    if !Arc::ptr_eq(&session.owner, owner) {
        return Err(voice_error("capture belongs to another connection"));
    }
    if session.voice.is_none() {
        return Err(voice_error("audio capture active"));
    }
    let voice = active
        .take()
        .and_then(|session| session.voice)
        .ok_or_else(|| voice_error("voice is not armed"))?;
    voice.disarm().map_err(voice_error)?;
    Ok(json!({"armed":false}))
}
#[cfg(not(target_os = "macos"))]
fn voice_arm(_: &State, _: &Arc<()>, _: &Value) -> Result<Value, Value> {
    Err(json!({"code":-32000,"message":"audio capture requires macOS"}))
}
#[cfg(not(target_os = "macos"))]
fn voice_start(_: &State, _: &Arc<()>, _: &Value) -> Result<Value, Value> {
    voice_arm(&Arc::new(Mutex::new(())), &Arc::new(()), &Value::Null)
}
#[cfg(not(target_os = "macos"))]
fn voice_stop(_: &State, _: &Arc<()>) -> Result<Value, Value> {
    voice_arm(&Arc::new(Mutex::new(())), &Arc::new(()), &Value::Null)
}
#[cfg(not(target_os = "macos"))]
fn voice_disarm(_: &State, _: &Arc<()>) -> Result<Value, Value> {
    voice_arm(&Arc::new(Mutex::new(())), &Arc::new(()), &Value::Null)
}

#[cfg(not(target_os = "macos"))]
fn start_audio(
    _state: &State,
    _writer: &Client,
    _request: &Value,
    _owner: &Arc<()>,
    _fake_capture: bool,
) -> Result<Value, Value> {
    Err(json!({"code":-32000,"message":"audio capture requires macOS"}))
}
#[cfg(not(target_os = "macos"))]
fn stop_audio(_state: &State, _owner: &Arc<()>) -> Result<Value, Value> {
    Err(json!({"code":-32000,"message":"audio capture requires macOS"}))
}

#[cfg(target_os = "macos")]
struct Connection {
    state: State,
    owner: Arc<()>,
}
#[cfg(target_os = "macos")]
impl Drop for Connection {
    fn drop(&mut self) {
        let Ok(mut state) = self.state.lock() else {
            eprintln!("capture state lock poisoned during disconnect");
            return;
        };
        if state
            .as_ref()
            .is_some_and(|session| Arc::ptr_eq(&session.owner, &self.owner))
        {
            if let Some(session) = state.take() {
                if let Some(voice) = session.voice {
                    if let Err(error) = voice.disarm() {
                        eprintln!("voice disarm on disconnect failed: {error}");
                    }
                }
                if let Some(capture) = session.capture {
                    if let Err(error) = capture.stop() {
                        eprintln!("capture stop on disconnect failed: {error}");
                    }
                }
            }
        }
    }
}

#[cfg(all(test, target_os = "macos"))]
mod detection_tests {
    #[cfg(feature = "fake-capture")]
    #[test]
    fn failed_finalization_keeps_session_and_lease_until_disconnect() {
        use super::*;
        let dir = std::env::temp_dir().join(format!(
            "capture-finalize-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&dir).unwrap();
        let owner = Arc::new(());
        let lease = CaptureLease::create(&dir).unwrap();
        let capture = audio::start_fake(&dir, true, true).unwrap();
        fs::remove_file(dir.join("microphone-2.part")).unwrap();
        let state: State = Arc::new(Mutex::new(Some(Session {
            owner: owner.clone(),
            capture: Some(capture),
            voice: None,
            stop_error: None,
            _lease: Some(lease),
        })));
        let first = stop_audio(&state, &owner).unwrap_err();
        assert!(state.lock().unwrap().is_some());
        assert!(dir.join("capture-helper.pid").exists());
        assert_eq!(stop_audio(&state, &owner).unwrap_err(), first);
        drop(state);
        assert!(!dir.join("capture-helper.pid").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn scheduled_events_are_emitted_once_per_start_time() {
        let now = "2026-11-01T12:00:00Z"
            .parse::<chrono::DateTime<chrono::Utc>>()
            .unwrap();
        let mut state = crate::meetings_watcher::ScheduledWatcher::default();
        let item = crate::meetings_watcher::MeetingItem {
            id: "one".into(),
            title: Some("Team".into()),
            scheduled_start: Some((now + chrono::Duration::seconds(30)).to_rfc3339()),
            scheduled_end: Some((now + chrono::Duration::hours(1)).to_rfc3339()),
            join_url: None,
            platform: None,
            source: None,
        };
        state.update(vec![item.clone()], now, 58);
        assert_eq!(state.poll(now).0.len(), 1);
        assert_eq!(state.poll(now).0.len(), 0);
        state.update(vec![], now, 58);
        assert_eq!(state.poll(now).0.len(), 0);
        let mut rescheduled = item;
        rescheduled.scheduled_start = Some((now + chrono::Duration::seconds(40)).to_rfc3339());
        state.update(vec![rescheduled], now, 58);
        assert_eq!(state.poll(now).0.len(), 1);
    }

    #[test]
    fn sustained_call_produces_one_detection() {
        let now = std::time::Instant::now();
        let mut detector = crate::adhoc_meetings_watcher::DetectionEngine::default();
        assert!(detector
            .observe_native(now, "zoom", Some(true), false)
            .is_none());
        assert!(detector
            .observe_native(
                now + std::time::Duration::from_secs(3),
                "zoom",
                Some(true),
                false
            )
            .is_some());
        assert!(detector
            .observe_native(
                now + std::time::Duration::from_secs(5),
                "zoom",
                Some(true),
                false
            )
            .is_none());
    }
}

#[cfg(test)]
mod calendar_tests {
    use super::*;

    #[test]
    fn helper_calendar_endpoints_never_request_or_grant_local_access() {
        let status = calendar_status();
        assert_eq!(status["status"], "unavailable");
        assert_eq!(status["granted"], false);
        assert_eq!(calendar_request_access(), status);
        let listed = calendar_list(&json!({"params":{"withinHours":24}})).unwrap();
        assert_eq!(listed["status"], "unavailable");
        assert!(listed.get("events").is_none());
        assert_eq!(listed["reason"], status["reason"]);
        assert!(calendar_list(&json!({"params":{"withinHours":0}})).is_err());
    }

    #[test]
    fn calendar_missing_permission_is_unavailable_not_empty_success() {
        let response = calendar_result::<Value>(Err("Calendar access denied".into()));
        assert_eq!(
            response,
            json!({"status":"unavailable", "reason":"Calendar access denied"})
        );
        assert!(response.get("events").is_none());
        assert_eq!(
            calendar_result::<Value>(Ok(vec![])),
            json!({"status":"ok", "events":[]})
        );
    }
}

#[cfg(test)]
mod meeting_levels_protocol_tests {
    use super::*;

    fn levels_event() -> Value {
        json!({
            "jsonrpc":"2.0",
            "method":"capture.audio.levels",
            "params":{
                "microphone":0.25,
                "system":0.5,
                "systemEnabled":true,
                "microphoneMuted":null,
                "systemMuted":null
            }
        })
    }

    #[test]
    fn paired_levels_are_bound_to_the_validated_recording_id() {
        let id = "00000000-0000-4000-8000-000000000001";
        let message = bind_meeting_levels_recording_id(levels_event(), Some(id)).unwrap();
        assert_eq!(message["params"]["recordingId"], id);
    }

    #[test]
    fn legacy_requests_suppress_paired_levels_but_keep_old_events() {
        assert!(bind_meeting_levels_recording_id(levels_event(), None).is_none());
        let peak = json!({
            "jsonrpc":"2.0",
            "method":"capture.audio.level",
            "params":{"source":"microphone","level":0.5}
        });
        assert_eq!(
            bind_meeting_levels_recording_id(peak.clone(), None),
            Some(peak)
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn optional_recording_id_accepts_the_router_uuid_shape_and_rejects_other_values() {
        let id = "00000000-0000-4000-8000-000000000001";
        assert_eq!(
            requested_recording_id(&json!({"params":{"recordingId":id}})).unwrap(),
            Some(id.into())
        );
        assert_eq!(requested_recording_id(&json!({"params":{}})).unwrap(), None);
        for value in [
            json!("00000000-0000-4000-7000-000000000001"),
            json!("00000000-0000-3000-8000-000000000001"),
            json!("00000000-0000-4000-8000-00000000000A"),
            json!(42),
            Value::Null,
        ] {
            assert!(requested_recording_id(&json!({"params":{"recordingId":value}})).is_err());
        }
    }
}

struct SocketPath(PathBuf);
impl Drop for SocketPath {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn serve(path: &Path, fake_capture: bool) -> io::Result<()> {
    // Bind before spawning threads so the restrictive umask applies atomically.
    // Never unlink an existing endpoint: it may belong to a running helper.
    let previous_mask = unsafe { libc::umask(0o177) };
    let listener = UnixListener::bind(path);
    unsafe { libc::umask(previous_mask) };
    let listener = listener?;
    let _path = SocketPath(path.to_owned());
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
    eprintln!("capture helper listening on {}", path.display());
    let state = State::default();
    for stream in listener.incoming() {
        match stream {
            Ok(stream) => {
                let state = state.clone();
                thread::spawn(move || {
                    if let Err(error) = handle(stream, state, fake_capture) {
                        eprintln!("client: {error}");
                    }
                });
            }
            Err(error) => eprintln!("accept: {error}"),
        }
    }
    Ok(())
}

/// launchd adopts the helper when its owner dies without stopping it (crash, SIGKILL, update
/// relaunch). An adopted helper would keep detection and audio devices open with nobody to stop it.
fn exit_with_owner(socket: PathBuf) {
    let owner = unsafe { libc::getppid() };
    let exit = move || {
        // The owner took the read end of stderr with it; eprintln! would panic on EPIPE here.
        let _ = writeln!(
            io::stderr(),
            "capture helper: owner process {owner} exited; shutting down"
        );
        let _ = fs::remove_file(&socket);
        if let Some(directory) = socket.parent() {
            let _ = fs::remove_dir(directory);
        }
        std::process::exit(0);
    };
    if owner == 1 {
        exit();
    }
    thread::spawn(move || loop {
        thread::sleep(std::time::Duration::from_millis(250));
        if unsafe { libc::getppid() } != owner {
            exit();
        }
    });
}

fn main() -> io::Result<()> {
    let mut args = env::args_os().skip(1);
    let (path, fake_capture) = match (args.next(), args.next(), args.next(), args.next()) {
        (Some(flag), Some(path), None, None) if flag == "--socket" => (PathBuf::from(path), false),
        #[cfg(feature = "fake-capture")]
        (Some(flag), Some(path), Some(fake), None)
            if flag == "--socket" && fake == "--fake-capture" =>
        {
            (PathBuf::from(path), true)
        }
        _ => {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "usage: agent-native-capture-helper --socket PATH",
            ))
        }
    };
    if env::var("CAPTURE_HELPER_TOKEN").map_or(true, |token| token.len() < 32) {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "CAPTURE_HELPER_TOKEN is required",
        ));
    }
    exit_with_owner(path.clone());
    serve(&path, fake_capture)
}
