use crate::chunk_audio::{CHUNK_SAMPLES, FIRST_CHUNK_SAMPLES, SAMPLES_PER_MS};
use serde::Serialize;
use serde_json::Value;
use std::fs::OpenOptions;
use std::io::Write;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

const POLL: Duration = Duration::from_millis(500);
const MAX_GAP_MS: u64 = 750;

pub(super) enum SpeakerPlatform {
    Meet { room: url::Url, document: usize },
    Teams,
    Zoom,
}

pub(crate) struct SpeakerTarget {
    pub(super) platform: SpeakerPlatform,
    pub(super) bundle: String,
    pub(super) pid: i32,
    pub(super) window: usize,
}

impl SpeakerTarget {
    pub(crate) fn parse(value: &Value) -> Option<Self> {
        let pid = i32::try_from(value["pid"].as_i64()?)
            .ok()
            .filter(|&pid| pid > 0)?;
        let window = value["windowId"].as_str()?.parse().ok()?;
        let bundle = value["bundleId"].as_str()?.to_ascii_lowercase();
        let platform = match value["platform"].as_str()? {
            "meet" => SpeakerPlatform::Meet {
                room: meet_room(&bundle, value["joinUrl"].as_str()?)?,
                document: value["documentId"].as_str()?.parse().ok()?,
            },
            "teams" if bundle == "com.microsoft.teams2" => SpeakerPlatform::Teams,
            "zoom" if bundle == "us.zoom.xos" => SpeakerPlatform::Zoom,
            _ => return None,
        };
        Some(Self {
            platform,
            bundle,
            pid,
            window,
        })
    }
}

pub(super) fn meet_room(bundle: &str, raw: &str) -> Option<url::Url> {
    let bundle = bundle.to_ascii_lowercase();
    if !matches!(
        bundle.as_str(),
        "com.google.chrome" | "com.google.chrome.beta"
    ) && !(crate::call_activity::is_meet_pwa(&bundle)
        && bundle.starts_with("com.google.chrome."))
    {
        return None;
    }
    let mut meeting = url::Url::parse(raw).ok()?;
    let code = meeting.path().strip_prefix('/')?.trim_end_matches('/');
    if meeting.scheme() != "https"
        || meeting.host_str() != Some("meet.google.com")
        || !meeting.username().is_empty()
        || meeting.password().is_some()
        || meeting.port().is_some()
        || !code.split('-').map(str::len).eq([3, 4, 3])
        || !code
            .bytes()
            .all(|byte| byte == b'-' || byte.is_ascii_lowercase())
    {
        return None;
    }
    meeting.set_path(&format!("/{code}"));
    meeting.set_query(None);
    meeting.set_fragment(None);
    Some(meeting)
}

impl SpeakerPlatform {
    pub(super) fn active_speaker<'a>(&self, windows: &'a [SpeakerNode]) -> Option<&'a str> {
        let [meeting] = windows else { return None };
        match self {
            Self::Meet { .. } => meet_speaker(meeting),
            Self::Teams => {
                let mut tiles = Vec::new();
                meeting.collect(&is_teams_tile, &mut tiles);
                let mut active = tiles.into_iter().filter(|tile| {
                    tile.find(&|node| node.has_class("vdi-frame-occlusion"))
                        .is_some()
                });
                let tile = active.next()?;
                if active.next().is_some() {
                    return None;
                }
                if tile
                    .find(&|node| {
                        node.label
                            .as_deref()
                            .is_some_and(|label| label.starts_with("Myself video, "))
                    })
                    .is_some()
                {
                    return None;
                }
                let mut labels = Vec::new();
                tile.collect(
                    &|node| {
                        matches!(node.role.as_str(), "AXImage" | "AXMenuItem")
                            && node.label.is_some()
                    },
                    &mut labels,
                );
                let names = labels
                    .into_iter()
                    .filter_map(|node| teams_name(node.label.as_deref()?));
                single_name(names)
            }
            Self::Zoom => {
                meeting.find(&|node| {
                    node.role == "AXButton"
                        && matches!(
                            node.label.as_deref(),
                            Some("Hide thumbnail video" | "Show active speaker video")
                        )
                })?;
                let text = |node: &SpeakerNode| node.role == "AXStaticText" && node.label.is_some();
                let mut labels = Vec::new();
                let mut outlines = Vec::new();
                meeting.collect(&|node| node.role == "AXOutline", &mut outlines);
                for outline in outlines {
                    outline.collect(&text, &mut labels);
                }
                let self_name = single_name(labels.into_iter().filter_map(|node| {
                    let label = node.label.as_deref()?;
                    label
                        .strip_suffix(" (me)")
                        .or_else(|| label.strip_suffix(" (you)"))
                }))?;
                let mut labels = Vec::new();
                meeting.collect(&text, &mut labels);
                let talking = single_name(
                    labels
                        .into_iter()
                        .filter_map(|node| node.label.as_deref()?.strip_prefix("Talking: ")),
                )?;
                (!talking.eq_ignore_ascii_case(self_name)).then_some(talking)
            }
        }
    }
}

