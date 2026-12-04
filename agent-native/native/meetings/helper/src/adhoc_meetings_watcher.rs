//! Detects native and browser-based ad hoc calls.
//!
//! Reuses `MeetingsWatcherState` session (server URL + cookie + auth token)
//! so the popover only needs to push credentials once, and its rejection
//! budget (`Poller::AdhocMeetings`) so a dead session stops attempting
//! `create-meeting` after a few 401s instead of once a minute per call.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[cfg(feature = "tauri-host")]
use tauri::{AppHandle, Emitter, Manager};

#[cfg(feature = "tauri-host")]
use crate::config::{feature_config, MeetingTranscriptionMode};
#[cfg(feature = "tauri-host")]
use crate::dlog;
#[cfg(feature = "tauri-host")]
use crate::meetings_watcher::{
    find_matching_calendar_meeting, parse_meetings, MeetingItem, MeetingsSessionSnapshot,
    MeetingsWatcherState, Poller, SessionCredentials, CALENDAR_MATCH_WINDOW_MINUTES,
};

const POLL_SECS: u64 = 2;

/// How strongly a detection identifies a meeting. CoreAudio reports browser
/// microphone use per process, so a browser candidate identified only by the
/// focused URL cannot tell the call from another tab using the microphone.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum DetectionEvidence {
    Strong,
    BrowserProcessOnly,
}

impl DetectionEvidence {
    pub(crate) fn for_browser_candidate(browser_process_mic_only: bool) -> Self {
        if browser_process_mic_only {
            Self::BrowserProcessOnly
        } else {
            Self::Strong
        }
    }

    /// Only strong evidence may start recording without asking.
    pub(crate) fn allows_auto_start(self) -> bool {
        self == Self::Strong
    }

    #[cfg_attr(feature = "tauri-host", allow(dead_code))]
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Strong => "strong",
            Self::BrowserProcessOnly => "browserProcessOnly",
        }
    }
}

#[cfg_attr(feature = "tauri-host", allow(dead_code))]
pub(crate) fn detection_event(
    platform: &str,
    evidence: DetectionEvidence,
    browser_bundle_id: Option<&str>,
) -> serde_json::Value {
    match browser_bundle_id {
        Some(bundle) => serde_json::json!({
            "platform": platform,
            "source": "browser",
            "browserBundleId": bundle,
            "evidence": evidence.as_str(),
        }),
        None => serde_json::json!({
            "platform": platform,
            "source": "native",
            "evidence": evidence.as_str(),
        }),
    }
}

const MIC_DWELL: Duration = Duration::from_secs(3);

const FRONT_DWELL: Duration = Duration::from_secs(9);

const JOIN_GRACE: Duration = Duration::from_secs(20);

const MIC_DROP_GRACE: Duration = Duration::from_secs(8);

const MIC_UNREADABLE_GRACE: Duration = Duration::from_secs(45);

const CALL_END: Duration = Duration::from_secs(2);

const COOLDOWN_SECS: i64 = 8 * 60;

const CALENDAR_SOFT_GUARD_SECS: i64 = 3 * 60;

const CREATE_RETRY_BACKOFF_SECS: i64 = 60;

const CREATE_DOUBT_TTL_SECS: i64 = 5 * 60;

const RECONCILE_SKEW_SECS: i64 = 10;

const RECONCILE_PAGE_LIMIT: usize = 200;

const RECONCILE_MAX_PAGES: usize = 5;

type BrowserProcessKey = (i32, &'static str);

const NATIVE_CALL_APPS: &[(&str, &str, &[&str])] = &[
    #[cfg(feature = "tauri-host")]
    ("zoom", "Zoom", &["us.zoom.xos", "us.zoom.ZoomClips"]),
    #[cfg(not(feature = "tauri-host"))]
    ("zoom", "Zoom", &["us.zoom.xos"]),
    (
        "teams",
        "Microsoft Teams",
        &["com.microsoft.teams2", "com.microsoft.teams"],
    ),
    ("slack", "Slack", &["com.tinyspeck.slackmacgap"]),
    (
        "webex",
        "Webex",
        &["com.cisco.webexmeetingsapp", "Cisco-Systems.Spark"],
    ),
    ("whatsapp", "WhatsApp", &["net.whatsapp.WhatsApp"]),
    ("8x8", "8x8 Work", &["com.electron.8x8---virtual-office"]),
    (
        "aircall",
        "Aircall",
        &["io.aircall.phone", "io.aircall.workspace"],
    ),
    (
        "facetime",
        "FaceTime",
        &["com.apple.FaceTime", "com.apple.avconferenced"],
    ),
    ("voov", "VooV Meeting", &["com.tencent.tencentmeeting"]),
    ("tuple", "Tuple", &["app.tuple.app"]),
    ("discord", "Discord", &["com.hnc.Discord"]),
    ("dialpad", "Dialpad", &["com.electron.dialpad"]),
    (
        "dialpad-meetings",
        "Dialpad Meetings",
        &["com.electron.uberconference"],
    ),
    ("gather", "Gather", &["com.gather.Gather"]),
    ("gather-v2", "Gather V2", &["com.gather.GatherV2"]),
    ("clickup", "ClickUp", &["com.clickup.desktop-app"]),
    ("lark", "Lark", &["com.larksuite.larkApp"]),
    ("roam", "Roam", &["inc.wonder.roam"]),
    ("ringcentral", "RingCentral", &["com.ringcentral.glip"]),
    (
        "telemost",
        "Yandex Telemost",
        &["ru.yandex.desktop.telemost"],
    ),
    #[cfg(feature = "tauri-host")]
    (
        "meet",
        "Google Meet",
        &["com.google.Chrome.app.kjgfgldnnfoeklkmfkjfagphfepbbdan"],
    ),
    #[cfg(feature = "tauri-host")]
    (
        "meet-chrome-beta",
        "Google Meet",
        &["com.google.Chrome.beta.app.kjgfgldnnfoeklkmfkjfagphfepbbdan"],
    ),
    #[cfg(feature = "tauri-host")]
    (
        "meet-dia",
        "Google Meet",
        &["company.thebrowser.dia.app.kjgfgldnnfoeklkmfkjfagphfepbbdan"],
    ),
];

const BROWSER_PLATFORM_TITLES: &[(&str, &str)] = &[
    ("meet", "Google Meet meeting detected"),
    ("teams", "Teams meeting detected"),
    ("zoom", "Zoom meeting detected"),
    ("webex", "Webex meeting detected"),
];

#[derive(Default)]
pub struct AdhocMeetingsWatcherState {
    inner: Mutex<AdhocMeetingsWatcherInner>,
}

#[derive(Default)]
struct AdhocMeetingsWatcherInner {
    prompt_cooldown_until: HashMap<String, i64>,
    dismissed_until: HashMap<String, i64>,
    evidence: HashMap<String, CallEvidence>,
    browser_associations: HashMap<&'static str, BrowserCallAssociation>,
    session_notified: HashMap<String, bool>,
    create_in_doubt_since: HashMap<String, i64>,
}

#[cfg(feature = "tauri-host")]
#[derive(Debug)]
enum CreateFailure {
    NotCommitted(String),
    Ambiguous(String),
    /// The server rejected the session; nothing was written.
    Unauthorized(String),
}

#[cfg(feature = "tauri-host")]
impl CreateFailure {
    fn message(&self) -> &str {
        match self {
            CreateFailure::NotCommitted(m)
            | CreateFailure::Ambiguous(m)
            | CreateFailure::Unauthorized(m) => m,
        }
    }

    fn is_ambiguous(&self) -> bool {
        matches!(self, CreateFailure::Ambiguous(_))
    }
}

#[cfg(feature = "tauri-host")]
#[derive(Debug)]
enum LookupError {
    Unauthorized,
    Other(String),
}

#[cfg(feature = "tauri-host")]
impl std::fmt::Display for LookupError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            LookupError::Unauthorized => write!(f, "list-meetings http 401/403"),
            LookupError::Other(msg) => write!(f, "{msg}"),
        }
    }
}

