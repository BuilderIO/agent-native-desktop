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

const actionUrls = { cancel: "agent-native-voice:cancel", finish: "agent-native-voice:finish" };

it("links the hands-free controls to distinct supplied action urls", () => {
  const html = render({ phase: "recording", locked: true, level: 0, actionUrls });
  expect(html).toContain(`href="${actionUrls.cancel}"`);
  expect(html).toContain(`href="${actionUrls.finish}"`);
  expect(html).toContain('data-voice-action="cancel"');
  expect(html).toContain('data-voice-action="finish"');
  expect(html).toContain('title="Cancel"');
  expect(html).toContain('aria-label="Cancel"');
  expect(html).toContain('title="Finish and paste"');
  expect(html).toContain('aria-label="Finish and paste"');
  expect(html).not.toContain("paste-last");
});

it("renders static preview controls without urls and without anchors", () => {
  const html = render({ phase: "recording", locked: true, level: 0 });
  expect(html).not.toContain("<a ");
  expect(html).toContain('data-voice-action="cancel"');
  expect(html).toContain('data-voice-action="finish"');
  expect(html).toContain("Finish and paste");
});

it("omits the controls outside hands-free recording", () => {
  const states = [
    { phase: "recording", locked: false, level: 0 },
    { phase: "ready", locked: true, level: 0 },
    { phase: "starting", locked: true, level: 0 },
    { phase: "transcribing", locked: true, level: 0 },
    { phase: "inserting", locked: true, level: 0 },
    { phase: "error", locked: true, level: 0 },
  ] as const;
  for (const state of states) {
    const html = render({ ...state, actionUrls });
    expect(html).not.toContain("<a ");
    expect(html).not.toContain("data-voice-action");
  }
});

it("keeps the content security policy script-free", () => {
  const html = render({ phase: "recording", locked: true, level: 0, actionUrls });
  expect(html).toContain("default-src &#x27;none&#x27;");
  expect(html).not.toContain("script-src");
  expect(html).not.toContain("<script");
});

it("escapes action urls in the markup", () => {
  const html = render({
    phase: "recording",
    locked: true,
    level: 0,
    actionUrls: { cancel: 'x"&<y', finish: "agent-native-voice:finish" },
  });
  expect(html).toContain("x&quot;&amp;&lt;y");
  expect(html).not.toContain('x"&<y');
});
