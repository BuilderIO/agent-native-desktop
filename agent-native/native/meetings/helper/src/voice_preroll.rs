use std::collections::VecDeque;

/// In-memory samples preceding a voice recording. The capture owner supplies
/// samples only after its permission and hardware startup have succeeded.
pub(crate) struct PreRoll {
    samples: VecDeque<f32>,
    capacity: usize,
    pending_limit: usize,
    marked: bool,
    overflow: bool,
    armed: bool,
    recording: bool,
}

impl PreRoll {
    pub(crate) fn new(sample_rate: usize) -> Self {
        Self {
            samples: VecDeque::new(),
            capacity: sample_rate.saturating_mul(3) / 10,
            pending_limit: sample_rate.saturating_mul(10),
            marked: false,
            overflow: false,
            armed: false,
            recording: false,
        }
    }

    pub(crate) fn arm(&mut self, producer_ready: bool) -> Result<(), &'static str> {
        if !producer_ready {
            return Err("microphone producer unavailable");
        }
        if self.armed {
            return Err("voice already armed");
        }
        self.armed = true;
        Ok(())
    }

    pub(crate) fn push(&mut self, input: &[f32]) {
        if !self.armed || self.recording || self.capacity == 0 {
            return;
        }
        if self.marked {
            if self.overflow {
                return;
            }
            if input.len() > self.pending_limit.saturating_sub(self.samples.len()) {
                self.overflow = true;
                return;
            }
            self.samples.extend(input.iter().copied());
            return;
        }
        for &sample in input {
            if self.samples.len() == self.capacity {
                if let Some(value) = self.samples.front_mut() {
                    *value = 0.0;
                }
                self.samples.pop_front();
            }
            self.samples.push_back(sample);
        }
    }

    pub(crate) fn mark(&mut self) -> Result<(), &'static str> {
        if !self.armed {
            return Err("voice is not armed");
        }
        if !self.recording && !self.marked {
            self.marked = true;
        }
        Ok(())
    }

    pub(crate) fn unmark(&mut self) -> Result<(), &'static str> {
        if !self.armed {
            return Err("voice is not armed");
        }
        if !self.recording && self.marked {
            self.clear();
            self.marked = false;
            self.overflow = false;
        }
        Ok(())
    }

    pub(crate) fn start(&mut self) -> Result<Vec<f32>, &'static str> {
        if !self.armed || self.recording {
            return Err("voice is not ready to record");
        }
        if self.overflow {
            return Err("voice-preroll-overflow");
        }
        self.recording = true;
        self.marked = false;
        let out = self.samples.iter().copied().collect();
        self.clear();
        Ok(out)
    }

    pub(crate) fn stop(&mut self) -> Result<(), &'static str> {
        if !self.recording {
            return Err("voice is not recording");
        }
        self.recording = false;
        Ok(())
    }

    pub(crate) fn disarm(&mut self) {
        self.armed = false;
        self.recording = false;
        self.marked = false;
        self.overflow = false;
        self.clear();
    }

    fn clear(&mut self) {
        for sample in &mut self.samples {
            *sample = 0.0;
        }
        self.samples.clear();
    }
}

impl Drop for PreRoll {
    fn drop(&mut self) {
        self.disarm();
    }
}

#[cfg(test)]
mod tests {
    use super::PreRoll;

