use crate::accessibility::{monitor_speakers, SpeakerMonitor, SpeakerTarget};
use crate::capture_audio_bus::{
    self, AudioCallback, AudioProducer, AudioSources, AudioSubscription, SubscriptionAttempt,
};
use crate::chunk_audio::{pcm_spec, ChunkSink, PcmConverter};
use crate::echo_guard::EchoGuard;
use crate::meeting_levels::{MeetingAudioLevels, MeetingLevels};
use crate::system_audio::macos::{self, RawSckAudioCapture};
use serde_json::{json, Value};
use std::fs::{self, File, OpenOptions};
use std::io::BufWriter;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

type Event = Arc<dyn Fn(Value) + Send + Sync>;

fn level_source(source: &str) -> &str {
    if source == "mic" {
        "microphone"
    } else {
        source
    }
}

fn levels_event(levels: MeetingAudioLevels) -> Value {
    json!({
        "jsonrpc":"2.0",
        "method":"capture.audio.levels",
        "params":{
            "microphone":levels.microphone_rms,
            "system":levels.system_rms,
            "systemEnabled":levels.system_enabled,
            "microphoneMuted":levels.microphone_muted,
            "systemMuted":levels.system_muted
        }
    })
}

struct Sink {
    writer: Option<hound::WavWriter<BufWriter<File>>>,
    error: Option<String>,
    samples: u64,
    converter: PcmConverter,
}

impl Sink {
    fn new(file: File) -> Result<Self, String> {
        let writer =
            hound::WavWriter::new(BufWriter::new(file), pcm_spec()).map_err(|e| e.to_string())?;
        Ok(Self {
            writer: Some(writer),
            error: None,
            samples: 0,
            converter: PcmConverter::default(),
        })
    }

    fn push(&mut self, samples: &[f32]) {
        if self.error.is_some() {
            return;
        }
        let Some(writer) = &mut self.writer else {
            return;
        };
        for &sample in samples {
            let Some(value) = self.converter.convert(sample) else {
                continue;
            };
            if let Err(error) = writer.write_sample(value) {
                self.error = Some(format!("audio file write failed: {error}"));
                break;
            }
            self.samples += 1;
        }
    }

    fn finish(&mut self) -> Result<(), String> {
        let writer = self.writer.take().ok_or("audio file already finalized")?;
        let finalized = writer
            .finalize()
            .map_err(|e| format!("audio file finalization failed: {e}"));
        if let Some(error) = self.error.take() {
            return Err(error);
        }
        finalized?;
        if self.samples == 0 {
            return Err("audio source produced no samples".into());
        }
        Ok(())
    }
}

enum AudioSink {
    Single(Sink),
    Chunked(ChunkSink),
}

impl AudioSink {
    fn push(&mut self, samples: &[f32]) {
        match self {
            Self::Single(sink) => sink.push(samples),
            Self::Chunked(sink) => sink.push(samples),
        }
    }
    fn finish(&mut self) -> Result<(), String> {
        match self {
            Self::Single(sink) => sink.finish(),
            Self::Chunked(sink) => sink.finish(),
        }
    }
}

type SharedSink = Arc<Mutex<AudioSink>>;

pub(crate) enum Capture {
    Real(RealCapture),
    #[cfg(feature = "fake-capture")]
    Fake(FakeCapture),
}

pub(crate) struct RealCapture {
    stream: RawSckAudioCapture,
    producer: AudioProducer,
    _subscription: AudioSubscription,
    microphone: SharedSink,
    system: Option<SharedSink>,
    microphone_path: PathBuf,
    system_path: Option<PathBuf>,
    speaker_monitor: Option<SpeakerMonitor>,
}

struct CreatedFiles(Vec<PathBuf>);
impl Drop for CreatedFiles {
    fn drop(&mut self) {
        for path in &self.0 {
            if let Err(error) = fs::remove_file(path) {
                eprintln!(
                    "failed to remove incomplete recording {}: {error}",
                    path.display()
                );
            }
        }
    }
}

// ScreenCaptureKit can deliver silent frames throughout a healthy capture.
const STALL_CHECK_INTERVAL: Duration = Duration::from_secs(2);
const STALL_THRESHOLD: Duration = Duration::from_secs(12);

struct StallWatch {
    frames: u32,
    quiet_since: Option<Duration>,
}

impl StallWatch {
    fn observe(&mut self, frames: u32, now: Duration) -> Option<Duration> {
        if frames != self.frames {
            self.frames = frames;
            self.quiet_since = Some(now);
        }
        let quiet = now - self.quiet_since?;
        if quiet < STALL_THRESHOLD {
            return None;
        }
        self.quiet_since = None;
        Some(quiet)
    }
}

