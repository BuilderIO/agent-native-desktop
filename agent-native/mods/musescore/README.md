# MuseScore Studio

The Store targets the standalone [MuseScore Studio 4.7.8 release](https://github.com/musescore/MuseScore/releases/tag/v4.7.8) and its [GPLv3 source](https://github.com/musescore/MuseScore/tree/f40e076428f6d549a05bb20cba7ac155c449a057). It downloads only the upstream disk image. The integration supplies no sounds, plug-ins, scores or MuseHub installer. The Store checks the download digest, bundle and Developer ID, deep signature and Gatekeeper assessment. [Installomator](https://github.com/Installomator/Installomator/blob/main/fragments/labels/musescore.sh) provides the expected team ID.

## Startup

**New score on launch** selects the [new score wizard](https://github.com/musescore/MuseScore/blob/v4.7.8/src/appshell/internal/startupscenario.cpp) for that launch. Crash recovery still takes priority. Turn it off to follow the startup preference. The editable file is `startup.json`. Use `{}` for the app default, `{"session":"start-empty"}` for Home or `{"session":"start-with-new"}` for the wizard. Quit and reopen from the Store after changing it. Undo restores that file alone.

The Store launches its own bundle with a dedicated home and temporary directory. It never adopts a copy in Applications. The [macOS build](https://github.com/musescore/MuseScore/blob/v4.7.8/src/framework/global/settings.cpp) uses native Qt settings. There is no profile switch. Direct launches outside the Store may use the regular home. The app can still access macOS permissions, devices and system plug-ins. Removing the app preserves the profile, including scores and recovery data.

## Verification

Run `node --test agent-native/mods/musescore/verify-music.ts` from the repo root on an Apple silicon Mac. The shared verifier downloads and checks both installers in temporary roots. It verifies arm64, the signed bundles, mod application and removal, and preservation of synthetic music files. It refuses to spawn either app. The release pins come from metadata. Before enabling the listing, separately confirm the actual artifact and native profile behavior in a disposable environment. Normal GUI startup can scan audio plug-ins or initialize devices.