#[cfg(feature = "tauri-host")]
fn is_auth_rejection(status: reqwest::StatusCode) -> bool {
    status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CallState {
    Live,
    Pending,
    Idle,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct BrowserCallCandidate {
    pid: i32,
    bundle_id: &'static str,
    platform: &'static str,
}

#[derive(Debug, Clone)]
struct BrowserCallAssociation {
    pid: i32,
    bundle_id: &'static str,
    platform: &'static str,
    evidence: CallEvidence,
}

#[derive(Debug, Default)]
struct BrowserCallUpdates {
    live_platforms: Vec<&'static str>,
    live_browser_bundle_ids: HashMap<&'static str, &'static str>,
    ended_platforms: Vec<&'static str>,
    ended_browser_bundle_ids: HashMap<&'static str, &'static str>,
    abstained_platforms: Vec<&'static str>,
    abstained_browser_bundle_ids: HashMap<&'static str, &'static str>,
}

#[derive(Debug, Default, Clone, Copy)]
struct CallEvidence {
    front_since: Option<Instant>,
    mic_since: Option<Instant>,
    mic_last_true: Option<Instant>,
    mic_silent_since: Option<Instant>,
    mic_unreadable_since: Option<Instant>,
    call_ended: bool,
    mic_abstained: bool,
    mic_was_authoritative: bool,
}

impl CallEvidence {
    fn observe(&mut self, now: Instant, mic: Option<bool>, frontmost: bool) {
        if frontmost {
            self.front_since.get_or_insert(now);
        } else {
            self.front_since = None;
        }
        match mic {
            Some(true) => {
                self.mic_last_true = Some(now);
                self.mic_since.get_or_insert(now);
                self.mic_silent_since = None;
                self.mic_unreadable_since = None;
            }
            Some(false) => {
                self.mic_unreadable_since = None;
                let silent_since = *self.mic_silent_since.get_or_insert(now);
                let silent_for = now.saturating_duration_since(silent_since);
                if silent_for >= MIC_DROP_GRACE {
                    self.mic_since = None;
                }
                if self.mic_last_true.is_some() && silent_for >= CALL_END {
                    self.end_call(now);
                }
            }
            None => {
                self.mic_unreadable_since.get_or_insert(now);
                self.mic_silent_since = None;
            }
        }
        let authoritative = self.mic_is_authoritative(now);
        if self.mic_was_authoritative && !authoritative {
            self.mic_abstained = true;
        }
        self.mic_was_authoritative = authoritative;
    }

    fn end_call(&mut self, now: Instant) {
        self.call_ended = true;
        self.mic_since = None;
        self.mic_last_true = None;
        self.mic_silent_since = None;
        self.mic_was_authoritative = false;
        if self.front_since.is_some() {
            self.front_since = Some(now);
        }
    }

    fn mic_ever_spoke(&self) -> bool {
        self.mic_last_true.is_some() || self.mic_since.is_some()
    }

    fn mic_is_authoritative(&self, now: Instant) -> bool {
        self.mic_ever_spoke()
            && !self
                .mic_unreadable_since
                .is_some_and(|since| now.saturating_duration_since(since) >= MIC_UNREADABLE_GRACE)
    }

    fn mic_live(&self, now: Instant, mic: Option<bool>) -> bool {
        if mic == Some(true) {
            return true;
        }
        let (Some(since), Some(last)) = (self.mic_since, self.mic_last_true) else {
            return false;
        };
        if last.saturating_duration_since(since) < MIC_DWELL {
            return false;
        }
        if self
            .mic_silent_since
            .is_some_and(|since| now.saturating_duration_since(since) >= MIC_DROP_GRACE)
        {
            return false;
        }
        !self
            .mic_unreadable_since
            .is_some_and(|since| now.saturating_duration_since(since) >= MIC_UNREADABLE_GRACE)
    }

    fn classify(&self, now: Instant, mic: Option<bool>, frontmost: bool) -> CallState {
        if self.mic_live(now, mic) {
            let since = self.mic_since.unwrap_or(now);
            return if now.saturating_duration_since(since) >= MIC_DWELL {
                CallState::Live
            } else {
                CallState::Pending
            };
        }
        let Some(front_since) = self.front_since.filter(|_| frontmost) else {
            return CallState::Idle;
        };
        let front_for = now.saturating_duration_since(front_since);
        match mic {
            None => {
                if front_for >= FRONT_DWELL {
                    CallState::Live
                } else {
                    CallState::Pending
                }
            }
            _ => {
                if front_for < JOIN_GRACE {
                    CallState::Pending
                } else {
                    CallState::Idle
                }
            }
        }
    }

    fn take_call_ended(&mut self) -> bool {
        std::mem::take(&mut self.call_ended)
    }

    fn take_mic_abstained(&mut self) -> bool {
        std::mem::take(&mut self.mic_abstained)
    }
}

impl AdhocMeetingsWatcherInner {
    fn note_prompted(&mut self, platform: &str, now_ts: i64) {
        self.session_notified.insert(platform.to_string(), true);
        self.prompt_cooldown_until
            .insert(platform.to_string(), now_ts + COOLDOWN_SECS);
    }

    fn note_dismissed(&mut self, platform: &str, now_ts: i64) {
        self.session_notified.insert(platform.to_string(), true);
        self.dismissed_until
            .insert(platform.to_string(), now_ts + COOLDOWN_SECS);
    }

    fn end_call_session(&mut self, platform: &str) {
        self.session_notified.remove(platform);
        self.prompt_cooldown_until.remove(platform);
        self.dismissed_until.remove(platform);
        self.create_in_doubt_since.remove(platform);
    }

    fn note_create_failed(&mut self, platform: &str, now_ts: i64, ambiguous: bool) {
        self.session_notified.remove(platform);
        self.prompt_cooldown_until
            .insert(platform.to_string(), now_ts + CREATE_RETRY_BACKOFF_SECS);
        if ambiguous {
            self.create_in_doubt_since
                .entry(platform.to_string())
                .or_insert(now_ts);
        }
    }

    fn note_create_resolved(&mut self, platform: &str) {
        self.create_in_doubt_since.remove(platform);
    }

    fn defer_secondary_candidates(&mut self, platforms: &[&str]) {
        for platform in platforms {
            self.session_notified.insert((*platform).to_string(), true);
        }
    }

    fn create_doubt_since(&self, platform: &str) -> Option<i64> {
        self.create_in_doubt_since.get(platform).copied()
    }

    fn clear_tracking(&mut self, now_ts: i64) {
        self.evidence.clear();
        self.browser_associations.clear();
        self.create_in_doubt_since.clear();
        let notified: Vec<String> = self.session_notified.drain().map(|(p, _)| p).collect();
        for platform in notified {
            let until = now_ts + COOLDOWN_SECS;
            self.prompt_cooldown_until
                .entry(platform)
                .and_modify(|existing| *existing = (*existing).max(until))
                .or_insert(until);
        }
    }

    fn retain_live_cooldowns(&mut self, now_ts: i64) {
        self.prompt_cooldown_until
            .retain(|_, until| *until > now_ts);
        self.dismissed_until.retain(|_, until| *until > now_ts);

        let expired: Vec<String> = self
            .create_in_doubt_since
            .iter()
            .filter(|(_, since)| *since + CREATE_DOUBT_TTL_SECS <= now_ts)
            .map(|(platform, _)| platform.clone())
            .collect();
        for platform in expired {
            self.create_in_doubt_since.remove(&platform);
            let until = now_ts + COOLDOWN_SECS;
            self.prompt_cooldown_until
                .entry(platform)
                .and_modify(|existing| *existing = (*existing).max(until))
                .or_insert(until);
        }
    }

    fn is_suppressed(&self, platform: &str, now_ts: i64) -> bool {
        self.prompt_cooldown_until
            .get(platform)
            .copied()
            .unwrap_or(0)
            > now_ts
            || self.dismissed_until.get(platform).copied().unwrap_or(0) > now_ts
            || self
                .session_notified
                .get(platform)
                .copied()
                .unwrap_or(false)
    }

    fn browser_processes(&self) -> Vec<BrowserProcessKey> {
        self.browser_associations
            .values()
            .map(|association| (association.pid, association.bundle_id))
            .collect()
    }

    fn observe_browser_calls(
        &mut self,
        now: Instant,
        candidate: Option<BrowserCallCandidate>,
        mic_by_process: &HashMap<BrowserProcessKey, Option<bool>>,
    ) -> BrowserCallUpdates {
        if let Some(candidate) = candidate.filter(|candidate| {
            mic_by_process
                .get(&(candidate.pid, candidate.bundle_id))
                .copied()
                .flatten()
                == Some(true)
        }) {
            self.browser_associations.retain(|platform, association| {
                *platform == candidate.platform
                    || association.pid != candidate.pid
                    || association.bundle_id != candidate.bundle_id
            });
            let association = self
                .browser_associations
                .entry(candidate.platform)
                .or_insert_with(|| BrowserCallAssociation {
                    pid: candidate.pid,
                    bundle_id: candidate.bundle_id,
                    platform: candidate.platform,
                    evidence: CallEvidence::default(),
                });
            if association.pid != candidate.pid || association.bundle_id != candidate.bundle_id {
                *association = BrowserCallAssociation {
                    pid: candidate.pid,
                    bundle_id: candidate.bundle_id,
                    platform: candidate.platform,
                    evidence: CallEvidence::default(),
                };
            }
        }

        let mut updates = BrowserCallUpdates::default();
        let mut expired = Vec::new();
        for (platform, association) in &mut self.browser_associations {
            let mic = mic_by_process
                .get(&(association.pid, association.bundle_id))
                .copied()
                .flatten();
            association.evidence.observe(now, mic, false);

            if association.evidence.take_call_ended() {
                updates.ended_platforms.push(*platform);
                updates
                    .ended_browser_bundle_ids
                    .insert(*platform, association.bundle_id);
                expired.push(*platform);
                continue;
            }
            if association.evidence.take_mic_abstained() {
                updates.abstained_platforms.push(*platform);
                updates
                    .abstained_browser_bundle_ids
                    .insert(*platform, association.bundle_id);
                expired.push(*platform);
                continue;
            }
            if mic != Some(true) && !association.evidence.mic_is_authoritative(now) {
                expired.push(*platform);
                continue;
            }
            if association.evidence.classify(now, mic, false) == CallState::Live {
                updates.live_platforms.push(association.platform);
                updates
                    .live_browser_bundle_ids
                    .insert(association.platform, association.bundle_id);
            }
        }
        for platform in expired {
            self.browser_associations.remove(platform);
        }
        updates
    }
}

#[cfg(not(feature = "tauri-host"))]
const REJOIN_GRACE: Duration = Duration::from_secs(2);

#[cfg(not(feature = "tauri-host"))]
static NEXT_EPISODE_ID: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

#[cfg(not(feature = "tauri-host"))]
#[derive(Default)]
struct DetectionEpisode {
    evidence: CallEvidence,
    id: Option<u64>,
    ended_at: Option<Instant>,
    abstained: bool,
    zoom_call_host: Option<u32>,
}

#[cfg(not(feature = "tauri-host"))]
impl DetectionEpisode {
    fn awaiting_return(&self, now: Instant) -> bool {
        self.ended_at
            .is_some_and(|ended| now.saturating_duration_since(ended) < REJOIN_GRACE)
    }

    fn expire(&mut self, now: Instant) -> bool {
        if self.ended_at.is_some() && !self.awaiting_return(now) {
            *self = Self::default();
            return true;
        }
        false
    }

    fn observe(
        &mut self,
        now: Instant,
        mic: Option<bool>,
        frontmost: bool,
    ) -> Option<(&'static str, u64)> {
        self.expire(now);
        self.evidence.observe(now, mic, frontmost);
        if self.evidence.take_call_ended() {
            let id = self.id?;
            self.ended_at = Some(now);
            self.abstained = false;
            return Some(("ended", id));
        }
        if self.evidence.take_mic_abstained() {
            let id = self.id?;
            self.abstained = true;
            return Some(("abstained", id));
        }
        if self.ended_at.is_some() || self.abstained {
            if mic == Some(true) {
                self.ended_at = None;
                self.abstained = false;
                return self.id.map(|id| ("rejoined", id));
            }
            return None;
        }
        if !self.evidence.mic_is_authoritative(now) && !frontmost {
            self.id = None;
        }
        if self.id.is_none() && self.evidence.classify(now, mic, frontmost) == CallState::Live {
            let id = NEXT_EPISODE_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            self.id = Some(id);
            return Some(("detected", id));
        }
        None
    }
}

#[cfg(not(feature = "tauri-host"))]
struct BrowserMeeting {
    platform: &'static str,
    url: url::Url,
    speaker_window: Option<(usize, usize)>,
}

#[cfg(not(feature = "tauri-host"))]
impl BrowserMeeting {
    fn from_url(raw: &str) -> Option<Self> {
        let platform = platform_for_browser_url(raw)?;
        let mut url = url::Url::parse(raw).ok()?;
        let mut segments = url.path_segments()?;
        let first = segments.next()?;
        let second = segments.next().filter(|part| !part.is_empty());
        let is_meeting = match platform {
            "meet" => {
                first.split('-').map(str::len).eq([3, 4, 3])
                    && first
                        .bytes()
                        .all(|byte| byte == b'-' || byte.is_ascii_lowercase())
            }
            "zoom" => matches!(first, "j" | "w" | "s" | "my") && second.is_some(),
            "teams" => {
                first == "meet" && second.is_some()
                    || first == "l"
                        && second == Some("meetup-join")
                        && segments.next().is_some_and(|part| !part.is_empty())
            }
            "webex" => matches!(first, "meet" | "join") && second.is_some(),
            _ => false,
        };
        if !is_meeting {
            return None;
        }
        url.set_fragment(None);
        Some(Self {
            platform,
            url,
            speaker_window: None,
        })
    }

    fn same_call(&self, other: &Self) -> bool {
        self.url.origin() == other.url.origin()
            && self.url.path().trim_end_matches('/') == other.url.path().trim_end_matches('/')
    }
}

#[cfg(not(feature = "tauri-host"))]
#[derive(Default)]
struct BrowserEpisode {
    call: DetectionEpisode,
    meeting: Option<BrowserMeeting>,
}

#[cfg(not(feature = "tauri-host"))]
impl BrowserEpisode {
    fn observe(
        &mut self,
        now: Instant,
        mic: Option<bool>,
        read_meeting: impl FnOnce() -> Option<BrowserMeeting>,
        process: BrowserProcessKey,
        events: &mut Vec<serde_json::Value>,
    ) {
        if self.call.expire(now) {
            self.meeting = None;
        }
        let mut promoted = false;
        let ending = self.call.awaiting_return(now);
        let interrupted = self.call.evidence.mic_silent_since.is_some() || self.call.abstained;
        if mic == Some(true) && (self.meeting.is_none() || ending || interrupted) {
            let meeting = read_meeting();
            let same_call = self
                .meeting
                .as_ref()
                .zip(meeting.as_ref())
                .is_some_and(|(current, next)| current.same_call(next));
            if ending && !same_call {
                *self = Self::default();
            } else if interrupted && meeting.is_some() && !same_call {
                if let Some(id) = self.call.id {
                    events.push(self.event("ended", id, process));
                }
                *self = Self::default();
            }
            if let Some(meeting) = meeting {
                promoted = self.meeting.is_none() && self.call.id.is_some();
                self.meeting = Some(meeting);
            }
        }
        if let Some((kind, id)) = self.call.observe(now, mic, false) {
            events.push(self.event(kind, id, process));
        } else if let Some(id) = self.call.id.filter(|_| promoted) {
            events.push(self.event("updated", id, process));
        }
    }

    fn event(&self, kind: &str, id: u64, (pid, bundle): BrowserProcessKey) -> serde_json::Value {
        let mut event = detection_event(
            "unknown",
            DetectionEvidence::BrowserProcessOnly,
            Some(bundle),
        );
        if let Some(meeting) = &self.meeting {
            event["platform"] = serde_json::json!(meeting.platform);
            event["joinUrl"] = serde_json::json!(meeting.url.as_str());
            if let Some((window, document)) = meeting.speaker_window {
                set_speaker_window(&mut event, pid, window);
                event["speakerDocumentId"] = serde_json::json!(document.to_string());
            }
        }
        event["browserPid"] = serde_json::json!(pid);
        set_episode(&mut event, kind, id);
        event
    }
}

#[cfg(not(feature = "tauri-host"))]
fn set_speaker_window(event: &mut serde_json::Value, pid: i32, window: usize) {
    event["speakerPid"] = serde_json::json!(pid);
    event["speakerWindowId"] = serde_json::json!(window.to_string());
}

#[cfg(not(feature = "tauri-host"))]
fn set_episode(event: &mut serde_json::Value, kind: &str, id: u64) {
    event["type"] = serde_json::json!(kind);
    event["episodeId"] = serde_json::json!(format!("{}:{id}", std::process::id()));
}

#[cfg(not(feature = "tauri-host"))]
#[derive(Default)]
pub(crate) struct DetectionEngine {
    native: HashMap<&'static str, DetectionEpisode>,
    browsers: HashMap<BrowserProcessKey, BrowserEpisode>,
}

#[cfg(all(not(feature = "tauri-host"), test))]
#[test]
fn zoom_entry_requires_call_evidence_when_the_window_is_readable() {
    assert_eq!(native_entry_evidence(Some(true), true, Some(false)), (Some(false), false));
    assert_eq!(native_entry_evidence(Some(true), true, Some(true)), (Some(true), true));
    assert_eq!(native_entry_evidence(Some(true), false, None), (Some(true), false));
}

#[cfg(not(feature = "tauri-host"))]
fn native_entry_evidence(
    mic: Option<bool>,
    frontmost: bool,
    meeting_window: Option<bool>,
) -> (Option<bool>, bool) {
    match meeting_window {
        Some(false) => (Some(false), false),
        Some(true) | None => (mic, frontmost),
    }
}

#[cfg(all(target_os = "macos", not(feature = "tauri-host")))]
fn zoom_capture_host() -> Result<Option<u32>, ()> {
    let output = std::process::Command::new("/usr/bin/pgrep")
        .args(["-x", "CptHost"])
        .output()
        .map_err(|_| ())?;
    match output.status.code() {
        Some(0) => std::str::from_utf8(&output.stdout)
            .map_err(|_| ())?
            .trim()
            .parse()
            .map(Some)
            .map_err(|_| ()),
        Some(1) => Ok(None),
        _ => Err(()),
    }
}

#[cfg(not(feature = "tauri-host"))]
impl DetectionEngine {
    #[cfg(test)]
    pub(crate) fn observe_native(
        &mut self,
        now: Instant,
        platform: &'static str,
        mic: Option<bool>,
        frontmost: bool,
    ) -> Option<serde_json::Value> {
        self.observe_native_with_zoom_host(now, platform, mic, frontmost, Err(()))
    }

    fn observe_native_with_zoom_host(
        &mut self,
        now: Instant,
        platform: &'static str,
        mic: Option<bool>,
        frontmost: bool,
        zoom_host: Result<Option<u32>, ()>,
    ) -> Option<serde_json::Value> {
        let episode = self.native.entry(platform).or_default();
        let (kind, id) = match (episode.zoom_call_host, zoom_host) {
            (Some(expected), Ok(Some(pid))) if expected == pid => return None,
            (Some(_), Ok(_)) => {
                let id = episode.id?;
                *episode = DetectionEpisode::default();
                ("ended", id)
            }
            _ => {
                let event = episode.observe(now, mic, frontmost);
                if episode.id.is_some() && episode.ended_at.is_none() && !episode.abstained {
                    episode.zoom_call_host = zoom_host.ok().flatten().or(episode.zoom_call_host);
                } else {
                    episode.zoom_call_host = None;
                }
                event?
            }
        };
        let mut event = detection_event(platform, DetectionEvidence::Strong, None);
        set_episode(&mut event, kind, id);
        Some(event)
    }

    fn observe_browsers(
        &mut self,
        now: Instant,
        microphones: &HashMap<BrowserProcessKey, Option<bool>>,
        mut read_meeting: impl FnMut(BrowserProcessKey) -> Option<BrowserMeeting>,
    ) -> Vec<serde_json::Value> {
        for (&process, &mic) in microphones {
            if mic == Some(true) {
                self.browsers.entry(process).or_default();
            }
        }
        let mut events = Vec::new();
        self.browsers.retain(|&process, episode| {
            let mic = microphones.get(&process).copied().flatten();
            episode.observe(now, mic, || read_meeting(process), process, &mut events);
            episode.call.id.is_some() || episode.call.evidence.mic_is_authoritative(now)
        });
        events
    }

    pub(crate) fn sample_interval(&self, now: Instant) -> Duration {
        if self.native.values().any(|call| call.awaiting_return(now))
            || self
                .browsers
                .values()
                .any(|browser| browser.call.awaiting_return(now))
        {
            Duration::from_millis(200)
        } else {
            Duration::from_secs(POLL_SECS)
        }
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn sample(&mut self, now: Instant) -> Vec<serde_json::Value> {
        use crate::accessibility::macos::{
            active_window_context_with_pid_impl, bundle_id_for_pid, focused_document_for_pid,
            focused_speaker_window, zoom_in_meeting,
        };
        use crate::call_activity::{is_meet_pwa, MicrophoneSnapshot};

        let (context, pid) = active_window_context_with_pid_impl();
        let front = context.bundle_id.as_deref();
        let front_platform = front
            .and_then(match_vc_bundle)
            .map(|(platform, _)| platform);
        let snapshot = MicrophoneSnapshot::read();
        let mut events = Vec::new();
        for &(platform, _, bundles) in NATIVE_CALL_APPS {
            let mic = snapshot.microphone_for(bundles);
            let frontmost = front_platform == Some(platform);
            let needs_entry_evidence = self.native.get(platform).is_none_or(|episode| {
                episode.id.is_none() || episode.ended_at.is_some() || episode.abstained
            });
            let zoom_state = if platform == "zoom" && frontmost && needs_entry_evidence && mic != Some(false) {
                pid.and_then(zoom_in_meeting)
            } else {
                None
            };
            let (mic, frontmost) = native_entry_evidence(mic, frontmost, zoom_state);
            let zoom_host = if platform == "zoom"
                && (mic == Some(true)
                    || frontmost
                    || self
                        .native
                        .get(platform)
                        .is_some_and(|episode| episode.zoom_call_host.is_some()))
            {
                zoom_capture_host()
            } else {
                Err(())
            };
            if let Some(mut event) =
                self.observe_native_with_zoom_host(now, platform, mic, frontmost, zoom_host)
            {
                event["bundleId"] = serde_json::json!(bundles[0]);
                if let Some((pid, window)) = pid
                    .zip(front)
                    .filter(|&(pid, bundle)| {
                        matches!(
                            (platform, bundle.to_ascii_lowercase().as_str()),
                            ("zoom", "us.zoom.xos") | ("teams", "com.microsoft.teams2")
                        ) && event["type"] == "detected"
                            && snapshot.microphone_for_process(pid, bundle) == Some(true)
                    })
                    .and_then(|(pid, _)| Some((pid, focused_speaker_window(pid)?)))
                {
                    set_speaker_window(&mut event, pid, window);
                }
                events.push(event);
            }
        }

        let mut microphones: HashMap<_, _> = snapshot
            .browser_mic_owners(bundle_id_for_pid)
            .map(|owner| (owner, Some(true)))
            .collect();
        for &(pid, bundle) in self.browsers.keys() {
            microphones
                .entry((pid, bundle))
                .or_insert_with(|| snapshot.microphone_for_process(pid, bundle));
        }
        events.extend(
            self.observe_browsers(now, &microphones, |(browser_pid, bundle)| {
                if pid == Some(browser_pid)
                    && front.is_some_and(|owner| bundle.eq_ignore_ascii_case(owner))
                {
                    let (url, speaker_window) = focused_document_for_pid(browser_pid, bundle)?;
                    let mut meeting = BrowserMeeting::from_url(&url)?;
                    meeting.speaker_window = speaker_window;
                    if !is_meet_pwa(bundle) || meeting.platform == "meet" {
                        return Some(meeting);
                    }
                }
                None
            }),
        );
        events
    }
}

#[cfg(feature = "tauri-host")]
pub fn refresh_dismissal_suppression(app: &AppHandle, platform: &str) -> Result<(), String> {
    let platform = platform.trim().to_lowercase();
    if platform.is_empty() {
        return Ok(());
    }
    let state = app
        .try_state::<AdhocMeetingsWatcherState>()
        .ok_or_else(|| "no AdhocMeetingsWatcherState".to_string())?;
    let mut g = state.inner.lock().map_err(|e| e.to_string())?;
    g.note_dismissed(&platform, chrono::Utc::now().timestamp());
    Ok(())
}

#[cfg(feature = "tauri-host")]
pub fn spawn_watcher(app: AppHandle) {
    use std::sync::OnceLock;
    static STARTED: OnceLock<()> = OnceLock::new();
    if STARTED.set(()).is_err() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        run_watcher(app).await;
    });
}

#[cfg(feature = "tauri-host")]
async fn run_watcher(app: AppHandle) {
    let mut interval = tokio::time::interval(Duration::from_secs(POLL_SECS));
    interval.tick().await;
    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
    {
        Ok(c) => c,
        Err(err) => {
            eprintln!("[clips-tray] adhoc_meetings_watcher: reqwest build failed: {err}");
            return;
        }
    };
    loop {
        interval.tick().await;
        if let Err(err) = tick_once(&app, &client).await {
            eprintln!("[clips-tray] adhoc_meetings_watcher tick failed: {err}");
        }
    }
}

fn match_vc_bundle(bundle: &str) -> Option<(&'static str, &'static str)> {
    NATIVE_CALL_APPS
        .iter()
        .find(|(_, _, bundles)| bundles.iter().any(|id| id.eq_ignore_ascii_case(bundle)))
        .map(|(platform, name, _)| (*platform, *name))
}

#[cfg(test)]
fn bundles_for_platform(platform: &str) -> Vec<String> {
    NATIVE_CALL_APPS
        .iter()
        .find(|(candidate, _, _)| *candidate == platform)
        .into_iter()
        .flat_map(|(_, _, bundles)| bundles.iter().map(|id| id.to_ascii_lowercase()))
        .collect()
}

fn platform_for_browser_host(host: &str) -> Option<&'static str> {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    match host.as_str() {
        "meet.google.com" => Some("meet"),
        "teams.microsoft.com" | "teams.live.com" => Some("teams"),
        _ if is_provider_host(&host, "zoom.us")
            || is_provider_host(&host, "zoom.com")
            || is_provider_host(&host, "zoomgov.com") =>
        {
            Some("zoom")
        }
        _ if is_provider_host(&host, "webex.com") || is_provider_host(&host, "webex.us") => {
            Some("webex")
        }
        _ => None,
    }
}