    #[test]
    fn marked_audio_survives_long_auth_delay_without_disk() {
        let mut ring = PreRoll::new(48_000);
        ring.arm(true).unwrap();
        ring.push(&vec![0.25; 14_400]);
        ring.mark().unwrap();
        ring.push(&vec![0.5; 48_000]);
        ring.mark().unwrap();
        let output = ring.start().unwrap();
        assert_eq!(output.len(), 62_400);
        assert!(output[..14_400].iter().all(|v| *v == 0.25));
        assert!(output[14_400..].iter().all(|v| *v == 0.5));
        ring.mark().unwrap();
        assert!(ring.recording);
    }
    #[test]
    fn marked_overflow_fails_without_truncation_and_unmark_resets() {
        let mut ring = PreRoll::new(10);
        ring.arm(true).unwrap();
        ring.push(&[1.0, 2.0, 3.0]);
        ring.mark().unwrap();
        ring.push(&vec![4.0; 98]);
        assert_eq!(ring.start().unwrap_err(), "voice-preroll-overflow");
        assert_eq!(
            ring.samples.iter().copied().collect::<Vec<_>>(),
            vec![1.0, 2.0, 3.0]
        );
        ring.unmark().unwrap();
        ring.push(&[9.0]);
        assert_eq!(ring.start().unwrap(), vec![9.0]);
    }
    #[test]
    fn cancel_clears_marked_head_and_tail() {
        let mut ring = PreRoll::new(10);
        ring.arm(true).unwrap();
        ring.push(&[1.0, 2.0]);
        ring.mark().unwrap();
        ring.push(&[3.0]);
        ring.unmark().unwrap();
        assert!(ring.samples.is_empty());
        ring.push(&[4.0]);
        assert_eq!(ring.start().unwrap(), vec![4.0]);
    }
    #[test]
    fn preserves_first_300ms_and_respects_order() {
        let mut ring = PreRoll::new(16_000);
        ring.arm(true).unwrap();
        let input: Vec<_> = (0..4_800).map(|n| n as f32).collect();
        ring.push(&input);
        assert_eq!(ring.start().unwrap(), input);
        ring.stop().unwrap();
    }

    #[test]
    fn bounded_to_last_300ms() {
        let mut ring = PreRoll::new(10);
        ring.arm(true).unwrap();
        ring.push(&[1.0, 2.0, 3.0, 4.0, 5.0]);
        assert_eq!(ring.start().unwrap(), vec![3.0, 4.0, 5.0]);
    }

    #[test]
    fn permission_or_startup_failure_does_not_arm() {
        let mut ring = PreRoll::new(10);
        assert!(ring.arm(false).is_err());
        ring.push(&[1.0]);
        assert!(ring.start().is_err());
        ring.arm(true).unwrap();
        assert!(ring.start().unwrap().is_empty());
    }

    #[test]
    fn disarm_clears_and_requires_new_arm() {
        let mut ring = PreRoll::new(10);
        ring.arm(true).unwrap();
        ring.push(&[1.0, 2.0]);
        ring.disarm();
        assert!(ring.start().is_err());
        ring.arm(true).unwrap();
        assert!(ring.start().unwrap().is_empty());
    }

    #[test]
    fn recording_transition_is_ordered_and_ring_restarts_after_stop() {
        let mut ring = PreRoll::new(10);
        assert!(ring.start().is_err());
        assert!(ring.stop().is_err());
        ring.arm(true).unwrap();
        ring.push(&[1.0]);
        assert_eq!(ring.start().unwrap(), vec![1.0]);
        ring.push(&[2.0]);
        assert!(ring.start().is_err());
        ring.stop().unwrap();
        ring.push(&[3.0]);
        assert_eq!(ring.start().unwrap(), vec![3.0]);
    }
}

#[cfg(target_os = "macos")]
mod capture {
    use super::PreRoll;
    use crate::capture_audio_bus::{
        self, AudioCallback, AudioProducer, AudioSources, AudioSubscription, SubscriptionAttempt,
    };
    use crate::chunk_audio::{pcm_spec, PcmConverter};
    use crate::voice_microphone::Microphone;
    use std::fs::{self, File, OpenOptions};
    use std::io::BufWriter;
    use std::os::unix::fs::OpenOptionsExt;
    use std::path::{Path, PathBuf};
    use std::sync::{Arc, Mutex};
    use std::time::Instant;
    use std::time::{SystemTime, UNIX_EPOCH};

    const MAX_SAMPLES: usize = (64 * 1024 * 1024 - 1024) / 2;

