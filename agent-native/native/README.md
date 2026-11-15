# macOS native resources

Local desktop packages use ad-hoc signing by default. Unattended builds must not use a real signing identity or inherited signing credentials.

The native resource build requires `AGENT_NATIVE_VOICE_RUNTIME_SOURCE` pointing to a clean runtime checkout at revision `5700f127e38dd53c4735ea23ef743b4b538eacd4`. The build checks the revision and working tree before and after compiling the local speech helper. It stages the executable and its license notices into the application resources; missing files fail packaging. Models are downloaded separately only when the user enables local transcription.

```sh
AGENT_NATIVE_VOICE_RUNTIME_SOURCE=/path/to/pinned/runtime \
  node scripts/build-desktop-artifact.ts --platform mac --target dir --arch arm64
```

Authenticated workspace and account scope come from the desktop-owned hosted session. Opening native settings does not start capture or warm/download models. Meeting detection stays disabled until explicitly enabled and requires existing system grants; it does not request permissions automatically.