fn is_provider_host(host: &str, domain: &str) -> bool {
    host == domain || host.ends_with(&format!(".{domain}"))
}

fn platform_for_browser_url(url: &str) -> Option<&'static str> {
    let url = url::Url::parse(url).ok()?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
    {
        return None;
    }
    platform_for_browser_host(url.host_str()?)
}

#[cfg(all(target_os = "macos", feature = "tauri-host"))]
fn active_browser_candidate(frontmost_bundle_id: Option<&str>) -> Option<BrowserCallCandidate> {
    let bundle_id = crate::call_activity::supported_browser_bundle_id(frontmost_bundle_id?)?;
    let (context, pid) = crate::accessibility::macos::active_window_context_with_pid_impl();
    let pid = pid?;
    if !context
        .bundle_id
        .as_deref()
        .is_some_and(|owner| owner.eq_ignore_ascii_case(bundle_id))
    {
        return None;
    }
    let fingerprint = crate::accessibility::macos::semantic_fingerprint_for_pid_impl(pid)?;
    let url = fingerprint.document?.url?;
    Some(BrowserCallCandidate {
        pid,
        bundle_id,
        platform: platform_for_browser_url(&url)?,
    })
}

#[cfg(feature = "tauri-host")]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct AdhocNotificationPlan {
    show_widget: bool,
    auto_start: bool,
}

#[cfg(feature = "tauri-host")]
fn adhoc_notification_plan(config: &crate::config::FeatureConfig) -> AdhocNotificationPlan {
    let auto_start = config.meeting_transcription_mode == MeetingTranscriptionMode::Auto;
    AdhocNotificationPlan {
        show_widget: config.show_meeting_widget_enabled
            || config.meeting_transcription_mode == MeetingTranscriptionMode::Ask
            || auto_start,
        auto_start,
    }
}

#[cfg(feature = "tauri-host")]
fn adhoc_notification_plan_for_evidence(
    config: &crate::config::FeatureConfig,
    browser_process_mic_only: bool,
) -> AdhocNotificationPlan {
    let plan = adhoc_notification_plan(config);
    // Auto mode must ask before recording a candidate identified only by the
    // focused URL.
    if !DetectionEvidence::for_browser_candidate(browser_process_mic_only).allows_auto_start()
        && plan.auto_start
    {
        AdhocNotificationPlan {
            show_widget: true,
            auto_start: false,
        }
    } else {
        plan
    }
}

#[cfg(feature = "tauri-host")]
async fn tick_once(app: &AppHandle, client: &reqwest::Client) -> Result<(), String> {
    let config = feature_config(app);
    if !config.meetings_enabled {
        reset_evidence(app);
        return Ok(());
    }

    let meetings_state = app
        .try_state::<MeetingsWatcherState>()
        .ok_or_else(|| "no MeetingsWatcherState".to_string())?;
    if !meetings_state.lab_enabled()? {
        reset_evidence(app);
        return Ok(());
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, client);
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        tick_macos(app, client, &config).await
    }
}