pub(super) fn only_match<T>(mut candidates: impl Iterator<Item = T>) -> Option<T> {
    let found = candidates.next()?;
    candidates.next().is_none().then_some(found)
}

pub(super) fn sample_speaker(
    allowed: &impl Fn() -> bool,
    written_samples: &impl Fn() -> Option<u64>,
    last_sample: &mut u64,
    read: impl FnOnce() -> Option<String>,
) -> Option<(u64, Instant, String)> {
    if !allowed() {
        return None;
    }
    let before = written_samples()?;
    if before <= *last_sample {
        return None;
    }
    *last_sample = before;
    let name = read()?;
    *last_sample = written_samples()?;
    let offset = *last_sample / SAMPLES_PER_MS;
    let now = Instant::now();
    allowed().then_some((offset, now, name))
}

#[derive(Default)]
pub(super) struct SpeakerNode {
    pub role: String,
    pub classes: Vec<String>,
    pub label: Option<String>,
    pub children: Vec<Self>,
}

impl SpeakerNode {
    fn has_class(&self, class: &str) -> bool {
        self.classes.iter().any(|value| value == class)
    }

    fn find(&self, matches: &impl Fn(&Self) -> bool) -> Option<&Self> {
        if matches(self) {
            return Some(self);
        }
        self.children.iter().find_map(|child| child.find(matches))
    }

    fn collect<'a>(&'a self, matches: &impl Fn(&Self) -> bool, nodes: &mut Vec<&'a Self>) {
        if matches(self) {
            nodes.push(self);
            return;
        }
        for child in &self.children {
            child.collect(matches, nodes);
        }
    }
}

fn meet_speaker(meeting: &SpeakerNode) -> Option<&str> {
    let mut tiles = Vec::new();
    meeting.collect(
        &|node| node.has_class("dkjMxf") || node.has_class("aGWPv"),
        &mut tiles,
    );
    let static_text = |node: &SpeakerNode| node.role == "AXStaticText";
    let mut active = tiles
        .iter()
        .filter(|tile| tile.find(&|node| node.has_class("kssMZb")).is_some());
    let tile = active.next()?;
    if active.next().is_some()
        || tile
            .find(&|node| {
                node.has_class("aGWPv")
                    || node.label.as_deref().is_some_and(|label| {
                        label.eq_ignore_ascii_case("you")
                            || label.to_ascii_lowercase().ends_with(" (you)")
                    })
            })
            .is_some()
    {
        return None;
    }
    let mut labels = Vec::new();
    tile.collect(&static_text, &mut labels);
    let name = single_name(labels.into_iter().filter_map(|node| node.label.as_deref()))?;
    let matches_self = tiles.iter().any(|tile| {
        tile.has_class("aGWPv")
            && tile
                .find(&static_text)
                .and_then(|node| node.label.as_deref())
                .is_some_and(|label| {
                    let label = label.trim();
                    label.eq_ignore_ascii_case(name)
                        || label
                            .strip_suffix(" (You)")
                            .is_some_and(|label| label.eq_ignore_ascii_case(name))
                })
    });
    (!matches_self).then_some(name)
}

fn is_teams_tile(node: &SpeakerNode) -> bool {
    matches!(node.role.as_str(), "AXMenuItem" | "AXImage")
        && node
            .find(&|child| {
                child.has_class("vdi-occlusion") || child.has_class("vdi-frame-occlusion")
            })
            .is_some()
}

fn teams_name(label: &str) -> Option<&str> {
    let name = label
        .strip_suffix(", Context menu is available")
        .or_else(|| label.strip_suffix(", Has context menu"))?;
    (!name.contains(", ") && name != "Myself video").then_some(name)
}

fn clean_name(name: &str) -> Option<&str> {
    let name = name.trim();
    (!name.is_empty()
        && name.len() <= 160
        && !name.chars().any(char::is_control)
        && !name.eq_ignore_ascii_case("you")
        && !name.eq_ignore_ascii_case("me"))
    .then_some(name)
}

