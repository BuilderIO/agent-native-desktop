# Local voice helper

Build against separately obtained transcribe.cpp revision `5700f127e38dd53c4735ea23ef743b4b538eacd4`, not vendored here:

```
cmake -S agent-native/native/dictation/local-helper -B /tmp/local-voice-build -DTRANSCRIBE_SOURCE_DIR=/path/to/transcribe.cpp -DCMAKE_BUILD_TYPE=Release
cmake --build /tmp/local-voice-build --target local-voice-helper -j 4
```

Launch `local-voice-helper /path/to/model.gguf [/path/to/silero-vad.gguf]`; after model load it writes `{"event":"ready","backend":"MTL0","vad":true}` (backend and VAD value vary). Send one UTF-8 JSON object per line, `{"id":"unique-id","audioPath":"/absolute/path.wav","language":"en"}`. It returns `{"id":"unique-id","text":"..."}` or `{"id":"unique-id","error":"INVALID_AUDIO|TRANSCRIPTION_FAILED"}`. Invalid protocol gives `{"event":"error","code":"INVALID_REQUEST"}`; model load failure gives `MODEL_LOAD_FAILED` and exits. Input lines are limited to 16 KiB, IDs to 128 characters, paths to 4096; audio must be nonempty WAV at 8–192 kHz with 1–8 channels, at most 10 minutes, 64 MiB encoded and 16,777,216 decoded floats; paths must be absolute and contain no NUL; nonfinite samples are rejected; AVAudioConverter resamples to 16 kHz after mono downmix. Requests are sequential. `language` is an optional BCP 47 style hint (default `en`); unsupported language families produce `UNSUPPORTED_LANGUAGE`, malformed hints `INVALID_LANGUAGE`. Matching uses the requested primary language and maps to the closest advertised locale. Some multilingual models ignore the hint and auto-detect; it is not a guaranteed output language. When supplied, the Silero model uses threshold 0.5 and minimum speech 100 ms; a clip with no speech segments returns empty text and a VAD failure returns `VAD_FAILED`. Loading failure is `VAD_LOAD_FAILED` and exits. Omitting it disables VAD. The helper never sends audio paths in protocol errors. Host owns temporary audio cleanup, timeout/abort process termination, stderr handling, and idle shutdown. EOF closes the model. This helper emits final text only, not streaming partials.

transcribe.cpp is MIT licensed; retain its license and third-party notices in distributions. Model weights carry their own licenses and notices, independent of the runtime. Do not log protocol contents; transcripts and paths are private.