#[cfg(all(feature = "tauri-host", target_os = "macos"))]
async fn tick_macos(
    app: &AppHandle,
    client: &reqwest::Client,
    config: &crate::config::FeatureConfig,
) -> Result<(), String> {
    if crate::util::is_meeting_active(app) {
        reset_evidence(app);
        return Ok(());
    }

    if config.meeting_transcription_mode == MeetingTranscriptionMode::Manual
        && !config.show_meeting_widget_enabled
    {
        reset_evidence(app);
        return Ok(());
    }

    let front = crate::util::frontmost_bundle_id();
    let front_platform = front.as_deref().and_then(match_vc_bundle).map(|(p, _)| p);
    let browser_candidate = active_browser_candidate(front.as_deref());
    let now = Instant::now();
    let now_ts = chrono::Utc::now().timestamp();

    let snapshot = crate::call_activity::MicrophoneSnapshot::read();
    let mut browser_processes = {
        let state = app
            .try_state::<AdhocMeetingsWatcherState>()
            .ok_or_else(|| "no AdhocMeetingsWatcherState".to_string())?;
        let g = state.inner.lock().map_err(|e| e.to_string())?;
        g.browser_processes()
    };
    if let Some(candidate) = browser_candidate {
        browser_processes.push((candidate.pid, candidate.bundle_id));
    }
    browser_processes.sort_unstable();
    browser_processes.dedup();
    let browser_mic_by_process: HashMap<BrowserProcessKey, Option<bool>> = browser_processes
        .into_iter()
        .map(|(pid, bundle_id)| {
            let mic = snapshot.microphone_for_process(pid, bundle_id);
            ((pid, bundle_id), mic)
        })
        .collect();

    let mut confirmed = None;
    let mut deferred: Vec<&'static str> = Vec::new();
    for &(platform, app_name, bundles) in NATIVE_CALL_APPS {
        let mic = snapshot.microphone_for(bundles);
        let frontmost = front_platform == Some(platform);

        let state = app
            .try_state::<AdhocMeetingsWatcherState>()
            .ok_or_else(|| "no AdhocMeetingsWatcherState".to_string())?;
        let mut g = state.inner.lock().map_err(|e| e.to_string())?;
        g.retain_live_cooldowns(now_ts);

        let (call_state, call_ended, mic_abstained, mic_live, mic_authoritative) = {
            let evidence = g.evidence.entry(platform.to_string()).or_default();
            evidence.observe(now, mic, frontmost);
            (
                evidence.classify(now, mic, frontmost),
                evidence.take_call_ended(),
                evidence.take_mic_abstained(),
                evidence.mic_live(now, mic),
                evidence.mic_is_authoritative(now),
            )
        };

        if call_ended {
            g.end_call_session(platform);
        }
        if !mic_live && !frontmost && !mic_authoritative {
            g.session_notified.remove(platform);
        }
        if mic_abstained {
            g.session_notified.remove(platform);
        }

        if call_state == CallState::Live && !g.is_suppressed(platform, now_ts) {
            if confirmed.is_none() {
                confirmed = Some((platform, format!("{app_name} meeting detected"), None));
            } else {
                deferred.push(platform);
            }
        }
    }

    let browser_confirmed = {
        let state = app
            .try_state::<AdhocMeetingsWatcherState>()
            .ok_or_else(|| "no AdhocMeetingsWatcherState".to_string())?;
        let mut g = state.inner.lock().map_err(|e| e.to_string())?;
        g.retain_live_cooldowns(now_ts);
        let updates = g.observe_browser_calls(now, browser_candidate, &browser_mic_by_process);
        for platform in &updates.ended_platforms {
            g.end_call_session(platform);
        }
        for platform in &updates.abstained_platforms {
            g.session_notified.remove(*platform);
        }
        updates
            .live_platforms
            .into_iter()
            .filter(|platform| !g.is_suppressed(platform, now_ts))
            .filter_map(|platform| {
                BROWSER_PLATFORM_TITLES
                    .iter()
                    .find(|(known, _)| *known == platform)
                    .map(|(_, title)| {
                        (
                            platform,
                            *title,
                            updates.live_browser_bundle_ids.get(platform).copied(),
                        )
                    })
            })
            .collect::<Vec<_>>()
    };
    for (platform, title, browser_bundle_id) in browser_confirmed {
        if confirmed.is_none() {
            confirmed = Some((platform, title.to_string(), browser_bundle_id));
        } else {
            deferred.push(platform);
        }
    }

    let Some((platform, fallback_title, browser_bundle_id)) = confirmed else {
        return Ok(());
    };

    if let Some(state) = app.try_state::<MeetingsWatcherState>() {
        if state.recent_calendar_notify(platform, CALENDAR_SOFT_GUARD_SECS) {
            dlog!(
                "[clips-tray] adhoc skip: recent calendar notify for {}",
                platform
            );
            if let Some(adhoc) = app.try_state::<AdhocMeetingsWatcherState>() {
                if let Ok(mut g) = adhoc.inner.lock() {
                    g.note_prompted(platform, now_ts);
                }
            }
            return Ok(());
        }
    }

    let meetings_state = app
        .try_state::<MeetingsWatcherState>()
        .ok_or_else(|| "no MeetingsWatcherState".to_string())?;
    let session = meetings_state.session_snapshot();
    let credentials: SessionCredentials =
        (session.session_cookie.clone(), session.auth_token.clone());
    if !meetings_state.should_poll(Poller::AdhocMeetings, &credentials, now) {
        return Ok(());
    }

    let reconcile_since = {
        let state = app
            .try_state::<AdhocMeetingsWatcherState>()
            .ok_or_else(|| "no AdhocMeetingsWatcherState".to_string())?;
        let mut g = state.inner.lock().map_err(|e| e.to_string())?;
        g.note_prompted(platform, now_ts);
        g.create_doubt_since(platform)
    };

    dlog!(
        "[clips-tray] adhoc call confirmed for {} — creating meeting",
        platform
    );

    let meeting = match create_adhoc_meeting(app, client, &session, platform, reconcile_since).await
    {
        Ok(meeting) => {
            meetings_state.note_authorized(Poller::AdhocMeetings, &credentials);
            meeting
        }
        Err(failure) => {
            if matches!(failure, CreateFailure::Unauthorized(_)) {
                meetings_state.note_unauthorized(
                    Poller::AdhocMeetings,
                    credentials,
                    Duration::from_secs(CREATE_RETRY_BACKOFF_SECS as u64),
                    now,
                );
            }
            if let Some(state) = app.try_state::<AdhocMeetingsWatcherState>() {
                if let Ok(mut g) = state.inner.lock() {
                    g.note_create_failed(platform, now_ts, failure.is_ambiguous());
                }
            }
            return Err(failure.message().to_string());
        }
    };

    if !deferred.is_empty() {
        if let Some(state) = app.try_state::<AdhocMeetingsWatcherState>() {
            if let Ok(mut g) = state.inner.lock() {
                g.defer_secondary_candidates(&deferred);
            }
        }
    }

    {
        let state = app
            .try_state::<AdhocMeetingsWatcherState>()
            .ok_or_else(|| "no AdhocMeetingsWatcherState".to_string())?;
        let mut g = state.inner.lock().map_err(|e| e.to_string())?;
        g.note_create_resolved(platform);
    }

    let AdhocNotificationPlan {
        show_widget,
        auto_start,
    } = adhoc_notification_plan_for_evidence(config, browser_bundle_id.is_some());

    // Awaited, not spawned. `meetings:hide-notification` is dropped by the
    // overlay unless it already holds the matching payload, so auto-start
    // emitting first would race the card into existence *after* the only event
    // that clears it — leaving a "Take notes?" prompt stuck over a meeting that
    // is already recording. Installing the payload before startup is announced
    // makes that ordering impossible rather than unlikely.
    if show_widget {
        let title = meeting.title.clone().unwrap_or(fallback_title);
        let notify_platform = meeting
            .platform
            .clone()
            .unwrap_or_else(|| platform.to_string());
        let scheduled_start = meeting
            .scheduled_start
            .clone()
            .or_else(|| Some(chrono::Utc::now().to_rfc3339()));
        if let Err(err) = crate::notifications::notify_meeting_starting(
            app.clone(),
            meeting.id.clone(),
            title,
            0,
            meeting.join_url.clone(),
            scheduled_start,
            meeting.scheduled_end.clone(),
            Some(notify_platform),
            Some(auto_start),
            meeting.source.clone().or_else(|| Some("adhoc".to_string())),
            browser_bundle_id.map(str::to_string),
        )
        .await
        {
            dlog!(
                "[clips-tray] adhoc notification failed for {}: {}",
                meeting.id,
                err
            );
        }
    }

    if auto_start {
        let _ = app.emit(
            "meetings:start-transcription",
            serde_json::json!({
                "meetingId": meeting.id,
                "joinUrl": meeting.join_url,
                "platform": platform,
                "browserBundleId": browser_bundle_id,
                "reason": "adhoc-auto",
                "scheduledStart": meeting.scheduled_start,
            }),
        );
    }

    Ok(())
}

#[cfg(all(test, feature = "tauri-host"))]
mod tests {
    use super::*;

    #[test]
    fn forbidden_responses_are_auth_rejections() {
        assert!(is_auth_rejection(reqwest::StatusCode::UNAUTHORIZED));
        assert!(is_auth_rejection(reqwest::StatusCode::FORBIDDEN));
        assert!(!is_auth_rejection(reqwest::StatusCode::NOT_FOUND));
    }

    fn config_with(
        mode: MeetingTranscriptionMode,
        show_meeting_widget_enabled: bool,
    ) -> crate::config::FeatureConfig {
        crate::config::FeatureConfig {
            meeting_transcription_mode: mode,
            show_meeting_widget_enabled,
            ..Default::default()
        }
    }

    #[test]
    fn platform_bundles_do_not_vouch_for_each_other() {
        let zoom = bundles_for_platform("zoom");
        assert!(zoom.contains(&"us.zoom.xos".to_string()));
        assert!(zoom.contains(&"us.zoom.zoomclips".to_string()));
        assert!(!zoom.iter().any(|id| id.contains("teams")));

        let teams = bundles_for_platform("teams");
        assert!(teams.contains(&"com.microsoft.teams2".to_string()));
        assert!(!teams.iter().any(|id| id.contains("zoom")));

        assert!(bundles_for_platform("unknown").is_empty());
    }

    #[test]
    fn browser_meeting_hosts_require_an_exact_provider_domain() {
        for (url, platform) in [
            ("https://meet.google.com/abc-defg-hij", "meet"),
            ("https://teams.microsoft.com/v2/", "teams"),
            ("https://teams.live.com/meet/123", "teams"),
            ("https://zoom.us/wc/123/join", "zoom"),
            ("https://us02web.zoom.us/j/123", "zoom"),
            ("https://customer.webex.com/meet/alex", "webex"),
            ("https://webex.us/meet/alex", "webex"),
        ] {
            assert_eq!(platform_for_browser_url(url), Some(platform), "{url}");
        }

        for url in [
            "http://meet.google.com/abc-defg-hij",
            "https://meet.google.com.attacker.test/abc-defg-hij",
            "https://teams.microsoft.com.attacker.test/meet/123",
            "https://zoom.us.attacker.test/j/123",
            "https://notzoom.us/j/123",
            "https://webex.com.attacker.test/meet/alex",
            "https://webex.com:8443/meet/alex",
            "not a url",
        ] {
            assert_eq!(platform_for_browser_url(url), None, "{url}");
        }
    }

    fn browser_mic(pid: i32, state: Option<bool>) -> HashMap<BrowserProcessKey, Option<bool>> {
        HashMap::from([((pid, "com.google.chrome"), state)])
    }

    #[test]
    fn a_browser_microphone_without_a_matched_meeting_host_is_not_associated() {
        let now = Instant::now();
        let mut state = AdhocMeetingsWatcherInner::default();
        let mic = browser_mic(1234, Some(true));

        let updates = state.observe_browser_calls(now, None, &mic);

        assert!(state.browser_associations.is_empty());
        assert!(updates.live_platforms.is_empty());
    }

    #[test]
    fn a_different_browser_process_cannot_supply_candidate_microphone_evidence() {
        let now = Instant::now();
        let candidate = BrowserCallCandidate {
            pid: 1234,
            bundle_id: "com.google.chrome",
            platform: "meet",
        };
        let other_process_mic = browser_mic(5678, Some(true));
        let unknown_candidate_mic = browser_mic(candidate.pid, None);
        let mut state = AdhocMeetingsWatcherInner::default();

        state.observe_browser_calls(now, Some(candidate), &other_process_mic);
        state.observe_browser_calls(now, Some(candidate), &unknown_candidate_mic);

        assert!(state.browser_associations.is_empty());
    }

    #[test]
    fn a_different_browser_process_cannot_keep_an_association_alive() {
        let start = Instant::now();
        let candidate = BrowserCallCandidate {
            pid: 1234,
            bundle_id: "com.google.chrome",
            platform: "meet",
        };
        let own_mic = browser_mic(candidate.pid, Some(true));
        let mut state = AdhocMeetingsWatcherInner::default();

        state.observe_browser_calls(start, Some(candidate), &own_mic);
        state.observe_browser_calls(start + Duration::from_secs(2), None, &own_mic);
        state.observe_browser_calls(start + Duration::from_secs(4), None, &own_mic);

        let foreign_process_mic = HashMap::from([
            ((candidate.pid, candidate.bundle_id), Some(false)),
            ((5678, candidate.bundle_id), Some(true)),
        ]);
        state.observe_browser_calls(start + Duration::from_secs(5), None, &foreign_process_mic);
        let ended = state.observe_browser_calls(
            start + Duration::from_secs(5) + CALL_END,
            None,
            &foreign_process_mic,
        );

        assert_eq!(ended.ended_platforms, vec!["meet"]);
        assert!(state.browser_associations.is_empty());
    }

    #[test]
    fn browser_association_survives_app_switch_while_its_mic_is_active() {
        let start = Instant::now();
        let candidate = BrowserCallCandidate {
            pid: 1234,
            bundle_id: "com.google.chrome",
            platform: "meet",
        };
        let mic = browser_mic(candidate.pid, Some(true));
        let mut state = AdhocMeetingsWatcherInner::default();

        let first = state.observe_browser_calls(start, Some(candidate), &mic);
        assert!(first.live_platforms.is_empty());
        assert_eq!(state.browser_associations["meet"].pid, candidate.pid);

        let second = state.observe_browser_calls(start + Duration::from_secs(2), None, &mic);
        assert!(second.live_platforms.is_empty());
        assert!(state.browser_associations.contains_key("meet"));

        let third = state.observe_browser_calls(start + Duration::from_secs(4), None, &mic);
        assert_eq!(third.live_platforms, vec!["meet"]);
        assert_eq!(
            third.live_browser_bundle_ids.get("meet"),
            Some(&candidate.bundle_id)
        );
        assert_eq!(state.browser_associations["meet"].pid, candidate.pid);

        let mic_stopped = browser_mic(candidate.pid, Some(false));
        let still_active =
            state.observe_browser_calls(start + Duration::from_secs(5), None, &mic_stopped);
        assert!(still_active.ended_platforms.is_empty());
        assert!(state.browser_associations.contains_key("meet"));

        let ended = state.observe_browser_calls(
            start + Duration::from_secs(5) + CALL_END,
            None,
            &mic_stopped,
        );
        assert_eq!(ended.ended_platforms, vec!["meet"]);
        assert!(state.browser_associations.is_empty());
    }

    #[test]
    fn browser_provider_change_replaces_the_same_process_association() {
        let start = Instant::now();
        let meet = BrowserCallCandidate {
            pid: 1234,
            bundle_id: "com.google.chrome",
            platform: "meet",
        };
        let zoom = BrowserCallCandidate {
            platform: "zoom",
            ..meet
        };
        let mic = browser_mic(meet.pid, Some(true));
        let mut state = AdhocMeetingsWatcherInner::default();

        state.observe_browser_calls(start, Some(meet), &mic);
        state.observe_browser_calls(start + Duration::from_secs(1), Some(zoom), &mic);

        assert!(!state.browser_associations.contains_key("meet"));
        assert!(state.browser_associations.contains_key("zoom"));

        let updates = state.observe_browser_calls(start + Duration::from_secs(5), None, &mic);
        assert_eq!(updates.live_platforms, vec!["zoom"]);
    }

    fn ago(now: Instant, secs: u64) -> Instant {
        now.checked_sub(Duration::from_secs(secs)).unwrap_or(now)
    }

    #[test]
    fn every_platform_is_sampled_once() {
        let platforms: std::collections::HashSet<_> = NATIVE_CALL_APPS
            .iter()
            .map(|(platform, _, _)| platform)
            .collect();
        assert_eq!(platforms.len(), NATIVE_CALL_APPS.len());
    }

    #[test]
    fn a_live_stream_confirms_a_call_from_the_background() {
        let now = Instant::now();
        let evidence = CallEvidence {
            front_since: None,
            mic_since: Some(ago(now, 6)),
            mic_last_true: Some(now),
            ..Default::default()
        };
        assert_eq!(evidence.classify(now, Some(true), false), CallState::Live);
    }