fn single_name<'a>(names: impl Iterator<Item = &'a str>) -> Option<&'a str> {
    let mut names = names.map(clean_name);
    let name = names.next()??;
    names.all(|other| other == Some(name)).then_some(name)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SpeakerObservation<'a> {
    start_offset_ms: u64,
    end_offset_ms: u64,
    participant_name: &'a str,
}

pub(super) fn observation_ranges(start: u64, end: u64) -> impl Iterator<Item = (u64, u64, u64)> {
    let first = FIRST_CHUNK_SAMPLES / SAMPLES_PER_MS;
    let length = CHUNK_SAMPLES / SAMPLES_PER_MS;
    std::iter::successors(Some(start), move |&offset| {
        let boundary = if offset < first {
            first
        } else {
            first + ((offset - first) / length + 1) * length
        };
        (boundary < end).then_some(boundary)
    })
    .take_while(move |&offset| offset < end)
    .map(move |offset| {
        if offset < first {
            (0, offset, end.min(first))
        } else {
            let seq = 1 + (offset - first) / length;
            (seq, offset, end.min(first + seq * length))
        }
    })
}

pub(super) fn write_observations(
    directory: &Path,
    start: u64,
    end: u64,
    name: &str,
) -> std::io::Result<()> {
    for (seq, start_offset_ms, end_offset_ms) in observation_ranges(start, end) {
        let mut line = serde_json::to_vec(&SpeakerObservation {
            start_offset_ms,
            end_offset_ms,
            participant_name: name,
        })?;
        line.push(b'\n');
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(directory.join(format!("system-{seq}.speakers.jsonl")))?;
        if !file.metadata()?.is_file() {
            return Err(std::io::ErrorKind::InvalidData.into());
        }
        file.write_all(&line)?;
    }
    Ok(())
}

pub(super) fn confirmed_span<'a>(
    previous: Option<(u64, Instant, &'a str)>,
    current: (u64, Instant, &'a str),
) -> Option<(u64, u64, &'a str)> {
    let (start, previous_at, previous_name) = previous?;
    let (end, now, name) = current;
    (name == previous_name
        && end > start
        && end - start <= MAX_GAP_MS
        && now.duration_since(previous_at) <= Duration::from_millis(MAX_GAP_MS))
    .then_some((start, end, name))
}

pub(crate) struct SpeakerMonitor {
    running: Arc<AtomicBool>,
    stop: Option<Sender<()>>,
    worker: Option<JoinHandle<()>>,
}

impl Drop for SpeakerMonitor {
    fn drop(&mut self) {
        self.running.store(false, Ordering::Relaxed);
        self.stop.take();
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

pub(crate) fn monitor_speakers(
    target: SpeakerTarget,
    directory: PathBuf,
    written_samples: impl Fn() -> Option<u64> + Send + 'static,
) -> Option<SpeakerMonitor> {
    let (stop, stopped) = mpsc::channel();
    let running = Arc::new(AtomicBool::new(true));
    let worker_running = running.clone();
    let worker = std::thread::Builder::new()
        .name("meeting-speakers".into())
        .spawn(move || {
            let mut previous: Option<(u64, Instant, String)> = None;
            let mut last_sample = 0;
            let allowed =
                || worker_running.load(Ordering::Relaxed) && super::macos::is_trusted(false);
            while let Err(RecvTimeoutError::Timeout) = stopped.recv_timeout(POLL) {
                let reading = sample_speaker(&allowed, &written_samples, &mut last_sample, || {
                    let deadline = Instant::now() + Duration::from_millis(200);
                    let tree = super::macos::speaker_window(&target, deadline, &allowed)?;
                    Some(
                        target
                            .platform
                            .active_speaker(std::slice::from_ref(&tree))?
                            .to_owned(),
                    )
                });
                if !worker_running.load(Ordering::Relaxed) {
                    break;
                }
                if let Some((offset, at, name)) = &reading {
                    let previous = previous
                        .as_ref()
                        .map(|(offset, at, name)| (*offset, *at, name.as_str()));
                    if let Some((start, end, name)) = confirmed_span(previous, (*offset, *at, name))
                    {
                        if write_observations(&directory, start, end, name).is_err() {
                            break;
                        }
                    }
                }
                previous = reading;
            }
        })
        .ok()?;
    Some(SpeakerMonitor {
        running,
        stop: Some(stop),
        worker: Some(worker),
    })
}
