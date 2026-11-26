use crate::{
    adhoc_meetings_watcher::DetectionEngine,
    meetings_watcher::{MeetingItem, ScheduledWatcher},
    send, Client,
};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::mpsc::{self, Sender};
#[cfg(test)]
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

enum CalendarCommand {
    Update {
        owner: String,
        meetings: Vec<MeetingItem>,
        lead_seconds: i64,
    },
    Remove(String),
    Stop,
}

pub struct Watcher {
    stop: Sender<()>,
    calendar: Sender<CalendarCommand>,
    threads: Option<[JoinHandle<()>; 2]>,
}

impl Watcher {
    pub fn start(client: Client) -> Self {
        let (stop, stopped) = mpsc::channel();
        let (calendar, commands) = mpsc::channel();
        let (events, receiver) = mpsc::sync_channel::<Value>(32);
        thread::spawn(move || forward_events(client, receiver));
        let calendar_events = events.clone();
        let scheduled = thread::spawn(move || watch_calendars(commands, calendar_events));
        let detected = thread::spawn(move || {
            let mut detector = DetectionEngine::default();
            loop {
                for event in detector.sample(Instant::now()) {
                    if events.send(event).is_err() {
                        return;
                    }
                }
                match stopped.recv_timeout(detector.sample_interval(Instant::now())) {
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                    _ => return,
                }
            }
        });
        Self {
            stop,
            calendar,
            threads: Some([scheduled, detected]),
        }
    }

    pub fn update_calendar(
        &self,
        owner: String,
        meetings: Vec<MeetingItem>,
        lead_seconds: i64,
    ) -> Result<(), String> {
        self.calendar
            .send(CalendarCommand::Update {
                owner,
                meetings,
                lead_seconds,
            })
            .map_err(|_| "meeting calendar watcher unavailable".into())
    }

    pub fn remove_calendar(&self, owner: &str) -> Result<(), String> {
        self.calendar
            .send(CalendarCommand::Remove(owner.to_string()))
            .map_err(|_| "meeting calendar watcher unavailable".into())
    }
}

fn watch_calendars(commands: mpsc::Receiver<CalendarCommand>, events: mpsc::SyncSender<Value>) {
    let mut calendars = HashMap::<String, ScheduledWatcher>::new();
    let apply = |command, calendars: &mut HashMap<String, ScheduledWatcher>| {
        match command {
            CalendarCommand::Update {
                owner,
                meetings,
                lead_seconds,
            } => {
                calendars.entry(owner).or_default().update(
                    meetings,
                    chrono::Utc::now(),
                    lead_seconds,
                );
            }
            CalendarCommand::Remove(owner) => {
                calendars.remove(&owner);
            }
            CalendarCommand::Stop => return false,
        }
        true
    };
    loop {
        for command in commands.try_iter() {
            if !apply(command, &mut calendars) {
                return;
            }
        }
        let now = chrono::Utc::now();
        let mut deadline = None;
        for (owner, calendar) in &mut calendars {
            let (due, next) = calendar.poll(now);
            for (meeting, hide_at) in due {
                if events.send(json!({"owner":owner,"source":"calendar","meeting":meeting,"hideAt":hide_at})).is_err() {
                    return;
                }
            }
            if let Some(next) = next {
                deadline = Some(deadline.map_or(next, |previous| std::cmp::min(previous, next)));
            }
        }
        let command = if let Some(deadline) = deadline {
            let remaining = (deadline - chrono::Utc::now()).to_std().unwrap_or_default();
            match commands.recv_timeout(remaining.min(Duration::from_secs(1))) {
                Ok(command) => command,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => return,
            }
        } else {
            match commands.recv() {
                Ok(command) => command,
                Err(_) => return,
            }
        };
        if !apply(command, &mut calendars) {
            return;
        }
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
        let _ = self.calendar.send(CalendarCommand::Stop);
        for thread in self.threads.take().into_iter().flatten() {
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