    #[test]
    fn a_live_stream_still_debounces() {
        let now = Instant::now();
        let evidence = CallEvidence {
            front_since: None,
            mic_since: Some(ago(now, 2)),
            mic_last_true: Some(now),
            ..Default::default()
        };
        assert_eq!(
            evidence.classify(now, Some(true), false),
            CallState::Pending
        );
    }

    #[test]
    fn mic_dwell_confirms_after_multiple_samples_and_three_seconds() {
        let start = Instant::now();
        let mut evidence = CallEvidence::default();
        evidence.observe(start, Some(true), false);
        evidence.observe(start + Duration::from_secs(2), Some(true), false);
        assert_eq!(
            evidence.classify(start + Duration::from_secs(2), Some(true), false),
            CallState::Pending
        );

        evidence.observe(start + Duration::from_secs(3), Some(true), false);
        assert_eq!(
            evidence.classify(start + Duration::from_secs(3), Some(true), false),
            CallState::Live
        );
        assert_eq!(MIC_DWELL, Duration::from_secs(3));
    }

    #[test]
    fn a_single_live_sample_is_not_a_call() {
        let now = Instant::now();
        let mut evidence = CallEvidence::default();
        evidence.observe(ago(now, 6), Some(true), false);
        evidence.observe(ago(now, 4), Some(false), false);
        evidence.observe(ago(now, 2), Some(false), false);
        evidence.observe(now, Some(false), false);

        assert!(!evidence.mic_live(now, Some(false)));
        assert_eq!(
            evidence.classify(now, Some(false), false),
            CallState::Idle,
            "one live sample never becomes a confirmed call"
        );
    }

    #[test]
    fn an_established_stream_still_gets_its_drop_grace() {
        let now = Instant::now();
        let mut evidence = CallEvidence::default();
        evidence.observe(ago(now, 20), Some(true), false);
        evidence.observe(ago(now, 14), Some(true), false);
        evidence.observe(now, Some(false), false);

        assert!(evidence.mic_live(now, Some(false)));
        assert_eq!(evidence.classify(now, Some(false), false), CallState::Live);
    }

    #[test]
    fn a_stream_that_blips_out_does_not_restart_the_dwell() {
        let now = Instant::now();
        let mut evidence = CallEvidence::default();
        evidence.observe(ago(now, 20), Some(true), false);
        evidence.observe(ago(now, 4), Some(true), false);
        evidence.observe(now, Some(false), false);
        assert_eq!(
            evidence.classify(now, Some(false), false),
            CallState::Live,
            "one silent read inside the drop grace is still the same call"
        );
    }

    #[test]
    fn a_freshly_opened_window_waits_out_the_join_grace() {
        let now = Instant::now();
        let joining = CallEvidence {
            front_since: Some(ago(now, 4)),
            ..Default::default()
        };
        assert_eq!(joining.classify(now, Some(false), true), CallState::Pending);

        let parked = CallEvidence {
            front_since: Some(ago(now, 60)),
            ..Default::default()
        };
        assert_eq!(
            parked.classify(now, Some(false), true),
            CallState::Idle,
            "past the grace window a silent window is Zoom parked open"
        );
    }

    #[test]
    fn an_unreadable_input_state_falls_back_to_foreground_dwell() {
        let now = Instant::now();
        let dwelled = CallEvidence {
            front_since: Some(ago(now, 10)),
            ..Default::default()
        };
        assert_eq!(dwelled.classify(now, None, true), CallState::Live);

        let fresh = CallEvidence {
            front_since: Some(ago(now, 3)),
            ..Default::default()
        };
        assert_eq!(fresh.classify(now, None, true), CallState::Pending);
        assert_eq!(dwelled.classify(now, None, false), CallState::Idle);
    }

    #[test]
    fn a_finished_call_releases_the_suppression_for_the_next_one() {
        let now = Instant::now();
        let mut evidence = CallEvidence::default();
        evidence.observe(ago(now, 90), Some(true), true);
        evidence.observe(ago(now, 60), Some(false), true);
        evidence.observe(now, Some(false), true);

        assert!(
            evidence.take_call_ended(),
            "a released stream ends the call even with the window still front"
        );
        assert!(
            !evidence.take_call_ended(),
            "the end of a call fires once, not on every later tick"
        );

        let mut state = AdhocMeetingsWatcherInner::default();
        state.note_prompted("zoom", 1_000);
        assert!(state.is_suppressed("zoom", 1_001));
        state.end_call_session("zoom");
        assert!(
            !state.is_suppressed("zoom", 1_001),
            "back-to-back calls each get their own prompt"
        );
    }

    #[test]
    fn an_unreadable_read_does_not_end_a_live_call() {
        let now = Instant::now();
        let mut evidence = CallEvidence::default();
        evidence.observe(ago(now, 60), Some(true), false);
        for secs in (1..=50).rev() {
            evidence.observe(ago(now, secs), None, false);
            assert!(
                !evidence.take_call_ended(),
                "an unreadable read must never end a call"
            );
        }
        evidence.observe(now, Some(true), false);

        assert!(
            !evidence.take_call_ended(),
            "a stream that was never confirmed gone is still the same call"
        );
        assert_eq!(
            evidence.mic_since,
            Some(ago(now, 60)),
            "the original dwell survives the unreadable stretch"
        );
        assert_eq!(evidence.classify(now, Some(true), false), CallState::Live);
    }

    #[test]
    fn an_unreadable_stretch_hands_back_to_the_foreground_fallback() {
        let now = Instant::now();
        let mut evidence = CallEvidence::default();
        evidence.observe(ago(now, 300), Some(true), true);
        evidence.observe(ago(now, 200), None, true);
        evidence.observe(now, None, true);

        assert!(!evidence.mic_live(now, None));
        assert!(
            !evidence.take_call_ended(),
            "a state we could not read is not a confirmed call end"
        );
        assert_eq!(
            evidence.classify(now, None, true),
            CallState::Live,
            "foreground dwell is the only evidence left"
        );
        assert_eq!(evidence.classify(now, None, false), CallState::Idle);
    }

    #[test]
    fn a_stream_returning_inside_the_end_threshold_is_the_same_call() {
        let now = Instant::now();
        let mut evidence = CallEvidence::default();
        evidence.observe(ago(now, 40), Some(true), false);
        evidence.observe(ago(now, 11), Some(false), false);
        evidence.observe(ago(now, 10), Some(true), false);

        assert!(
            !evidence.take_call_ended(),
            "a gap shorter than the end threshold is a blip, not the end of the call"
        );
        assert!(
            evidence.mic_is_authoritative(now),
            "a readable stream still decides when this call ends"
        );
    }

    #[test]
    fn a_backgrounded_call_keeps_its_suppression_until_the_confirmed_end() {
        let now = Instant::now();
        let mut evidence = CallEvidence::default();
        evidence.observe(ago(now, 60), Some(true), false);
        evidence.observe(ago(now, 12), Some(false), false);

        assert!(!evidence.mic_live(now, Some(false)));
        assert!(
            evidence.mic_is_authoritative(now),
            "a readable silence run is the stream's business, not the window's"
        );
        assert!(!evidence.take_call_ended());
    }

    #[test]
    fn an_unreadable_background_call_gives_up_only_the_clockless_suppression() {
        let now = Instant::now();
        let mut evidence = CallEvidence::default();
        evidence.observe(ago(now, 300), Some(true), false);
        evidence.observe(ago(now, 200), None, false);
        evidence.observe(now, None, false);

        assert!(evidence.mic_ever_spoke());
        assert!(
            !evidence.mic_is_authoritative(now),
            "an unreadable run past its grace is no longer an authority"
        );
        assert!(!evidence.take_call_ended());

        let mut state = AdhocMeetingsWatcherInner::default();
        state.note_prompted("zoom", 1_000);
        state.session_notified.remove("zoom");
        assert!(
            state.is_suppressed("zoom", 1_000 + COOLDOWN_SECS - 1),
            "the cooldown still guards against a duplicate prompt"
        );
        assert!(
            !state.is_suppressed("zoom", 1_000 + COOLDOWN_SECS),
            "and it expires, so the platform is never stranded"
        );
    }

    #[test]
    fn a_platform_with_no_stream_evidence_is_the_only_one_the_window_ends() {
        let now = Instant::now();
        let mut fallback = CallEvidence::default();
        fallback.observe(ago(now, 30), None, true);
        fallback.observe(now, None, true);
        assert!(
            !fallback.mic_ever_spoke(),
            "macOS 13 never records a stream, so the window is all there is"
        );
        assert!(!fallback.mic_is_authoritative(now));
    }

    #[test]
    fn a_second_muted_call_in_the_same_window_gets_a_fresh_join_grace() {
        let now = Instant::now();
        let mut evidence = CallEvidence::default();
        evidence.observe(ago(now, 600), Some(true), true);
        evidence.observe(ago(now, 100), Some(false), true);
        evidence.observe(ago(now, 10), Some(false), true);
        assert!(evidence.take_call_ended());

        assert_eq!(
            evidence.classify(now, Some(false), true),
            CallState::Pending,
            "joining the next call muted still gets its join grace"
        );
    }

    #[test]
    fn losing_the_window_never_releases_the_prompt_cooldown() {
        let now_ts = 1_000;
        let mut state = AdhocMeetingsWatcherInner::default();
        state.note_prompted("zoom", now_ts);

        state.session_notified.remove("zoom");
        assert!(
            state.is_suppressed("zoom", now_ts + 1),
            "the same call must not prompt again on returning to the window"
        );
        assert!(
            !state.is_suppressed("zoom", now_ts + COOLDOWN_SECS),
            "and the cooldown still expires, so the platform is never stranded"
        );

        state.end_call_session("zoom");
        assert!(
            !state.is_suppressed("zoom", now_ts + 1),
            "a confirmed call end is what frees the next call"
        );
    }

    #[test]
    fn abandoning_evidence_converts_suppression_into_a_bounded_one() {
        let now_ts = 1_000;
        let mut state = AdhocMeetingsWatcherInner::default();
        state.note_prompted("zoom", now_ts);
        state.note_dismissed("teams", now_ts);
        state
            .evidence
            .insert("zoom".to_string(), CallEvidence::default());

        state.clear_tracking(now_ts + 30);

        assert!(state.evidence.is_empty());
        assert!(
            state.session_notified.is_empty(),
            "the clockless flag never survives the evidence that releases it"
        );
        assert!(
            state.is_suppressed("zoom", now_ts + 31),
            "a call that outlives transcription is not prompted for twice"
        );
        assert!(
            !state.is_suppressed("zoom", now_ts + 30 + COOLDOWN_SECS),
            "and the suppression is bounded, so it can never strand"
        );
        assert!(
            state.is_suppressed("teams", now_ts + 31),
            "a dismissal has its own clock and is not ours to discard"
        );
    }

    #[test]
    fn a_failed_create_backs_off_instead_of_retrying_every_tick() {
        let now_ts = 1_000;
        let mut state = AdhocMeetingsWatcherInner::default();
        state.note_prompted("zoom", now_ts);

        state.note_create_failed("zoom", now_ts, false);

        assert!(
            state.is_suppressed("zoom", now_ts + CREATE_RETRY_BACKOFF_SECS - 1),
            "the same call must not resubmit on the next tick"
        );
        assert!(
            !state.is_suppressed("zoom", now_ts + CREATE_RETRY_BACKOFF_SECS),
            "but the call is retried rather than abandoned"
        );
        assert!(
            CREATE_RETRY_BACKOFF_SECS < COOLDOWN_SECS,
            "a failed create retries sooner than a successful prompt repeats"
        );
    }

    #[test]
    fn a_create_that_could_not_have_committed_does_not_force_a_reconcile() {
        let now_ts = 1_000;
        let mut state = AdhocMeetingsWatcherInner::default();

        state.note_create_failed("zoom", now_ts, false);

        assert_eq!(
            state.create_doubt_since("zoom"),
            None,
            "a rejected request wrote nothing, so there is no row to look for"
        );
    }

    #[test]
    fn an_unreadable_create_outcome_makes_the_next_attempt_reconcile() {
        let now_ts = 1_000;
        let mut state = AdhocMeetingsWatcherInner::default();

        state.note_create_failed("zoom", now_ts, true);

        assert_eq!(
            state.create_doubt_since("zoom"),
            Some(now_ts),
            "the attempt may have committed, so the retry must look before inserting"
        );
        assert_eq!(
            state.create_doubt_since("teams"),
            None,
            "doubt is per platform"
        );
    }

    #[test]
    fn a_run_of_unreadable_attempts_reconciles_against_the_first_one() {
        let now_ts = 1_000;
        let mut state = AdhocMeetingsWatcherInner::default();

        state.note_create_failed("zoom", now_ts, true);
        state.note_create_failed("zoom", now_ts + CREATE_RETRY_BACKOFF_SECS, true);

        assert_eq!(state.create_doubt_since("zoom"), Some(now_ts));
    }

    #[test]
    fn a_resolved_create_stops_reconciling() {
        let now_ts = 1_000;
        let mut state = AdhocMeetingsWatcherInner::default();
        state.note_create_failed("zoom", now_ts, true);

        state.note_create_resolved("zoom");

        assert_eq!(state.create_doubt_since("zoom"), None);
    }

    #[test]
    fn a_finished_call_drops_the_doubt_from_the_call_that_ended() {
        let now_ts = 1_000;
        let mut state = AdhocMeetingsWatcherInner::default();
        state.note_create_failed("zoom", now_ts, true);

        state.end_call_session("zoom");

        assert_eq!(state.create_doubt_since("zoom"), None);
    }