struct CaptureWatch(Vec<(&'static str, StallWatch)>);

impl CaptureWatch {
    fn new(frames: impl IntoIterator<Item = (&'static str, u32)>) -> Self {
        Self(
            frames
                .into_iter()
                .map(|(source, frames)| {
                    (
                        source,
                        StallWatch {
                            frames,
                            quiet_since: Some(Duration::ZERO),
                        },
                    )
                })
                .collect(),
        )
    }

    fn observe(
        &mut self,
        frames: impl IntoIterator<Item = (&'static str, u32)>,
        now: Duration,
        event: &dyn Fn(Value),
    ) {
        for (source, frames) in frames {
            let Some((_, watch)) = self.0.iter_mut().find(|(track, _)| *track == source) else {
                continue;
            };
            if let Some(quiet) = watch.observe(frames, now) {
                eprintln!(
                    "[meeting-audio] {source} capture stalled: no frames for {}s",
                    quiet.as_secs()
                );
                event(json!({
                    "jsonrpc":"2.0",
                    "method":"capture.audio.stalled",
                    "params":{"source": source, "silentSeconds": quiet.as_secs()},
                }));
            }
        }
    }
}

fn spawn_stall_watch(stalls: macos::CaptureStalls, event: Event) {
    thread::spawn(move || {
        let started = Instant::now();
        let mut watch = CaptureWatch::new(stalls.frames());
        loop {
            thread::sleep(STALL_CHECK_INTERVAL);
            if stalls.stopped() {
                return;
            }
            watch.observe(stalls.frames(), started.elapsed(), event.as_ref());
        }
    });
}

fn create_file(path: &Path) -> Result<File, String> {
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
        .map_err(|e| format!("cannot create recording file: {e}"))
}

pub(crate) fn start(
    output_dir: &Path,
    capture_system: bool,
    chunked: bool,
    event: Event,
    speaker_target: Option<SpeakerTarget>,
    microphone_target: Option<crate::meeting_microphone::Target>,
) -> Result<Capture, String> {
    if !macos::supports_sck_microphone_capture() {
        return Err("Microphone and system capture requires macOS 15 or later".into());
    }
    if crate::capture_stop::pending_capture_stop_workers() > 0 {
        return Err("previous capture is still stopping".into());
    }
    let microphone_id = crate::meeting_microphone::read(microphone_target.as_ref(), None)
        .ok_or_else(|| "No non-Bluetooth microphone is available".to_string())?;
    let output_dir =
        fs::canonicalize(output_dir).map_err(|e| format!("invalid recording directory: {e}"))?;
    let suffix = format!(
        "{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_nanos()
    );
    let microphone_path = output_dir.join(if chunked {
        "microphone".to_string()
    } else {
        format!("{suffix}-microphone.wav")
    });
    let system_path = output_dir.join(if chunked {
        "system".to_string()
    } else {
        format!("{suffix}-system.wav")
    });
    let mut created = CreatedFiles(Vec::new());
    let result = (|| {
        let mut make_sink = |path: &Path, source| -> Result<AudioSink, String> {
            if chunked {
                Ok(AudioSink::Chunked(ChunkSink::new(&output_dir, source)))
            } else {
                let file = create_file(path)?;
                created.0.push(path.to_owned());
                Ok(AudioSink::Single(Sink::new(file)?))
            }
        };
        let microphone = Arc::new(Mutex::new(make_sink(&microphone_path, "microphone")?));
        let system = if capture_system {
            Some(Arc::new(Mutex::new(make_sink(&system_path, "system")?)))
        } else {
            None
        };
        let guard = Arc::new(EchoGuard::new());
        let levels = Arc::new(Mutex::new(MeetingLevels::new(capture_system)));
        let mic_sink = microphone.clone();
        let mic_guard = guard.clone();
        let mic_event = event.clone();
        let mic_levels = levels.clone();
        let mic_levels_event = event.clone();
        let mut_mic_window = Arc::new(Mutex::new(Vec::<f32>::new()));
        let microphone_callback: AudioCallback = Arc::new(move |samples, rate| {
            if let Ok(mut sink) = mic_sink.lock() {
                sink.push(samples);
            }
            let windows = mic_levels
                .lock()
                .map(|mut state| state.push_microphone(samples, rate))
                .unwrap_or_default();
            for levels in windows {
                mic_levels_event(levels_event(levels));
            }
            if (rate - 48_000.0).abs() < 1.0 {
                if let Ok(mut window) = mut_mic_window.lock() {
                    window.extend(samples.iter().step_by(3));
                    if window.len() >= 16_000 {
                        let start = Instant::now()
                            .checked_sub(Duration::from_secs_f64(window.len() as f64 / 16_000.0))
                            .unwrap_or_else(Instant::now);
                        if mic_guard.is_playback_echo(&window, start) {
                            mic_event(
                                json!({"jsonrpc":"2.0","method":"capture.audio.echo","params":{"source":"microphone"}}),
                            );
                        }
                        window.clear();
                    }
                }
            }
        });
        let system_sink = system.clone();
        let system_guard = guard.clone();
        let system_levels = levels.clone();
        let system_levels_event = event.clone();
        let system_callback: Option<AudioCallback> = system_sink.map(|sink| {
            Arc::new(move |samples: &[f32], rate: f64| {
                system_guard.note_playback(samples, rate);
                if let Ok(mut sink) = sink.lock() {
                    sink.push(samples);
                }
                let windows = system_levels
                    .lock()
                    .map(|mut state| state.push_system(samples, rate))
                    .unwrap_or_default();
                for levels in windows {
                    system_levels_event(levels_event(levels));
                }
            }) as AudioCallback
        });
        let producer = AudioProducer::register(AudioSources::new(true, capture_system))?;
        let subscription = match capture_audio_bus::try_subscribe(
            AudioSources::new(true, capture_system),
            Some(microphone_callback),
            system_callback,
        )
        .map_err(|e| e.to_string())?
        {
            SubscriptionAttempt::Subscribed(subscription) => subscription,
            SubscriptionAttempt::NoProducer => return Err("audio producer disappeared".into()),
        };
        let mic_producer = producer.clone();
        let sys_producer = producer.clone();
        let stall_event = event.clone();
        let on_level = Arc::new(move |level: f32, source: &'static str| {
            event(
                json!({"jsonrpc":"2.0","method":"capture.audio.level","params":{"source":level_source(source),"level":level}}),
            );
        });
        let system_forwarder: Option<Arc<dyn Fn(&[f32]) + Send + Sync>> = if capture_system {
            Some(Arc::new(move |samples| {
                sys_producer.publish_system(samples, 48_000.0)
            }))
        } else {
            None
        };
        let mut stream = macos::start_raw_sck_audio_capture(
            capture_system,
            Some(microphone_id.clone()),
            system_forwarder,
            Some(Arc::new(move |samples| {
                mic_producer.publish_microphone(samples, 48_000.0)
            })),
            on_level,
        )?;
        if let Some(target) = microphone_target {
            stream.follow_meeting_microphone(target, microphone_id, capture_system);
        }
        spawn_stall_watch(stream.stalls(), stall_event);
        let speaker_monitor = speaker_target
            .zip(system.clone())
            .filter(|_| chunked)
            .and_then(|(target, sink)| {
                monitor_speakers(target, output_dir.clone(), move || {
                    let sink = sink.try_lock().ok()?;
                    match &*sink {
                        AudioSink::Chunked(sink) => Some(sink.written_samples()),
                        AudioSink::Single(_) => None,
                    }
                })
            });
        Ok(Capture::Real(RealCapture {
            stream,
            producer,
            _subscription: subscription,
            microphone,
            system,
            microphone_path: microphone_path.clone(),
            system_path: capture_system.then(|| system_path.clone()),
            speaker_monitor,
        }))
    })();
    if result.is_ok() {
        created.0.clear();
    }
    result
}

impl Capture {
    pub(crate) fn handles(&self) -> Value {
        match self {
            Self::Real(capture) => capture.handles(),
            #[cfg(feature = "fake-capture")]
            Self::Fake(capture) => capture.handles(),
        }
    }

    pub(crate) fn stop(self) -> Result<Value, String> {
        match self {
            Self::Real(capture) => capture.stop(),
            #[cfg(feature = "fake-capture")]
            Self::Fake(capture) => capture.stop(),
        }
    }
}

impl RealCapture {
    fn handles(&self) -> Value {
        match &self.system_path {
            Some(system) => json!({"microphone":self.microphone_path,"system":system}),
            None => json!({"microphone":self.microphone_path}),
        }
    }

    fn stop(self) -> Result<Value, String> {
        let handles = self.handles();
        drop(self.speaker_monitor);
        let stopped = self.stream.stop_checked();
        self.producer.deactivate();
        let microphone = self
            .microphone
            .lock()
            .map_err(|_| "microphone sink lock poisoned".to_string())
            .and_then(|mut sink| sink.finish().map_err(|e| format!("microphone: {e}")));
        let system = self.system.map(|system| {
            system
                .lock()
                .map_err(|_| "system sink lock poisoned".to_string())
                .and_then(|mut sink| sink.finish().map_err(|e| format!("system: {e}")))
        });
        stopped?;
        microphone?;
        if let Some(system) = system {
            system?;
        }
        Ok(handles)
    }
}

#[cfg(feature = "fake-capture")]
pub(crate) struct FakeCapture {
    microphone: AudioSink,
    system: Option<AudioSink>,
    microphone_path: PathBuf,
    system_path: Option<PathBuf>,
}

#[cfg(feature = "fake-capture")]
pub(crate) fn start_fake(
    output_dir: &Path,
    capture_system: bool,
    chunked: bool,
) -> Result<Capture, String> {
    let directory = fs::canonicalize(output_dir).map_err(|e| e.to_string())?;
    let suffix = format!(
        "fake-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_nanos()
    );
    let microphone_path = directory.join(if chunked {
        "microphone".to_string()
    } else {
        format!("{suffix}-microphone.wav")
    });
    let system_path = directory.join(if chunked {
        "system".to_string()
    } else {
        format!("{suffix}-system.wav")
    });
    let mut created = CreatedFiles(Vec::new());
    let mut make_sink = |path: &Path, source| -> Result<AudioSink, String> {
        if chunked {
            Ok(AudioSink::Chunked(ChunkSink::new(&directory, source)))
        } else {
            let file = create_file(path)?;
            created.0.push(path.to_owned());
            Ok(AudioSink::Single(Sink::new(file)?))
        }
    };
    let mut microphone = make_sink(&microphone_path, "microphone")?;
    let mut system = if capture_system {
        Some(make_sink(&system_path, "system")?)
    } else {
        None
    };
    if chunked {
        // The fake source is available only in a helper built with fake-capture.
        let mic = vec![0.25; 48_000];
        let sys = vec![-0.25; 48_000];
        for _ in 0..121 {
            microphone.push(&mic);
            if let Some(sink) = &mut system {
                sink.push(&sys);
            }
        }
    } else {
        microphone.push(&[0.25, -0.5, 0.0]);
        if let Some(sink) = &mut system {
            sink.push(&[-0.25, 0.5, 0.0]);
        }
    }
    created.0.clear();
    Ok(Capture::Fake(FakeCapture {
        microphone,
        system,
        microphone_path,
        system_path: capture_system.then_some(system_path),
    }))
}

#[cfg(feature = "fake-capture")]
impl FakeCapture {
    fn handles(&self) -> Value {
        match &self.system_path {
            Some(system) => json!({"microphone":self.microphone_path,"system":system}),
            None => json!({"microphone":self.microphone_path}),
        }
    }

    fn stop(mut self) -> Result<Value, String> {
        let handles = self.handles();
        self.microphone.finish()?;
        if let Some(system) = &mut self.system {
            system.finish()?;
        }
        Ok(handles)
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn capture_level_names_match_the_router_contract() {
        assert_eq!(super::level_source("mic"), "microphone");
        assert_eq!(super::level_source("system"), "system");
    }

    use super::*;

    #[test]
    fn frame_watch_reports_once_until_frames_resume() {
        let mut watch = StallWatch {
            frames: 0,
            quiet_since: Some(Duration::ZERO),
        };
        let seconds = Duration::from_secs;
        for step in 1..=10 {
            assert_eq!(watch.observe(step, seconds(u64::from(step) * 2)), None);
        }
        assert_eq!(watch.observe(10, seconds(30)), None);
        assert_eq!(watch.observe(10, seconds(32)), Some(seconds(12)));
        assert_eq!(watch.observe(10, seconds(44)), None);
        assert_eq!(watch.observe(11, seconds(46)), None);
        assert_eq!(watch.observe(11, seconds(58)), Some(seconds(12)));
        assert_eq!(watch.observe(11, seconds(80)), None);
    }

    #[test]
    fn reports_a_stalled_enabled_track_while_the_other_track_still_advances() {
        use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};

        for (stalled_source, healthy_source) in [
            (Some("system"), "microphone"),
            (Some("microphone"), "system"),
            (None, "microphone"),
        ] {
            let healthy = Arc::new(AtomicU32::new(0));
            let mut ticks = vec![(healthy_source, healthy.clone())];
            if let Some(source) = stalled_source {
                ticks.push((source, Arc::new(AtomicU32::new(0))));
            }
            let stalls = macos::CaptureStalls::new(ticks, Arc::new(AtomicBool::new(false)));
            let events = Mutex::new(Vec::new());
            let emit = |event| events.lock().unwrap().push(event);
            let mut watch = CaptureWatch::new(stalls.frames());
            for step in 1..=7 {
                healthy.fetch_add(1, Ordering::Relaxed);
                watch.observe(stalls.frames(), Duration::from_secs(step * 2), &emit);
            }
            let expected: Vec<_> = stalled_source
                .into_iter()
                .map(|source| {
                    json!({
                        "jsonrpc": "2.0",
                        "method": "capture.audio.stalled",
                        "params": { "source": source, "silentSeconds": 12 },
                    })
                })
                .collect();
            assert_eq!(*events.lock().unwrap(), expected);
        }
    }

    #[test]
    fn stopping_capture_suppresses_pending_stall_reports() {
        use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};

        let cancelled = Arc::new(AtomicBool::new(false));
        let stalls = macos::CaptureStalls::new(
            ["system", "microphone"]
                .into_iter()
                .map(|source| (source, Arc::new(AtomicU32::new(0))))
                .collect(),
            cancelled.clone(),
        );
        let events = Mutex::new(Vec::new());
        let mut watch = CaptureWatch::new(stalls.frames());
        watch.observe(stalls.frames(), STALL_THRESHOLD, &|event| {
            events.lock().unwrap().push(event);
            cancelled.store(true, Ordering::SeqCst);
        });
        assert_eq!(events.lock().unwrap().len(), 1);
    }

    #[test]
    fn paired_level_event_uses_the_bounded_native_protocol_shape() {
        let event = levels_event(MeetingAudioLevels {
            microphone_rms: 0.25,
            system_rms: 0.5,
            system_enabled: true,
            microphone_muted: None,
            system_muted: None,
        });
        assert_eq!(event["method"], "capture.audio.levels");
        assert_eq!(event["params"]["microphone"], 0.25);
        assert_eq!(event["params"]["system"], 0.5);
        assert_eq!(event["params"]["systemEnabled"], true);
        assert_eq!(event["params"]["microphoneMuted"], Value::Null);
        assert_eq!(event["params"]["systemMuted"], Value::Null);
        assert!(event["params"].get("recordingId").is_none());
    }

    #[test]
    fn pcm_is_finalized_to_a_private_wav_file() {
        let path = std::env::temp_dir().join(format!("capture-sink-{}.wav", std::process::id()));
        let mut sink = Sink::new(create_file(&path).unwrap()).unwrap();
        sink.push(&[0.25, 0.0]);
        sink.push(&[0.0, -0.5, 0.0, 0.0, 1.0]);
        sink.finish().unwrap();
        let mut reader = hound::WavReader::open(&path).unwrap();
        assert_eq!(reader.spec().sample_rate, 16_000);
        assert_eq!(reader.spec().channels, 1);
        assert_eq!(reader.spec().bits_per_sample, 16);
        assert_eq!(
            reader
                .samples::<i16>()
                .collect::<Result<Vec<_>, _>>()
                .unwrap(),
            vec![8192, -16384, 32767]
        );
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn dictation_twenty_minutes_has_expected_pcm_size() {
        let path = std::env::temp_dir().join(format!("capture-long-{}.wav", std::process::id()));
        let mut sink = Sink::new(create_file(&path).unwrap()).unwrap();
        let second = vec![0.25; 48_000];
        for _ in 0..1200 {
            sink.push(&second);
        }
        sink.finish().unwrap();
        let mut wav = hound::WavReader::open(&path).unwrap();
        assert_eq!(wav.spec().sample_rate, 16_000);
        assert_eq!(wav.spec().channels, 1);
        assert_eq!(wav.spec().bits_per_sample, 16);
        assert_eq!(wav.duration(), 19_200_000);
        assert_eq!(wav.samples::<i16>().next().unwrap().unwrap(), 8192);
        assert_eq!(fs::metadata(&path).unwrap().len(), 38_400_044);
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn empty_source_is_not_reported_as_success() {
        let path = std::env::temp_dir().join(format!("capture-empty-{}.wav", std::process::id()));
        let mut sink = Sink::new(create_file(&path).unwrap()).unwrap();
        assert_eq!(
            sink.finish().unwrap_err(),
            "audio source produced no samples"
        );
        fs::remove_file(path).unwrap();
    }
}
