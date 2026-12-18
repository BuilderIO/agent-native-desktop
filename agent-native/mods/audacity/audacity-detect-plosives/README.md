# Detect plosives (Audacity)

Label the pops and thumps in a voice recording so you can fix each one.

## How it works

When enabled in Agent-Native Desktop's isolated Audacity profile:

1. Installs `Library/Application Support/Audacity/Audacity4/Plug-Ins/agent-native-detect-plosives.ny` inside the private Store profile.
2. Adds **Analyze > Nyquist > Agent Native > Detect plosives**. It labels every burst below about 70 Hz that is louder than the voice above 150 Hz, so a loud deep voice is not labeled. Your audio is never changed.

## Undo

Undo in Audacity removes the new label track. Turn **Detect plosives** off in the Store to remove the plug-in file; projects, other plug-ins and other mods stay untouched.