    #[test]
    fn an_unresolved_create_doubt_expires_into_a_cooldown() {
        let now_ts = 1_000;
        let mut state = AdhocMeetingsWatcherInner::default();
        state.note_create_failed("zoom", now_ts, true);

        state.retain_live_cooldowns(now_ts + CREATE_DOUBT_TTL_SECS - 1);
        assert_eq!(state.create_doubt_since("zoom"), Some(now_ts));

        let expiry = now_ts + CREATE_DOUBT_TTL_SECS;
        state.retain_live_cooldowns(expiry);
        assert_eq!(state.create_doubt_since("zoom"), None);
        assert!(
            state.is_suppressed("zoom", expiry),
            "an unsettled write must not fall through to a fresh insert"
        );
        assert!(
            state.is_suppressed("zoom", expiry + COOLDOWN_SECS - 1),
            "the pause runs a full cooldown"
        );
        assert!(
            !state.is_suppressed("zoom", expiry + COOLDOWN_SECS),
            "and is bounded, so the platform is never suppressed forever"
        );
    }

    #[test]
    fn abandoning_tracking_drops_the_doubt_too() {
        let now_ts = 1_000;
        let mut state = AdhocMeetingsWatcherInner::default();
        state.note_create_failed("zoom", now_ts, true);

        state.clear_tracking(now_ts);

        assert_eq!(
            state.create_doubt_since("zoom"),
            None,
            "there is no tracked call left to tie a found row to"
        );
    }

    #[test]
    fn a_deferred_platform_is_suppressed_only_once_the_winner_has_a_row() {
        let now_ts = 1_000;
        let mut state = AdhocMeetingsWatcherInner::default();
        state.note_prompted("zoom", now_ts);

        assert!(
            !state.is_suppressed("teams", now_ts),
            "losing the tie-break is not grounds for suppression on its own"
        );

        state.defer_secondary_candidates(&["teams"]);

        assert!(
            state.is_suppressed("teams", now_ts),
            "once the winner has a row, one poll has prompted for one call"
        );
    }

    #[test]
    fn a_deferred_platform_survives_the_winners_failure() {
        let now_ts = 1_000;
        let mut state = AdhocMeetingsWatcherInner::default();
        state.note_prompted("zoom", now_ts);

        state.note_create_failed("zoom", now_ts, true);

        assert!(
            !state.is_suppressed("teams", now_ts),
            "the other live call must still be promptable on the next tick"
        );
    }

    #[test]
    fn a_calendar_guarded_platform_yields_the_next_poll_to_the_other_call() {
        let now_ts = 1_000;
        let mut state = AdhocMeetingsWatcherInner::default();

        state.note_prompted("zoom", now_ts);

        let next_tick = now_ts + POLL_SECS as i64;
        assert!(
            state.is_suppressed("zoom", next_tick),
            "the guarded platform is no longer eligible to be picked first"
        );
        assert!(
            !state.is_suppressed("teams", next_tick),
            "so the other live call becomes this poll's candidate"
        );
    }

    #[test]
    fn a_deferred_platform_is_released_by_its_own_call_end() {
        let now_ts = 1_000;
        let mut state = AdhocMeetingsWatcherInner::default();
        state.defer_secondary_candidates(&["teams"]);
        assert!(state.is_suppressed("teams", now_ts));

        state.end_call_session("teams");

        assert!(
            !state.is_suppressed("teams", now_ts),
            "a deferral carries no cooldown, so the next call prompts immediately"
        );
    }

    fn adhoc_row(id: &str, platform: &str, start: &str) -> serde_json::Value {
        serde_json::json!({
            "id": id,
            "platform": platform,
            "source": "adhoc",
            "scheduledStart": start,
        })
    }

    fn ts(rfc3339: &str) -> i64 {
        chrono::DateTime::parse_from_rfc3339(rfc3339)
            .unwrap()
            .timestamp()
    }

    const ATTEMPT: &str = "2026-08-19T10:00:00Z";
    const RETRY: &str = "2026-08-19T10:01:00Z";

    #[test]
    fn reconcile_adopts_the_row_a_lost_response_left_behind() {
        let meetings = parse_meetings(&serde_json::json!({
            "meetings": [adhoc_row("zoom-row", "zoom", "2026-08-19T10:00:05Z")],
        }));

        let found = pick_recent_adhoc_meeting(&meetings, "zoom", ts(ATTEMPT), ts(RETRY));

        assert_eq!(found.map(|m| m.id), Some("zoom-row".to_string()));
    }

    #[test]
    fn reconcile_ignores_a_previous_calls_row() {
        let meetings = parse_meetings(&serde_json::json!({
            "meetings": [adhoc_row("old-row", "zoom", "2026-08-19T09:30:00Z")],
        }));

        assert!(pick_recent_adhoc_meeting(&meetings, "zoom", ts(ATTEMPT), ts(RETRY)).is_none());
    }

    #[test]
    fn reconcile_ignores_a_scheduled_future_row() {
        let meetings = parse_meetings(&serde_json::json!({
            "meetings": [
                adhoc_row("this-call", "zoom", "2026-08-19T10:00:05Z"),
                adhoc_row("scheduled-later", "zoom", "2026-08-19T15:00:00Z"),
            ],
        }));

        assert_eq!(
            pick_recent_adhoc_meeting(&meetings, "zoom", ts(ATTEMPT), ts(RETRY)).map(|m| m.id),
            Some("this-call".to_string()),
            "a meeting that has not happened yet is not the row we just wrote"
        );
    }

    #[test]
    fn reconcile_stays_on_its_own_platform_and_source() {
        let meetings = parse_meetings(&serde_json::json!({
            "meetings": [
                adhoc_row("teams-row", "teams", "2026-08-19T10:00:05Z"),
                {
                    "id": "calendar-row",
                    "platform": "zoom",
                    "source": "calendar",
                    "scheduledStart": "2026-08-19T10:00:05Z",
                },
            ],
        }));

        assert!(
            pick_recent_adhoc_meeting(&meetings, "zoom", ts(ATTEMPT), ts(RETRY)).is_none(),
            "a Teams row and a calendar row are both the wrong meeting to adopt"
        );
    }

    #[test]
    fn reconcile_takes_the_newest_row_when_attempts_already_duplicated() {
        let meetings = parse_meetings(&serde_json::json!({
            "meetings": [
                adhoc_row("first", "zoom", "2026-08-19T10:00:05Z"),
                adhoc_row("second", "zoom", "2026-08-19T10:00:50Z"),
            ],
        }));

        assert_eq!(
            pick_recent_adhoc_meeting(&meetings, "zoom", ts(ATTEMPT), ts(RETRY)).map(|m| m.id),
            Some("second".to_string())
        );
    }

    #[test]
    fn reconcile_tolerates_clock_skew_on_both_window_edges() {
        let just_before = parse_meetings(&serde_json::json!({
            "meetings": [adhoc_row("zoom-row", "zoom", "2026-08-19T09:59:55Z")],
        }));
        assert_eq!(
            pick_recent_adhoc_meeting(&just_before, "zoom", ts(ATTEMPT), ts(RETRY)).map(|m| m.id),
            Some("zoom-row".to_string()),
            "a few seconds of skew must not hide the row we just created"
        );

        let just_after = parse_meetings(&serde_json::json!({
            "meetings": [adhoc_row("zoom-row", "zoom", "2026-08-19T10:01:05Z")],
        }));
        assert_eq!(
            pick_recent_adhoc_meeting(&just_after, "zoom", ts(ATTEMPT), ts(RETRY)).map(|m| m.id),
            Some("zoom-row".to_string()),
            "nor may it hide a row stamped a moment ahead of our clock"
        );

        assert!(
            RECONCILE_SKEW_SECS < CALL_END.as_secs() as i64,
            "the skew allowance must not reach into a previous call"
        );
    }

    #[test]
    fn an_unparseable_start_is_not_treated_as_a_match() {
        let meetings = parse_meetings(&serde_json::json!({
            "meetings": [
                { "id": "no-start", "platform": "zoom", "source": "adhoc" },
                adhoc_row("bad-start", "zoom", "not-a-timestamp"),
            ],
        }));

        assert!(
            pick_recent_adhoc_meeting(&meetings, "zoom", 0, ts(RETRY)).is_none(),
            "a row whose start cannot be read is not a row we can place in the window"
        );
    }

    #[test]
    fn a_body_that_is_not_a_meetings_list_is_unreadable_not_empty() {
        use crate::meetings_watcher::try_parse_meetings;

        assert!(
            try_parse_meetings(&serde_json::json!({ "error": "boom" })).is_none(),
            "an error payload says nothing about whether a row exists"
        );
        assert!(
            try_parse_meetings(&serde_json::json!({ "rows": [] })).is_none(),
            "a changed envelope is not an empty list"
        );
        assert_eq!(
            try_parse_meetings(&serde_json::json!({ "meetings": [] })).map(|rows| rows.len()),
            Some(0),
            "an actual empty list is the one answer that permits a create"
        );
        assert!(
            parse_meetings(&serde_json::json!({ "error": "boom" })).is_empty(),
            "read-only callers keep their lenient behavior"
        );
    }

    #[test]
    fn a_short_page_covers_the_reconcile_window() {
        let meetings = parse_meetings(&serde_json::json!({
            "meetings": [adhoc_row("only", "zoom", "2026-08-19T10:00:05Z")],
        }));

        assert!(
            reconcile_window_was_covered(&meetings, ts(RETRY)),
            "a page shorter than the limit is the whole result"
        );
    }

    #[test]
    fn a_full_page_ending_early_does_not_cover_the_window() {
        let rows: Vec<serde_json::Value> = (0..RECONCILE_PAGE_LIMIT)
            .map(|i| adhoc_row(&format!("row-{i}"), "teams", "2026-08-19T09:55:00Z"))
            .collect();
        let meetings = parse_meetings(&serde_json::json!({ "meetings": rows }));

        assert_eq!(meetings.len(), RECONCILE_PAGE_LIMIT);
        assert!(
            !reconcile_window_was_covered(&meetings, ts(RETRY)),
            "the row we want could sit past the cut"
        );
    }

    #[test]
    fn a_full_page_reaching_past_the_window_still_covers_it() {
        let mut rows: Vec<serde_json::Value> = (0..RECONCILE_PAGE_LIMIT - 1)
            .map(|i| adhoc_row(&format!("row-{i}"), "teams", "2026-08-19T09:55:00Z"))
            .collect();
        rows.push(adhoc_row("future", "teams", "2026-08-19T18:00:00Z"));
        let meetings = parse_meetings(&serde_json::json!({ "meetings": rows }));

        assert!(
            reconcile_window_was_covered(&meetings, ts(RETRY)),
            "the page ran past the window, so nothing inside it was cut off"
        );
    }

    #[test]
    fn an_unreadable_stream_hands_the_session_over_exactly_once() {
        let now = Instant::now();
        let mut evidence = CallEvidence::default();
        evidence.observe(ago(now, 300), Some(true), true);
        assert!(!evidence.take_mic_abstained());

        evidence.observe(ago(now, 200), None, true);
        assert!(
            !evidence.take_mic_abstained(),
            "inside the grace the stream still speaks for the call"
        );

        evidence.observe(now, None, true);
        assert!(
            evidence.take_mic_abstained(),
            "past the grace the session is handed to the fallback"
        );
        assert!(
            !evidence.take_mic_abstained(),
            "and handed over once, not on every later tick"
        );
    }

    #[test]
    fn a_confirmed_call_end_is_not_an_abstention() {
        let now = Instant::now();
        let mut evidence = CallEvidence::default();
        evidence.observe(ago(now, 90), Some(true), true);
        evidence.observe(ago(now, 60), Some(false), true);
        evidence.observe(now, Some(false), true);

        assert!(evidence.take_call_ended());
        assert!(
            !evidence.take_mic_abstained(),
            "the stream exercised its authority rather than losing it"
        );
    }

    #[test]
    fn unreadable_time_does_not_count_as_confirmed_silence() {
        let now = Instant::now();
        let mut evidence = CallEvidence::default();
        evidence.observe(ago(now, 120), Some(true), false);
        evidence.observe(ago(now, 118), Some(false), false);
        evidence.observe(ago(now, 100), None, false);
        evidence.observe(ago(now, 10), None, false);
        evidence.observe(now, Some(false), false);

        assert!(
            !evidence.take_call_ended(),
            "the silence clock restarts after time we could not read"
        );
    }

    #[test]
    fn ask_mode_prompts_without_auto_starting() {
        let plan = adhoc_notification_plan(&config_with(MeetingTranscriptionMode::Ask, false));
        assert!(plan.show_widget);
        assert!(!plan.auto_start);
    }

    #[test]
    fn auto_mode_asks_before_starting_a_browser_process_candidate() {
        let plan = adhoc_notification_plan_for_evidence(
            &config_with(MeetingTranscriptionMode::Auto, false),
            true,
        );

        assert!(plan.show_widget);
        assert!(!plan.auto_start);
    }

    #[test]
    fn auto_mode_still_starts_native_meeting_candidates() {
        let plan = adhoc_notification_plan_for_evidence(
            &config_with(MeetingTranscriptionMode::Auto, false),
            false,
        );

        assert!(plan.show_widget);
        assert!(plan.auto_start);
    }

    #[test]
    fn auto_mode_prompts_and_starts() {
        let plan = adhoc_notification_plan(&config_with(MeetingTranscriptionMode::Auto, false));
        assert!(plan.show_widget);
        assert!(plan.auto_start);
    }

    #[test]
    fn manual_mode_stays_silent_only_when_the_widget_is_disabled() {
        let hidden = adhoc_notification_plan(&config_with(MeetingTranscriptionMode::Manual, false));
        assert!(!hidden.show_widget);
        assert!(!hidden.auto_start);

        let shown = adhoc_notification_plan(&config_with(MeetingTranscriptionMode::Manual, true));
        assert!(shown.show_widget);
        assert!(!shown.auto_start);
    }

    #[test]
    fn dismissal_suppresses_the_rest_of_the_call() {
        let now_ts = 1_000;
        let mut state = AdhocMeetingsWatcherInner::default();

        state.note_dismissed("zoom", now_ts);
        state.session_notified.remove("zoom");

        assert!(state.is_suppressed("zoom", now_ts + COOLDOWN_SECS - 1));
        assert!(!state.is_suppressed("zoom", now_ts + COOLDOWN_SECS));
    }

