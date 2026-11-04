#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct MeetingAudioLevels {
    pub(crate) microphone_rms: f32,
    pub(crate) system_rms: f32,
    pub(crate) system_enabled: bool,
    pub(crate) microphone_muted: Option<bool>,
    pub(crate) system_muted: Option<bool>,
}

#[derive(Default)]
struct RmsWindow {
    sample_rate: Option<u32>,
    window_frames: usize,
    frames: usize,
    sum_squares: f64,
}

impl RmsWindow {
    fn reset(&mut self) {
        self.sample_rate = None;
        self.window_frames = 0;
        self.frames = 0;
        self.sum_squares = 0.0;
    }

    fn push(&mut self, samples: &[f32], sample_rate: f64) -> Option<Vec<f32>> {
        let Some(rate) = valid_sample_rate(sample_rate) else {
            self.reset();
            return None;
        };
        if self.sample_rate != Some(rate) {
            self.reset();
            self.sample_rate = Some(rate);
            self.window_frames = (rate / 10) as usize;
        }

        let mut completed = Vec::new();
        for sample in samples.iter().copied().filter(|sample| sample.is_finite()) {
            let normalized = sample.clamp(-1.0, 1.0) as f64;
            self.sum_squares += normalized * normalized;
            self.frames += 1;
            if self.frames == self.window_frames {
                completed.push((self.sum_squares / self.window_frames as f64).sqrt() as f32);
                self.frames = 0;
                self.sum_squares = 0.0;
            }
        }
        Some(completed)
    }
}

fn valid_sample_rate(sample_rate: f64) -> Option<u32> {
    if !sample_rate.is_finite() || sample_rate <= 0.0 || sample_rate > 384_000.0 {
        return None;
    }
    let rate = sample_rate as u32;
    (sample_rate == rate as f64 && rate % 10 == 0).then_some(rate)
}

#[derive(Default)]
pub(crate) struct MeetingLevels {
    microphone: RmsWindow,
    system: RmsWindow,
    latest_microphone: Option<f32>,
    latest_system: Option<f32>,
    system_enabled: bool,
}

impl MeetingLevels {
    pub(crate) fn new(system_enabled: bool) -> Self {
        Self {
            system_enabled,
            ..Self::default()
        }
    }

    pub(crate) fn push_microphone(
        &mut self,
        samples: &[f32],
        sample_rate: f64,
    ) -> Vec<MeetingAudioLevels> {
        let Some(completed) = self.microphone.push(samples, sample_rate) else {
            self.latest_microphone = None;
            return Vec::new();
        };
        let mut levels = Vec::new();
        for value in completed {
            self.latest_microphone = Some(value);
            if let Some(levels_value) = self.paired() {
                levels.push(levels_value);
            }
        }
        levels
    }

    pub(crate) fn push_system(
        &mut self,
        samples: &[f32],
        sample_rate: f64,
    ) -> Vec<MeetingAudioLevels> {
        if !self.system_enabled {
            return Vec::new();
        }
        let Some(completed) = self.system.push(samples, sample_rate) else {
            self.latest_system = None;
            return Vec::new();
        };
        let mut levels = Vec::new();
        for value in completed {
            self.latest_system = Some(value);
            if let Some(levels_value) = self.paired() {
                levels.push(levels_value);
            }
        }
        levels
    }

    fn paired(&self) -> Option<MeetingAudioLevels> {
        let microphone_rms = self.latest_microphone?;
        let system_rms = if self.system_enabled {
            self.latest_system?
        } else {
            0.0
        };
        Some(MeetingAudioLevels {
            microphone_rms,
            system_rms,
            system_enabled: self.system_enabled,
            // Native capture does not observe logical, device, or OS mute state.
            microphone_muted: None,
            system_muted: None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::MeetingLevels;

    #[test]
    fn rms_windows_survive_arbitrary_callback_chunking() {
        let mut levels = MeetingLevels::new(false);
        assert!(levels.push_microphone(&[0.5], 20.0).is_empty());
        let complete = levels.push_microphone(&[0.5, -1.0, 1.0], 20.0);
        assert_eq!(
            complete
                .iter()
                .map(|level| level.microphone_rms)
                .collect::<Vec<_>>(),
            vec![0.5, 1.0]
        );
    }

    #[test]
    fn silence_is_a_zero_rms_value_with_unknown_mute_state() {
        let mut levels = MeetingLevels::new(false);
        let complete = levels.push_microphone(&[0.0; 4], 40.0);
        assert_eq!(complete.len(), 1);
        assert_eq!(complete[0].microphone_rms, 0.0);
        assert_eq!(complete[0].system_rms, 0.0);
        assert!(!complete[0].system_enabled);
        assert_eq!(complete[0].microphone_muted, None);
        assert_eq!(complete[0].system_muted, None);
    }

    #[test]
    fn non_finite_samples_are_skipped_and_finite_samples_are_bounded() {
        let mut levels = MeetingLevels::new(false);
        let complete = levels.push_microphone(&[f32::NAN, 0.5, f32::INFINITY, -0.5], 20.0);
        assert_eq!(complete.len(), 1);
        assert_eq!(complete[0].microphone_rms, 0.5);
        let complete = levels.push_microphone(&[2.0, -2.0], 20.0);
        assert_eq!(complete[0].microphone_rms, 1.0);
    }

    #[test]
    fn invalid_rates_reset_partial_windows_and_emit_nothing() {
        let mut levels = MeetingLevels::new(false);
        assert!(levels.push_microphone(&[0.5], 20.0).is_empty());
        for invalid in [0.0, -1.0, f64::NAN, f64::INFINITY, 20.5, 384_010.0] {
            assert!(levels.push_microphone(&[1.0, 1.0], invalid).is_empty());
        }
        let complete = levels.push_microphone(&[1.0, 1.0], 20.0);
        assert_eq!(complete.len(), 1);
        assert_eq!(complete[0].microphone_rms, 1.0);
    }

    #[test]
    fn microphone_and_system_are_reported_as_separate_rms_channels() {
        let mut levels = MeetingLevels::new(true);
        assert!(levels.push_microphone(&[0.25, 0.25], 20.0).is_empty());
        let complete = levels.push_system(&[-0.5, 0.5], 20.0);
        assert_eq!(complete.len(), 1);
        assert_eq!(complete[0].microphone_rms, 0.25);
        assert_eq!(complete[0].system_rms, 0.5);
        assert!(complete[0].system_enabled);
        assert_eq!(complete[0].microphone_muted, None);
        assert_eq!(complete[0].system_muted, None);
    }
}
