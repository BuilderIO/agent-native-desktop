import { expect, it } from "vite-plus/test";
import { renderToStaticMarkup } from "react-dom/server";
import { createVoicePillDocument } from "@agent-native/shell/voice/pill";

// The exact wiring DesktopNative uses for createStatusOverlay({ renderVoiceDocument }).
const render = createVoicePillDocument(renderToStaticMarkup);

it("renders the listening dictation pill for the status overlay", () => {
  const html = render({ phase: "recording", locked: false, level: 0 });
  expect(html).toContain('class="voice-pill voice-pill--recording"');
  expect(html).toContain("voice-pill__wave");
  expect(html).toContain("Recording voice");
  expect(html).toContain("Content-Security-Policy");
  expect(html).toContain("style-src");
});

it("renders the hands-free, idle, processing and error states", () => {
  expect(render({ phase: "recording", locked: true, level: 0 })).toContain("voice-pill--locked");
  expect(render({ phase: "ready", locked: false, level: 0 })).toContain("voice-pill--ready");
  expect(render({ phase: "transcribing", locked: false, level: 0 })).toContain(
    "voice-pill--transcribing",
  );
  expect(render({ phase: "error", locked: false, level: 0 })).toContain("Retry");
});