    #[test]
    fn dismissal_suppression_remains_platform_scoped() {
        let now_ts = 1_000;
        let mut state = AdhocMeetingsWatcherInner::default();

        state.note_dismissed("zoom", now_ts);

        assert!(state.is_suppressed("zoom", now_ts));
        assert!(!state.is_suppressed("teams", now_ts));
    }
}

#[cfg(feature = "tauri-host")]
fn reset_evidence(app: &AppHandle) {
    if let Some(state) = app.try_state::<AdhocMeetingsWatcherState>() {
        if let Ok(mut g) = state.inner.lock() {
            g.clear_tracking(chrono::Utc::now().timestamp());
        }
    }
}

#[cfg(feature = "tauri-host")]
async fn create_adhoc_meeting(
    app: &AppHandle,
    client: &reqwest::Client,
    session: &MeetingsSessionSnapshot,
    platform: &str,
    reconcile_since: Option<i64>,
) -> Result<MeetingItem, CreateFailure> {
    let Some(server_url) = session.server_url.as_deref() else {
        return Err(CreateFailure::NotCommitted(
            "no server_url for create-meeting".to_string(),
        ));
    };

    if let Some(since) = reconcile_since {
        match find_recent_adhoc_meeting(app, client, server_url, session, platform, since).await {
            Ok(Some(existing)) => {
                dlog!(
                    "[clips-tray] adhoc reconciled to existing meeting {} for {}",
                    existing.id,
                    platform
                );
                return Ok(existing);
            }
            Ok(None) => {}
            Err(LookupError::Unauthorized) => {
                return Err(CreateFailure::Unauthorized(
                    LookupError::Unauthorized.to_string(),
                ));
            }
            Err(error) => {
                return Err(CreateFailure::Ambiguous(format!(
                    "adhoc reconcile unreadable for {platform}, not retrying create: {error}"
                )));
            }
        }
    }

    match find_calendar_meeting(app, client, server_url, session, platform).await {
        Ok(Some(meeting)) => {
            dlog!(
                "[clips-tray] adhoc matched calendar meeting {} for {}",
                meeting.id,
                platform
            );
            return Ok(meeting);
        }
        Ok(None) => {}
        Err(LookupError::Unauthorized) => {
            return Err(CreateFailure::Unauthorized(
                LookupError::Unauthorized.to_string(),
            ));
        }
        Err(error) => dlog!(
            "[clips-tray] adhoc calendar title lookup skipped for {}: {}",
            platform,
            error
        ),
    }

    let url = format!("{}/_agent-native/actions/create-meeting", server_url);
    let row_title = match platform {
        "zoom" => "Zoom meeting",
        "teams" => "Teams meeting",
        "meet" => "Google Meet meeting",
        "webex" => "Webex meeting",
        _ => "Meeting",
    };
    let scheduled_start = chrono::Utc::now().to_rfc3339();
    let body = serde_json::json!({
        "title": row_title,
        "platform": platform,
        "source": "adhoc",
        "scheduledStart": scheduled_start,
    });

    let mut req = client
        .post(&url)
        .header("Content-Type", "application/json")
        .header("X-Request-Source", "clips-desktop")
        .json(&body);
    if let Some(c) = session.session_cookie.as_deref() {
        req = req.header("Cookie", c);
    }
    if let Some(token) = session.auth_token.as_deref() {
        req = req.bearer_auth(token);
    }

    let resp = req.send().await.map_err(|e| {
        let message = format!("create-meeting fetch: {e}");
        if e.is_connect() || e.is_builder() {
            CreateFailure::NotCommitted(message)
        } else {
            CreateFailure::Ambiguous(message)
        }
    })?;
    let status = resp.status();
    if is_auth_rejection(status) {
        let _ = app.emit("meetings:auth-needed", serde_json::json!({}));
        return Err(CreateFailure::Unauthorized(format!(
            "create-meeting http {status}"
        )));
    }
    if !status.is_success() {
        let text = resp.text().await.unwrap_or_default();
        let message = format!(
            "create-meeting http {} — {}",
            status,
            text.chars().take(180).collect::<String>()
        );
        return Err(if status.is_client_error() {
            CreateFailure::NotCommitted(message)
        } else {
            CreateFailure::Ambiguous(message)
        });
    }
    let body: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| CreateFailure::Ambiguous(format!("create-meeting response: {e}")))?;
    let id = extract_meeting_id(&body).ok_or_else(|| {
        CreateFailure::Ambiguous(format!(
            "create-meeting response missing meeting id: {}",
            body.to_string().chars().take(200).collect::<String>()
        ))
    })?;
    Ok(MeetingItem {
        id,
        title: Some(row_title.to_string()),
        scheduled_start: Some(scheduled_start),
        scheduled_end: None,
        join_url: None,
        platform: Some(platform.to_string()),
        source: Some("adhoc".to_string()),
    })
}

#[cfg(feature = "tauri-host")]
async fn find_recent_adhoc_meeting(
    app: &AppHandle,
    client: &reqwest::Client,
    server_url: &str,
    session: &MeetingsSessionSnapshot,
    platform: &str,
    since_ts: i64,
) -> Result<Option<MeetingItem>, LookupError> {
    let now_ts = chrono::Utc::now().timestamp();
    let lookback_min = (((now_ts - since_ts).max(0) / 60) + 2).to_string();

    for page in 0..RECONCILE_MAX_PAGES {
        let offset = page * RECONCILE_PAGE_LIMIT;
        let rows = fetch_agenda_page(
            app,
            client,
            server_url,
            session,
            lookback_min.as_str(),
            offset,
        )
        .await?;

        if let Some(found) = pick_recent_adhoc_meeting(&rows, platform, since_ts, now_ts) {
            return Ok(Some(found));
        }
        if reconcile_window_was_covered(&rows, now_ts) {
            return Ok(None);
        }
    }

    Err(LookupError::Other(format!(
        "list-meetings did not reach the reconcile window within {RECONCILE_MAX_PAGES} pages"
    )))
}

#[cfg(feature = "tauri-host")]
async fn fetch_agenda_page(
    app: &AppHandle,
    client: &reqwest::Client,
    server_url: &str,
    session: &MeetingsSessionSnapshot,
    lookback_min: &str,
    offset: usize,
) -> Result<Vec<MeetingItem>, LookupError> {
    let page_limit = RECONCILE_PAGE_LIMIT.to_string();
    let offset = offset.to_string();
    let url = format!("{server_url}/_agent-native/actions/list-meetings");
    let mut req = client
        .get(url)
        .query(&[
            ("view", "agenda"),
            ("agendaLookbackMin", lookback_min),
            ("includeLiveCalendar", "false"),
            ("limit", page_limit.as_str()),
            ("offset", offset.as_str()),
        ])
        .header("X-Request-Source", "clips-desktop");
    if let Some(cookie) = session.session_cookie.as_deref() {
        req = req.header("Cookie", cookie);
    }
    if let Some(token) = session.auth_token.as_deref() {
        req = req.bearer_auth(token);
    }
    let response = req
        .send()
        .await
        .map_err(|error| LookupError::Other(format!("list-meetings fetch: {error}")))?;
    if is_auth_rejection(response.status()) {
        let _ = app.emit("meetings:auth-needed", serde_json::json!({}));
        return Err(LookupError::Unauthorized);
    }
    if !response.status().is_success() {
        return Err(LookupError::Other(format!(
            "list-meetings http {}",
            response.status()
        )));
    }
    let body: serde_json::Value = response
        .json()
        .await
        .map_err(|error| LookupError::Other(format!("list-meetings response: {error}")))?;
    crate::meetings_watcher::try_parse_meetings(&body).ok_or_else(|| {
        LookupError::Other(format!(
            "list-meetings response was not a meetings list: {}",
            body.to_string().chars().take(200).collect::<String>()
        ))
    })
}

#[cfg(feature = "tauri-host")]
fn reconcile_window_was_covered(meetings: &[MeetingItem], now_ts: i64) -> bool {
    if meetings.len() < RECONCILE_PAGE_LIMIT {
        return true;
    }
    let newest = meetings
        .iter()
        .filter_map(|m| m.scheduled_start.as_deref())
        .filter_map(|start| chrono::DateTime::parse_from_rfc3339(start).ok())
        .map(|start| start.timestamp())
        .max();
    newest.is_some_and(|newest| newest >= now_ts + RECONCILE_SKEW_SECS)
}

#[cfg(feature = "tauri-host")]
fn pick_recent_adhoc_meeting(
    meetings: &[MeetingItem],
    platform: &str,
    since_ts: i64,
    now_ts: i64,
) -> Option<MeetingItem> {
    let floor = since_ts - RECONCILE_SKEW_SECS;
    let ceiling = now_ts + RECONCILE_SKEW_SECS;
    meetings
        .iter()
        .filter(|m| m.source.as_deref() == Some("adhoc"))
        .filter(|m| {
            m.platform
                .as_deref()
                .is_some_and(|p| p.eq_ignore_ascii_case(platform))
        })
        .filter_map(|m| {
            let start = m.scheduled_start.as_deref()?;
            let ts = chrono::DateTime::parse_from_rfc3339(start)
                .ok()?
                .timestamp();
            (ts >= floor && ts <= ceiling).then_some((ts, m))
        })
        .max_by_key(|(ts, _)| *ts)
        .map(|(_, m)| m.clone())
}

#[cfg(feature = "tauri-host")]
async fn find_calendar_meeting(
    app: &AppHandle,
    client: &reqwest::Client,
    server_url: &str,
    session: &MeetingsSessionSnapshot,
    platform: &str,
) -> Result<Option<MeetingItem>, LookupError> {
    let url = format!("{server_url}/_agent-native/actions/list-meetings");
    let upcoming_within_min = CALENDAR_MATCH_WINDOW_MINUTES.to_string();
    let mut req = client.get(url).query(&[
        ("view", "upcoming"),
        ("limit", "20"),
        ("upcomingWithinMin", upcoming_within_min.as_str()),
        ("includeStartedWithinMin", "15"),
        ("excludePersonalSoloEvents", "true"),
        ("excludeDeclinedEvents", "true"),
    ]);
    req = req.header("X-Request-Source", "clips-desktop");
    if let Some(cookie) = session.session_cookie.as_deref() {
        req = req.header("Cookie", cookie);
    }
    if let Some(token) = session.auth_token.as_deref() {
        req = req.bearer_auth(token);
    }
    let response = req
        .send()
        .await
        .map_err(|error| LookupError::Other(format!("list-meetings fetch: {error}")))?;
    if is_auth_rejection(response.status()) {
        let _ = app.emit("meetings:auth-needed", serde_json::json!({}));
        return Err(LookupError::Unauthorized);
    }
    if !response.status().is_success() {
        return Err(LookupError::Other(format!(
            "list-meetings http {}",
            response.status()
        )));
    }
    let body: serde_json::Value = response
        .json()
        .await
        .map_err(|error| LookupError::Other(format!("list-meetings response: {error}")))?;
    Ok(find_matching_calendar_meeting(
        &parse_meetings(&body),
        platform,
        chrono::Utc::now(),
    ))
}

#[cfg(feature = "tauri-host")]
fn extract_meeting_id(body: &serde_json::Value) -> Option<String> {
    let meeting = body
        .get("result")
        .and_then(|r| r.get("meeting"))
        .or_else(|| body.get("meeting"))
        .or_else(|| body.get("result"));
    meeting
        .and_then(|m| m.get("id"))
        .and_then(|id| id.as_str())
        .map(|s| s.to_string())
}

#[cfg(test)]
mod evidence_tests {
    use super::*;

    #[test]
    fn native_bundle_lookup_and_microphone_candidates_cover_call_apps() {
        for (bundle, platform) in [
            ("com.tinyspeck.slackmacgap", "slack"),
            ("com.cisco.webexmeetingsapp", "webex"),
            ("com.microsoft.teams", "teams"),
            ("net.whatsapp.WhatsApp", "whatsapp"),
            ("com.apple.FaceTime", "facetime"),
            ("com.gather.GatherV2", "gather-v2"),
            ("ru.yandex.desktop.telemost", "telemost"),
        ] {
            assert_eq!(
                match_vc_bundle(bundle).map(|(key, _)| key),
                Some(platform),
                "{bundle}"
            );
            assert!(
                bundles_for_platform(platform).contains(&bundle.to_lowercase()),
                "{bundle}"
            );
        }
        assert!(bundles_for_platform("facetime").contains(&"com.apple.avconferenced".to_string()));
        assert_eq!(match_vc_bundle("com.microsoft.edgemac"), None);
        assert_eq!(match_vc_bundle("com.tinyspeck.slackmacgap.unrelated"), None);
    }

    #[test]
    fn recognizes_supported_browsers_and_provider_hosts() {
        for browser in [
            "com.google.chrome.beta",
            "company.thebrowser.dia",
            "com.microsoft.edgemac",
            "com.brave.browser",
            "net.imput.helium",
            "com.vivaldi.vivaldi",
            "app.zen-browser.zen",
            "com.operasoftware.opera",
            "ai.perplexity.comet",
            "com.openai.atlas",
        ] {
            assert_eq!(
                crate::call_activity::supported_browser_bundle_id(browser),
                Some(browser)
            );
            assert_eq!(
                crate::call_activity::supported_browser_bundle_id(&format!("{browser}.helper")),
                None
            );
        }
        assert_eq!(
            platform_for_browser_url("https://meet.google.com/abc-defg-hij"),
            Some("meet")
        );
        assert_eq!(
            platform_for_browser_url("https://meet.google.com.example.org/"),
            None
        );
    }

