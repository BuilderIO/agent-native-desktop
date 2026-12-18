# Audacity

The Store uses the upstream [Audacity 4.0.2 Apple silicon release](https://github.com/audacity/audacity/releases/tag/Audacity-4.0.2) for macOS 13 or newer. [Source and licensing](https://github.com/audacity/audacity/blob/7472497768314bcd4c641ef6dc91e366d92b2fcc/LICENSE.txt) cover GPLv3 and component notices. [source.json](source.json) records the source revision, GitHub release checksum, size and expected Developer ID from Installomator. The installer preserves quarantine and requires a matching digest, exact app identity and version, a valid deep signature and Gatekeeper acceptance. It leaves the signed editor unchanged.

## Using the Store copy

- **New project on launch** requests [Audacity’s blank project startup mode](https://github.com/audacity/audacity/blob/Audacity-4.0.2/src/appshell/internal/startupscenario.cpp). First launch and session recovery have their own flows.
- **Larger controls** applies Qt display scaling. Edit `scale.json` to choose 110, 125 or 150 percent. Undo restores the previous number.

Both start off. Quit and reopen from the Store to apply or reverse a change. The toggles affect only that process. Work in the Store profile’s Documents or Music folders. Removal keeps the profile, projects, recovery files and chosen scale.

The launcher [disables forwarding to a personal instance](https://github.com/audacity/audacity/blob/Audacity-4.0.2/src/app/main.cpp), routes crash dumps to private temporary storage, and supplies no file or upload URL. The macOS sandbox limits user file access to the private home, limits executable mappings to system libraries and the verified bundle, and blocks the Audio Component Registrar, shared user preferences and outbound IP connections. External plug-ins, files outside the profile and cloud features are unavailable. Native preferences that rely on shared macOS defaults may reset. macOS permission decisions can still be shared by bundle ID. Launching the bundle from Finder would omit the Store’s restrictions.

## Verification

After runtime work is authorized, run `node agent-native/mods/audacity/verify-audio.ts audacity` on Apple silicon. The verifier checks the sandbox with a local shell in a disposable fixture, then installs the pinned release into a temporary directory, checks its identity and architecture, exercises the mod settings and confirms removal retains work. It never starts Audacity. Graphical startup, plug-in discovery, preference persistence and audio behavior require separate checks before enabling the Store entry.