    fn validate_directory(directory: &Path, root: &Path) -> Result<PathBuf, String> {
        let metadata = fs::symlink_metadata(directory)
            .map_err(|e| format!("invalid recording directory: {e}"))?;
        if metadata.file_type().is_symlink() || !metadata.is_dir() {
            return Err("recording directory must be a real directory".into());
        }
        let directory =
            fs::canonicalize(directory).map_err(|e| format!("invalid recording directory: {e}"))?;
        if directory.parent() != Some(root) {
            return Err(
                "recording directory must be a direct child of the authorized output root".into(),
            );
        }
        Ok(directory)
    }

    struct Recording {
        writer: hound::WavWriter<BufWriter<File>>,
        converter: PcmConverter,
        path: PathBuf,
        error: Option<String>,
        samples: usize,
    }
    impl Recording {
        fn push(&mut self, samples: &[f32]) {
            for sample in samples {
                if self.error.is_some() {
                    break;
                }
                if self.samples >= MAX_SAMPLES {
                    self.error = Some("recording reached 64 MiB limit".into());
                    break;
                }
                if let Some(value) = self.converter.convert(*sample) {
                    if self.error.is_none() {
                        if let Err(error) = self.writer.write_sample(value) {
                            self.error = Some(error.to_string());
                        } else {
                            self.samples += 1;
                        }
                    }
                }
            }
        }
    }
    struct Inner {
        ring: PreRoll,
        recording: Option<Recording>,
    }
    impl Inner {
        fn push(&mut self, samples: &[f32]) {
            if let Some(recording) = &mut self.recording {
                recording.push(samples);
            } else {
                self.ring.push(samples);
            }
        }
    }
    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn directory_scope_rejects_symlinks_and_outside_paths() {
            use std::os::unix::fs::symlink;
            let base =
                std::env::temp_dir().join(format!("voice-scope-test-{}", std::process::id()));
            let root = base.join("root");
            let child = root.join("run");
            let outside = base.join("outside");
            fs::create_dir_all(&child).unwrap();
            fs::create_dir(&outside).unwrap();
            symlink(&outside, root.join("link")).unwrap();
            let root = fs::canonicalize(root).unwrap();
            assert!(validate_directory(&child, &root).is_ok());
            assert!(validate_directory(&outside, &root).is_err());
            assert!(validate_directory(&root.join("link"), &root).is_err());
            fs::remove_dir_all(base).unwrap();
        }
        #[test]
        fn writer_stops_at_the_file_limit() {
            let path =
                std::env::temp_dir().join(format!("voice-limit-test-{}.wav", std::process::id()));
            let file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&path)
                .unwrap();
            let writer = hound::WavWriter::new(BufWriter::new(file), pcm_spec()).unwrap();
            let mut recording = Recording {
                writer,
                converter: PcmConverter::default(),
                path: path.clone(),
                error: None,
                samples: MAX_SAMPLES,
            };
            recording.push(&[1.0]);
            assert!(recording.error.as_deref().unwrap().contains("limit"));
            assert_eq!(recording.samples, MAX_SAMPLES);
            drop(recording);
            fs::remove_file(path).unwrap();
        }
        #[test]
        fn synthetic_preroll_then_live_samples_write_in_order() {
            let path =
                std::env::temp_dir().join(format!("voice-preroll-test-{}.wav", std::process::id()));
            let file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&path)
                .unwrap();
            let writer = hound::WavWriter::new(BufWriter::new(file), pcm_spec()).unwrap();
            let mut ring = PreRoll::new(48_000);
            ring.arm(true).unwrap();
            let mut inner = Inner {
                ring,
                recording: None,
            };
            inner.push(&vec![0.25; 14_400]);
            let first = inner.ring.start().unwrap();
            let mut recording = Recording {
                writer,
                converter: PcmConverter::default(),
                path: path.clone(),
                error: None,
                samples: 0,
            };
            recording.push(&first);
            inner.recording = Some(recording);
            inner.push(&vec![0.5; 480]);
            let recording = inner.recording.take().unwrap();
            recording.writer.finalize().unwrap();
            let mut reader = hound::WavReader::open(&path).unwrap();
            assert_eq!(reader.spec().sample_rate, 16_000);
            assert_eq!(reader.spec().channels, 1);
            let samples: Vec<i16> = reader.samples::<i16>().map(Result::unwrap).collect();
            assert_eq!(samples.len(), 4_960);
            assert_eq!(samples[0], 8192);
            assert_eq!(samples[4_799], 8192);
            assert_eq!(samples[4_800], 16384);
            drop(reader);
            std::fs::remove_file(path).unwrap();
        }
    }
    fn microphone_level(samples: &[f32]) -> f32 {
        if samples.is_empty() {
            return 0.0;
        }
        let sum: f64 = samples
            .iter()
            .map(|sample| {
                let value = if sample.is_finite() {
                    sample.clamp(-1.0, 1.0)
                } else {
                    0.0
                };
                f64::from(value).powi(2)
            })
            .sum();
        (sum / samples.len() as f64).sqrt() as f32
    }
    #[cfg(test)]
    mod level_tests {
        #[test]
        fn rms_is_measured_from_samples_and_bounded() {
            assert_eq!(super::microphone_level(&[]), 0.0);
            assert_eq!(super::microphone_level(&[0.0; 10]), 0.0);
            assert_eq!(super::microphone_level(&[0.5, -0.5]), 0.5);
            assert_eq!(super::microphone_level(&[10.0, -10.0]), 1.0);
            assert_eq!(super::microphone_level(&[f32::NAN, f32::INFINITY]), 0.0);
        }
    }
    pub(crate) struct VoiceCapture {
        meter: Arc<Mutex<(f32, Instant)>>,
        stream: Option<Microphone>,
        producer: AudioProducer,
        _subscription: AudioSubscription,
        inner: Arc<Mutex<Inner>>,
        output_root: PathBuf,
    }
    impl VoiceCapture {
        pub(crate) fn arm(output_root: &Path, microphone_id: Option<&str>) -> Result<Self, String> {
            let metadata = fs::symlink_metadata(output_root)
                .map_err(|e| format!("invalid output root: {e}"))?;
            if metadata.file_type().is_symlink() || !metadata.is_dir() {
                return Err("output root must be a real directory".into());
            }
            let output_root =
                fs::canonicalize(output_root).map_err(|e| format!("invalid output root: {e}"))?;
            if crate::capture_stop::pending_capture_stop_workers() > 0 {
                return Err("previous capture is still stopping".into());
            }
            let mut ring = PreRoll::new(48_000);
            ring.arm(true).map_err(str::to_string)?;
            let inner = Arc::new(Mutex::new(Inner {
                ring,
                recording: None,
            }));
            let target = inner.clone();
            let meter = Arc::new(Mutex::new((0.0, Instant::now())));
            let meter_target = meter.clone();
            let callback: AudioCallback = Arc::new(move |samples, _| {
                if let Ok(mut meter) = meter_target.lock() {
                    *meter = (microphone_level(samples), Instant::now());
                }
                if let Ok(mut inner) = target.lock() {
                    inner.push(samples);
                }
            });
            let producer = AudioProducer::register(AudioSources::new(true, false))?;
            let subscription = match capture_audio_bus::try_subscribe(
                AudioSources::new(true, false),
                Some(callback),
                None,
            )
            .map_err(|e| e.to_string())?
            {
                SubscriptionAttempt::Subscribed(value) => value,
                SubscriptionAttempt::NoProducer => return Err("audio producer disappeared".into()),
            };
            let forwarder = producer.clone();
            let stream = Microphone::start(
                Arc::new(move |samples| forwarder.publish_microphone(samples, 48_000.0)),
                microphone_id,
            )?;
            Ok(Self {
                meter,
                stream: Some(stream),
                producer,
                _subscription: subscription,
                inner,
                output_root,
            })
        }
        pub(crate) fn level(&mut self) -> Result<f32, String> {
            self.stream
                .as_ref()
                .ok_or("microphone unavailable")?
                .health()?;
            let meter = self.meter.lock().map_err(|_| "voice meter lock poisoned")?;
            Ok(if meter.1.elapsed().as_millis() > 250 {
                0.0
            } else {
                meter.0
            })
        }
        pub(crate) fn mark(&mut self) -> Result<(), String> {
            self.stream
                .as_ref()
                .ok_or("microphone unavailable")?
                .health()?;
            self.inner
                .lock()
                .map_err(|_| "voice state lock poisoned")?
                .ring
                .mark()
                .map_err(str::to_string)
        }
        pub(crate) fn unmark(&mut self) -> Result<(), String> {
            self.inner
                .lock()
                .map_err(|_| "voice state lock poisoned")?
                .ring
                .unmark()
                .map_err(str::to_string)
        }
        pub(crate) fn start(&mut self, directory: &Path) -> Result<(), String> {
            self.stream
                .as_ref()
                .ok_or("microphone unavailable")?
                .health()?;
            let directory = validate_directory(directory, &self.output_root)?;
            let mut inner = self.inner.lock().map_err(|_| "voice state lock poisoned")?;
            if inner.recording.is_some() {
                return Err("voice already recording".into());
            }
            let stamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|e| e.to_string())?
                .as_nanos();
            let path = directory.join(format!("{}-{stamp}-microphone.wav", std::process::id()));
            let file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&path)
                .map_err(|e| e.to_string())?;
            let writer = match hound::WavWriter::new(BufWriter::new(file), pcm_spec()) {
                Ok(value) => value,
                Err(e) => {
                    let _ = fs::remove_file(&path);
                    return Err(e.to_string());
                }
            };
            let mut preroll = match inner.ring.start() {
                Ok(value) => value,
                Err(e) => {
                    let _ = fs::remove_file(&path);
                    return Err(e.into());
                }
            };
            let mut recording = Recording {
                writer,
                converter: PcmConverter::default(),
                path,
                error: None,
                samples: 0,
            };
            recording.push(&preroll);
            preroll.fill(0.0);
            inner.recording = Some(recording);
            Ok(())
        }
        pub(crate) fn stop(&mut self) -> Result<PathBuf, String> {
            let health = self
                .stream
                .as_ref()
                .ok_or("microphone unavailable")?
                .health();
            let mut inner = self.inner.lock().map_err(|_| "voice state lock poisoned")?;
            let recording = inner.recording.take().ok_or("voice is not recording")?;
            inner.ring.stop().map_err(str::to_string)?;
            let result = recording
                .writer
                .finalize()
                .map_err(|e| e.to_string())
                .and_then(|_| match recording.error {
                    Some(error) => Err(error),
                    None if recording.samples == 0 => {
                        Err("audio source produced no samples".into())
                    }
                    None => Ok(()),
                });
            if let Err(error) = result {
                return Err(format!(
                    "{error}; recording retained at {}",
                    recording.path.display()
                ));
            }
            if let Err(error) = health {
                return Err(format!(
                    "{error}; recording retained at {}",
                    recording.path.display()
                ));
            }
            Ok(recording.path)
        }
        pub(crate) fn disarm(mut self) -> Result<(), String> {
            self.producer.deactivate();
            let result = self
                .stream
                .take()
                .map_or(Ok(()), |stream| stream.stop_checked());
            if let Ok(mut inner) = self.inner.lock() {
                if let Some(recording) = inner.recording.take() {
                    let path = recording.path.clone();
                    drop(recording);
                    let _ = fs::remove_file(path);
                }
                inner.ring.disarm();
            }
            result
        }
    }
}
#[cfg(target_os = "macos")]
pub(crate) use capture::VoiceCapture;