    #[test]
    fn only_strong_evidence_may_auto_start() {
        assert!(DetectionEvidence::Strong.allows_auto_start());
        assert!(!DetectionEvidence::BrowserProcessOnly.allows_auto_start());
        assert_eq!(
            DetectionEvidence::for_browser_candidate(true),
            DetectionEvidence::BrowserProcessOnly
        );
        assert_eq!(
            DetectionEvidence::for_browser_candidate(false),
            DetectionEvidence::Strong
        );
    }

    #[test]
    fn helper_events_carry_the_evidence_strength() {
        let native = detection_event("zoom", DetectionEvidence::Strong, None);
        assert_eq!(native["source"], "native");
        assert_eq!(native["evidence"], "strong");
        let browser = detection_event(
            "google_meet",
            DetectionEvidence::BrowserProcessOnly,
            Some("com.google.Chrome"),
        );
        assert_eq!(browser["source"], "browser");
        assert_eq!(browser["browserBundleId"], "com.google.Chrome");
        assert_eq!(browser["evidence"], "browserProcessOnly");
    }
}

#[cfg(all(test, not(feature = "tauri-host")))]
mod engine_end_tests {
    use super::*;

    #[test]
    fn native_end_requires_authoritative_silence_and_ignores_frontmost() {
        let mut engine = DetectionEngine::default();
        let now = Instant::now();
        engine.observe_native(now, "call", Some(true), true);
        let detected = engine
            .observe_native(now + Duration::from_secs(4), "call", Some(true), false)
            .unwrap();
        assert_eq!(detected["type"], "detected");
        engine.observe_native(now + Duration::from_secs(5), "call", Some(false), false);
        let ended = engine
            .observe_native(now + Duration::from_secs(36), "call", Some(false), false)
            .unwrap();
        assert_eq!(ended["type"], "ended");
        assert_eq!(ended["episodeId"], detected["episodeId"]);
        assert!(engine
            .observe_native(now + Duration::from_secs(80), "call", None, false)
            .is_none());
    }

    #[test]
    fn a_call_ends_two_seconds_after_the_app_releases_the_mic() {
        let mut engine = DetectionEngine::default();
        let now = Instant::now();
        engine.observe_native(now, "call", Some(true), true);
        engine.observe_native(now + Duration::from_secs(4), "call", Some(true), true);
        engine.observe_native(now + Duration::from_secs(5), "call", Some(false), true);
        assert!(engine
            .observe_native(now + Duration::from_secs(6), "call", Some(false), true)
            .is_none());
        let ended = engine
            .observe_native(now + Duration::from_secs(7), "call", Some(false), true)
            .unwrap();
        assert_eq!(ended["type"], "ended");
    }

    #[test]
    fn zoom_episode_survives_audio_disconnect_until_its_capture_host_exits() {
        let mut engine = DetectionEngine::default();
        let now = Instant::now();
        let mut observe = |seconds, mic, host| {
            engine.observe_native_with_zoom_host(
                now + Duration::from_secs(seconds),
                "zoom",
                mic,
                false,
                Ok(host),
            )
        };
        assert!(observe(0, Some(false), Some(42)).is_none());
        assert!(observe(1, Some(true), Some(42)).is_none());
        let detected = observe(4, Some(true), Some(42)).unwrap();
        assert!(observe(5, Some(false), Some(42)).is_none());
        assert!(observe(60, Some(false), Some(42)).is_none());
        assert!(observe(61, Some(true), Some(42)).is_none());
        let ended = observe(62, Some(false), None).unwrap();
        assert_eq!(ended["type"], "ended");
        assert_eq!(ended["episodeId"], detected["episodeId"]);
        assert!(observe(63, Some(true), Some(43)).is_none());
        let next = observe(66, Some(true), Some(43)).unwrap();
        assert_ne!(next["episodeId"], detected["episodeId"]);
    }

    #[test]
    fn a_native_mic_return_inside_grace_keeps_the_episode_without_new_dwell() {
        let mut engine = DetectionEngine::default();
        let now = Instant::now();
        let observe = |engine: &mut DetectionEngine, millis, mic| {
            engine.observe_native(now + Duration::from_millis(millis), "zoom", mic, false)
        };
        assert!(observe(&mut engine, 0, Some(true)).is_none());
        let detected = observe(&mut engine, 3_000, Some(true)).unwrap();
        observe(&mut engine, 4_000, Some(false));
        let ended = observe(&mut engine, 6_000, Some(false)).unwrap();
        assert_eq!(ended["episodeId"], detected["episodeId"]);
        assert!(engine.sample_interval(now + Duration::from_secs(6)) < REJOIN_GRACE);
        assert!(observe(&mut engine, 7_000, None).is_none());
        let returned = observe(&mut engine, 7_999, Some(true)).unwrap();
        assert_eq!(returned["type"], "rejoined");
        assert_eq!(returned["episodeId"], detected["episodeId"]);
        observe(&mut engine, 8_000, Some(false));
        assert_eq!(
            observe(&mut engine, 10_000, Some(false)).unwrap()["type"],
            "ended"
        );
        assert!(observe(&mut engine, 12_000, Some(true)).is_none());
        let fresh = observe(&mut engine, 15_000, Some(true)).unwrap();
        assert_eq!(fresh["type"], "detected");
        assert_ne!(fresh["episodeId"], detected["episodeId"]);
    }

    #[test]
    fn offers_once_for_a_known_browser_mic_without_ax_and_promotes_without_a_second_offer() {
        let mut engine = DetectionEngine::default();
        let now = Instant::now();
        let browser = (7, "com.google.chrome");
        let other = (8, "org.mozilla.firefox");
        let mut sample = |seconds, mic, focused, url| {
            engine.observe_browsers(
                now + Duration::from_secs(seconds),
                &HashMap::from([(browser, mic), (other, Some(false))]),
                |process| {
                    if process != focused {
                        return None;
                    }
                    let mut meeting = BrowserMeeting::from_url(url)?;
                    meeting.speaker_window = Some((123, 456));
                    Some(meeting)
                },
            )
        };
        let join_url = "https://meet.google.com/abc-defg-hij";
        assert!(sample(0, Some(true), browser, "").is_empty());
        let detected = sample(4, Some(true), other, join_url);
        assert_eq!(detected.len(), 1);
        assert_eq!(detected[0]["type"], "detected");
        assert_eq!(detected[0]["platform"], "unknown");
        assert_eq!(detected[0]["browserBundleId"], browser.1);
        assert!(detected[0].get("joinUrl").is_none());
        assert!(detected[0].get("speakerDocumentId").is_none());
        assert!(sample(6, Some(true), browser, "https://meet.google.com/landing").is_empty());
        let promoted = sample(8, Some(true), browser, join_url);
        assert_eq!(promoted.len(), 1);
        assert_eq!(promoted[0]["type"], "updated");
        assert_eq!(promoted[0]["episodeId"], detected[0]["episodeId"]);
        assert_eq!(promoted[0]["platform"], "meet");
        assert_eq!(promoted[0]["joinUrl"], join_url);
        assert_eq!(promoted[0]["speakerPid"], browser.0);
        assert_eq!(promoted[0]["speakerWindowId"], "123");
        assert_eq!(promoted[0]["speakerDocumentId"], "456");
        assert!(sample(10, Some(true), other, "").is_empty());
        assert!(sample(12, Some(false), other, "").is_empty());
        let ended = sample(14, Some(false), other, "");
        assert_eq!(ended.len(), 1);
        assert_eq!(ended[0]["type"], "ended");
        assert_eq!(ended[0]["browserBundleId"], browser.1);
        assert_eq!(ended[0]["episodeId"], detected[0]["episodeId"]);
    }

    #[test]
    fn only_the_same_browser_meeting_can_return_inside_grace() {
        let mut engine = DetectionEngine::default();
        let now = Instant::now();
        let process = (7, "com.google.chrome");
        let mut sample = |millis, mic, url| {
            engine.observe_browsers(
                now + Duration::from_millis(millis),
                &HashMap::from([(process, mic)]),
                |_| BrowserMeeting::from_url(url),
            )
        };
        let first = "https://meet.google.com/abc-defg-hij";
        let second = "https://meet.google.com/xyz-abcd-efg";
        assert!(sample(0, Some(true), first).is_empty());
        let detected = sample(3_000, Some(true), first);
        sample(4_000, Some(false), "");
        let ended = sample(6_000, Some(false), "");
        assert_eq!(ended[0]["episodeId"], detected[0]["episodeId"]);
        let returned = sample(7_999, Some(true), first);
        assert_eq!(returned[0]["type"], "rejoined");
        assert_eq!(returned[0]["episodeId"], detected[0]["episodeId"]);
        assert_eq!(returned[0]["joinUrl"], first);
        sample(8_000, Some(false), "");
        assert_eq!(sample(10_000, Some(false), "")[0]["type"], "ended");
        assert!(sample(11_000, Some(true), second).is_empty());
        let fresh = sample(14_000, Some(true), second);
        assert_eq!(fresh[0]["type"], "detected");
        assert_eq!(fresh[0]["joinUrl"], second);
        assert_ne!(fresh[0]["episodeId"], detected[0]["episodeId"]);
    }

    #[test]
    fn a_browser_mic_return_without_the_same_verified_meeting_starts_a_fresh_episode() {
        let first = "https://meet.google.com/abc-defg-hij";
        let second = "https://meet.google.com/xyz-abcd-efg";
        for (previous, next) in [(first, ""), ("", second), ("", "")] {
            let mut engine = DetectionEngine::default();
            let now = Instant::now();
            let process = (7, "com.google.chrome");
            let mut sample = |millis, mic, url| {
                engine.observe_browsers(
                    now + Duration::from_millis(millis),
                    &HashMap::from([(process, mic)]),
                    |_| BrowserMeeting::from_url(url),
                )
            };
            sample(0, Some(true), previous);
            let detected = sample(3_000, Some(true), previous);
            sample(4_000, Some(false), "");
            assert_eq!(sample(6_000, Some(false), "")[0]["type"], "ended");
            assert!(sample(7_000, Some(true), next).is_empty());
            let fresh = sample(10_000, Some(true), next);
            assert_eq!(fresh[0]["type"], "detected");
            assert_ne!(fresh[0]["episodeId"], detected[0]["episodeId"]);
        }
    }

    #[test]
    fn a_different_browser_meeting_after_a_mic_gap_ends_the_original_episode() {
        let mut engine = DetectionEngine::default();
        let now = Instant::now();
        let process = (7, "com.google.chrome");
        let mut sample = |millis, mic, url| {
            engine.observe_browsers(
                now + Duration::from_millis(millis),
                &HashMap::from([(process, mic)]),
                |_| BrowserMeeting::from_url(url),
            )
        };
        let first = "https://meet.google.com/abc-defg-hij";
        let second = "https://meet.google.com/xyz-abcd-efg";
        sample(0, Some(true), first);
        let detected = sample(3_000, Some(true), first);
        assert!(sample(4_000, Some(true), second).is_empty());
        sample(5_000, Some(false), "");
        let ended = sample(6_000, Some(true), second);
        assert_eq!(ended.len(), 1);
        assert_eq!(ended[0]["type"], "ended");
        assert_eq!(ended[0]["episodeId"], detected[0]["episodeId"]);
        let fresh = sample(9_000, Some(true), second);
        assert_eq!(fresh[0]["type"], "detected");
        assert_ne!(fresh[0]["episodeId"], detected[0]["episodeId"]);
        assert_eq!(fresh[0]["joinUrl"], second);
    }

    #[test]
    fn a_native_mic_pulse_without_a_detected_episode_cannot_report_an_end() {
        let mut engine = DetectionEngine::default();
        let now = Instant::now();
        assert!(engine
            .observe_native(now, "zoom", Some(true), false)
            .is_none());
        engine.observe_native(now + Duration::from_secs(1), "zoom", Some(false), false);
        assert!(engine
            .observe_native(now + Duration::from_secs(3), "zoom", Some(false), false)
            .is_none());
    }

    #[test]
    fn an_abstained_episode_keeps_its_id_until_authoritative_end() {
        let mut engine = DetectionEngine::default();
        let now = Instant::now();
        let mut observe = |offset, mic| {
            engine.observe_native(now + Duration::from_secs(offset), "zoom", mic, false)
        };
        assert!(observe(0, Some(true)).is_none());
        let detected = observe(4, Some(true)).unwrap();
        assert!(observe(5, Some(true)).is_none());
        assert!(observe(6, None).is_none());
        let abstained = observe(51, None).unwrap();
        assert_eq!(abstained["type"], "abstained");
        assert_eq!(abstained["episodeId"], detected["episodeId"]);
        let resumed = observe(120, Some(true)).unwrap();
        assert_eq!(resumed["type"], "rejoined");
        assert_eq!(resumed["episodeId"], detected["episodeId"]);
        assert!(observe(124, Some(false)).is_none());
        let ended = observe(126, Some(false)).unwrap();
        assert_eq!(ended["type"], "ended");
        assert_eq!(ended["episodeId"], detected["episodeId"]);
    }

    #[test]
    fn browser_unreadable_mic_reports_bundle_with_abstention() {
        let mut state = AdhocMeetingsWatcherInner::default();
        let now = Instant::now();
        let candidate = BrowserCallCandidate {
            pid: 7,
            bundle_id: "browser",
            platform: "call",
        };
        let mut microphones = HashMap::new();
        microphones.insert((7, "browser"), Some(true));
        state.observe_browser_calls(now, Some(candidate), &microphones);
        microphones.insert((7, "browser"), None);
        state.observe_browser_calls(now + Duration::from_secs(1), None, &microphones);
        let updates =
            state.observe_browser_calls(now + Duration::from_secs(47), None, &microphones);
        assert!(updates.ended_platforms.is_empty());
        assert_eq!(updates.abstained_platforms, vec!["call"]);
        assert_eq!(
            updates.abstained_browser_bundle_ids.get("call"),
            Some(&"browser")
        );
    }
}
