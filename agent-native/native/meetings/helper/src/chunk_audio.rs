use std::fs::{self, File, OpenOptions};
use std::io::BufWriter;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

const INPUT_RATE: u64 = 48_000;
pub(crate) const SAMPLES_PER_MS: u64 = 16;
const OUTPUT_RATE: u64 = SAMPLES_PER_MS * 1_000;
pub(crate) const FIRST_CHUNK_SAMPLES: u64 = OUTPUT_RATE * 10;
pub(crate) const CHUNK_SAMPLES: u64 = OUTPUT_RATE * 60;

pub(crate) fn pcm_spec() -> hound::WavSpec {
    hound::WavSpec {
        channels: 1,
        sample_rate: OUTPUT_RATE as u32,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    }
}

#[derive(Default)]
pub(crate) struct PcmConverter {
    input_samples: u64,
}

impl PcmConverter {
    pub(crate) fn convert(&mut self, sample: f32) -> Option<i16> {
        let take = self.input_samples % (INPUT_RATE / OUTPUT_RATE) == 0;
        self.input_samples += 1;
        take.then(|| (sample.clamp(-1.0, 1.0) * i16::MAX as f32).round() as i16)
    }
}

pub(crate) struct ChunkSink {
    directory: PathBuf,
    source: &'static str,
    writer: Option<hound::WavWriter<BufWriter<File>>>,
    seq: u64,
    samples: u64,
    converter: PcmConverter,
    chunk_samples: u64,
    next_chunk_samples: u64,
    error: Option<String>,
}

impl ChunkSink {
    pub(crate) fn new(directory: &Path, source: &'static str) -> Self {
        Self {
            directory: directory.to_owned(),
            source,
            writer: None,
            seq: 0,
            samples: 0,
            converter: PcmConverter::default(),
            chunk_samples: FIRST_CHUNK_SAMPLES,
            next_chunk_samples: CHUNK_SAMPLES,
            error: None,
        }
    }

    fn part_path(&self) -> PathBuf {
        self.directory
            .join(format!("{}-{}.part", self.source, self.seq))
    }

    fn open(&mut self) -> Result<(), String> {
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(self.part_path())
            .map_err(|error| format!("cannot create audio chunk: {error}"))?;
        self.writer = Some(
            hound::WavWriter::new(BufWriter::new(file), pcm_spec()).map_err(|e| e.to_string())?,
        );
        Ok(())
    }

    fn close(&mut self) -> Result<(), String> {
        let writer = self.writer.take().ok_or("audio chunk is not open")?;
        writer
            .finalize()
            .map_err(|error| format!("audio chunk finalization failed: {error}"))?;
        let final_path = self
            .directory
            .join(format!("{}-{}-{}.wav", self.source, self.seq, self.samples));
        fs::rename(self.part_path(), final_path)
            .map_err(|error| format!("audio chunk rename failed: {error}"))?;
        self.seq += 1;
        self.samples = 0;
        self.chunk_samples = self.next_chunk_samples;
        Ok(())
    }

    fn write(&mut self, samples: &[f32]) -> Result<(), String> {
        for &sample in samples {
            let Some(value) = self.converter.convert(sample) else {
                continue;
            };
            if self.writer.is_none() {
                self.open()?;
            }
            self.writer
                .as_mut()
                .ok_or("audio chunk is not open")?
                .write_sample(value)
                .map_err(|e| format!("audio chunk write failed: {e}"))?;
            self.samples += 1;
            if self.samples == self.chunk_samples {
                self.close()?;
            }
        }
        if let Some(writer) = &mut self.writer {
            writer
                .flush()
                .map_err(|error| format!("audio chunk checkpoint failed: {error}"))?;
        }
        Ok(())
    }

    pub(crate) fn push(&mut self, samples: &[f32]) {
        if self.error.is_none() {
            if let Err(error) = self.write(samples) {
                self.error = Some(error);
            }
        }
    }

    pub(crate) fn written_samples(&self) -> u64 {
        if self.seq == 0 {
            self.samples
        } else {
            FIRST_CHUNK_SAMPLES + (self.seq - 1) * CHUNK_SAMPLES + self.samples
        }
    }

    pub(crate) fn finish(&mut self) -> Result<(), String> {
        if let Some(error) = self.error.take() {
            return Err(error);
        }
        if self.writer.is_some() {
            self.close()?;
        }
        if self.seq == 0 {
            return Err("audio source produced no samples".into());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chunks_preserve_sample_order_across_arbitrary_callbacks() {
        let directory = std::env::temp_dir().join(format!("meeting-chunks-{}", std::process::id()));
        fs::create_dir(&directory).unwrap();
        let mut sink = ChunkSink::new(&directory, "microphone");
        sink.chunk_samples = 4;
        sink.next_chunk_samples = 4;
        let input: Vec<f32> = (0..31).map(|n| n as f32 / 100.0).collect();
        for packet in input.chunks(7) {
            sink.push(packet);
        }
        let checkpoint = hound::WavReader::open(directory.join("microphone-2.part")).unwrap();
        assert_eq!(checkpoint.duration(), 3);
        drop(checkpoint);
        sink.finish().unwrap();
        let mut actual = Vec::new();
        for (seq, count) in [(0, 4), (1, 4), (2, 3)] {
            let file = directory.join(format!("microphone-{seq}-{count}.wav"));
            let mut wav = hound::WavReader::open(file).unwrap();
            assert_eq!(wav.spec().sample_rate, 16_000);
            actual.extend(wav.samples::<i16>().collect::<Result<Vec<_>, _>>().unwrap());
        }
        let expected: Vec<i16> = input
            .iter()
            .step_by(3)
            .map(|v| (v * i16::MAX as f32).round() as i16)
            .collect();
        assert_eq!(actual, expected);
        assert_eq!(fs::read_dir(&directory).unwrap().count(), 3);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn default_chunks_finalize_ten_seconds_then_sixty_and_preserve_sample_order() {
        let directory =
            std::env::temp_dir().join(format!("meeting-default-chunks-{}", std::process::id()));
        fs::create_dir(&directory).unwrap();
        let mut sink = ChunkSink::new(&directory, "microphone");
        let input: Vec<f32> = (0..(48_000 * 73))
            .map(|sample| sample as f32 / (48_000 * 73) as f32)
            .collect();
        for packet in input.chunks(37_013) {
            sink.push(packet);
        }

        let completed_path = directory.join("microphone-0-160000.wav");
        assert!(
            completed_path.is_file(),
            "ten-second chunk should be uploadable before stop"
        );
        assert!(directory.join("microphone-1-960000.wav").is_file());
        let partial_path = directory.join("microphone-2.part");
        let partial = hound::WavReader::open(&partial_path).unwrap();
        assert_eq!(partial.duration(), 48_000);
        drop(partial);

        sink.finish().unwrap();
        let mut actual = Vec::new();
        for (seq, count) in [(0, 160_000), (1, 960_000), (2, 48_000)] {
            let file = directory.join(format!("microphone-{seq}-{count}.wav"));
            let mut wav = hound::WavReader::open(file).unwrap();
            assert_eq!(wav.spec().sample_rate, 16_000);
            actual.extend(wav.samples::<i16>().collect::<Result<Vec<_>, _>>().unwrap());
        }
        let expected: Vec<i16> = input
            .iter()
            .step_by(3)
            .map(|value| (value * i16::MAX as f32).round() as i16)
            .collect();
        assert_eq!(actual, expected);
        assert_eq!(fs::read_dir(&directory).unwrap().count(), 3);
        fs::remove_dir_all(directory).unwrap();
    }
}
