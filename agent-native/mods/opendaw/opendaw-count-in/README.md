# Compact count-in

Set a count-in length in the metronome menu. Start recording on an armed instrument track with R. The beats appear in a small dial below the transport. Shift+R still skips the count-in.

## Source and undo

This mod changes the existing `CountIn.tsx` and `CountIn.sass` in `packages/app/studio/src/ui/header/`. The studio still owns the timing and removes the dial when the count-in ends or you cancel. Turning the mod off restores the large centered dial. Projects and recording preferences are unchanged.

The artwork illustrates the dial. The source changes use the same AGPL-3.0-or-later terms as openDAW.
