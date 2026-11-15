use crate::{
    adhoc_meetings_watcher::DetectionEngine,
    meetings_watcher::{MeetingItem, ScheduledWatcher},
    send, Client,
};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

pub struct Watcher {
    stop: Sender<()>,
    calendars: Arc<Mutex<HashMap<String, ScheduledWatcher>>>,
    thread: Option<JoinHandle<()>>,
}

impl Watcher {
    pub fn start(client: Client) -> Self {
        let (stop, stopped) = mpsc::channel();
        let calendars = Arc::new(Mutex::new(HashMap::<String, ScheduledWatcher>::new()));
        let calendar_state = calendars.clone();
        let (events, receiver) = mpsc::sync_channel::<Value>(32);
        thread::spawn(move || forward_events(client, receiver));
        let thread = thread::spawn(move || {
            let mut detector = DetectionEngine::default();
            loop {
                for event in detector.sample(Instant::now()) {
                    if events.send(event).is_err() {
                        return;
                    }
                }
                let due = match calendar_state.lock() {
                    Ok(calendars) => calendars.iter().flat_map(|(owner, calendar)| {
                        calendar.due(chrono::Utc::now()).into_iter().map(move |(meeting, seconds)| json!({"owner":owner,"source":"calendar","meeting":meeting,"secondsUntil":seconds}))
                    }).collect::<Vec<_>>(),
                    Err(_) => { eprintln!("meeting calendar state poisoned"); return; }
                };
                for event in due {
                    if events.send(event).is_err() {
                        return;
                    }
                }
                match stopped.recv_timeout(Duration::from_secs(2)) {
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                    _ => return,
                }
            }
        });
        Self {
            stop,
            calendars,
            thread: Some(thread),
        }
    }

    pub fn update_calendar(
        &self,
        owner: String,
        meetings: Vec<MeetingItem>,
        lead_seconds: i64,
    ) -> Result<(), String> {
        let mut calendars = self
            .calendars
            .lock()
            .map_err(|_| "meeting calendar state poisoned")?;
        let calendar = calendars.entry(owner).or_default();
        calendar.set_lead_seconds(lead_seconds);
        calendar.update(meetings);
        Ok(())
    }

    pub fn remove_calendar(&self, owner: &str) -> Result<(), String> {
        self.calendars
            .lock()
            .map_err(|_| "meeting calendar state poisoned")?
            .remove(owner);
        Ok(())
    }
}

fn forward_events(client: Client, receiver: mpsc::Receiver<Value>) {
    for event in receiver {
        let method = match event.get("type").and_then(Value::as_str) {
            Some("ended") => "meetings.detect.ended",
            Some("abstained") => "meetings.detect.abstained",
            _ => "meetings.detect.detected",
        };
        if send(
            &client,
            json!({"jsonrpc":"2.0", "method":method, "params":event}),
        )
        .is_err()
        {
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::os::unix::net::UnixStream;
    use std::sync::{Arc, Mutex};

    #[test]
    fn detection_events_cross_the_socket_as_notifications() {
        let (writer, reader) = UnixStream::pair().unwrap();
        let (tx, rx) = mpsc::channel();
        tx.send(json!({"platform":"zoom", "source":"native"}))
            .unwrap();
        drop(tx);
        forward_events(Arc::new(Mutex::new(writer)), rx);
        let mut line = String::new();
        BufReader::new(reader).read_line(&mut line).unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&line).unwrap(),
            json!({"jsonrpc":"2.0","method":"meetings.detect.detected","params":{"platform":"zoom","source":"native"}})
        );
    }
}

impl Drop for Watcher {
    fn drop(&mut self) {
        let _ = self.stop.send(());
        if let Some(thread) = self.thread.take() {
            if thread.join().is_err() {
                eprintln!("meeting detection worker panicked");
            }
        }
    }
}

#[cfg(test)]
mod end_forwarding_tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::os::unix::net::UnixStream;
    #[test]
    fn forwards_end_to_end_method() {
        let (writer, reader) = UnixStream::pair().unwrap();
        let (tx, rx) = mpsc::channel();
        tx.send(json!({"type":"ended","source":"native","platform":"call"}))
            .unwrap();
        drop(tx);
        forward_events(Arc::new(Mutex::new(writer)), rx);
        let mut line = String::new();
        BufReader::new(reader).read_line(&mut line).unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&line).unwrap()["method"],
            "meetings.detect.ended"
        );
    }
}

#[cfg(test)]
mod abstain_forwarding_tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::os::unix::net::UnixStream;
    #[test]
    fn forwards_abstention_separately_from_end() {
        let (writer, reader) = UnixStream::pair().unwrap();
        let (tx, rx) = mpsc::channel();
        tx.send(json!({"type":"abstained", "source":"native", "platform":"call"}))
            .unwrap();
        drop(tx);
        forward_events(Arc::new(Mutex::new(writer)), rx);
        let mut line = String::new();
        BufReader::new(reader).read_line(&mut line).unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&line).unwrap()["method"],
            "meetings.detect.abstained"
        );
    }
}
