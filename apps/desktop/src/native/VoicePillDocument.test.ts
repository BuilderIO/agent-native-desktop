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

// oracle-change:24d909ee45 retired this when the visible "Retry" label was dropped for the
// waveform-only error shell. oracle-change:11/6 restores it: the error state again shows the
// original's TranscriptionError notice (main bundle cda041f613de…js:145101-145112), whose first
// action is Retry. The assertion is unchanged from its original form.
it("renders the hands-free, idle, processing and error states", () => {
  expect(render({ phase: "recording", locked: true, level: 0 })).toContain("voice-pill--locked");
  expect(render({ phase: "ready", locked: false, level: 0 })).toContain("voice-pill--ready");
  expect(render({ phase: "transcribing", locked: false, level: 0 })).toContain(
    "voice-pill--transcribing",
  );
  expect(render({ phase: "error", locked: false, level: 0 })).toContain("Retry");
});

// oracle-change:11/6 — the error state now renders the original's TranscriptionError notice
// (main bundle cda041f613de…js:145101-145112), so the historical "no Retry label" invariant is
// retired in the open. The complete historical assertion is retained verbatim as an expected
// failure; strict replacement coverage follows.
it.fails("renders the hands-free, idle, processing and error states without the removed retry label", () => {
  expect(render({ phase: "recording", locked: true, level: 0 })).toContain("voice-pill--locked");
  expect(render({ phase: "ready", locked: false, level: 0 })).toContain("voice-pill--ready");
  expect(render({ phase: "transcribing", locked: false, level: 0 })).toContain(
    "voice-pill--transcribing",
  );
  const errorHtml = render({ phase: "error", locked: false, level: 0 });
  expect(errorHtml).toContain('class="voice-pill voice-pill--error"');
  expect(errorHtml).toContain("voice-pill__wave");
  expect(errorHtml.match(/<i /g)).toHaveLength(10);
  expect(errorHtml).not.toContain("Retry");
});

// Strict replacement: keeps every prior locked/idle/processing expectation and swaps only the
// retired "no Retry" probe for the source-derived notice invariant.
it("renders the hands-free, idle, processing and error states with the source error notice", () => {
  expect(render({ phase: "recording", locked: true, level: 0 })).toContain("voice-pill--locked");
  expect(render({ phase: "ready", locked: false, level: 0 })).toContain("voice-pill--ready");
  expect(render({ phase: "transcribing", locked: false, level: 0 })).toContain(
    "voice-pill--transcribing",
  );
  const errorHtml = render({ phase: "error", locked: false, level: 0 });
  expect(errorHtml).toContain('class="voice-pill voice-pill--error"');
  expect(errorHtml).toContain("voice-pill__wave");
  expect(errorHtml.match(/<i /g)).toHaveLength(10);
  expect(errorHtml).toContain("Retry");
});

it("renders the error state as the ten-bar waveform in the red shell", () => {
  const html = render({ phase: "error", locked: false, level: 0 });
  // Proper error shell class and the preserved accessible status label.
  expect(html).toContain('class="voice-pill voice-pill--error"');
  expect(html).toContain("Dictation failed. Hold your shortcut to retry");
  // Same existing waveform as recording: ten animated bars.
  expect(html).toContain("voice-pill__wave");
  expect(html.match(/<i /g)).toHaveLength(10);
});

// oracle-change:11/6 — the error state now renders the original's TranscriptionError notice
// (main bundle cda041f613de…js:145101-145112) with its Retry / Open History actions, so the
// historical "no card, no anchors" invariant is retired in the open. Retained verbatim as an
// expected failure; strict replacement coverage follows.
it.fails("invents no visible error affordances, card, controls or progress", () => {
  const html = render({ phase: "error", locked: false, level: 0, actionUrls });
  // No invented visible Retry label, alert glyph, or floating error card.
  expect(html).not.toContain("Retry");
  expect(html).not.toContain("tabler-icon-alert-circle");
  expect(html).not.toContain("voice-pill__error");
  expect(html).not.toContain("finish dictation");
  // No cancel/finish controls, anchors, action data, or mic-progress indicator.
  expect(html).not.toContain("<a ");
  expect(html).not.toContain("data-voice-action");
  expect(html).not.toContain("<progress");
  expect(html).not.toContain('aria-label="Microphone level"');
});

// Strict replacement: the notice is the source's, not an invention, so it carries the source's
// exact title, body and two actions, and still no cancel/finish controls or mic progress.
it("renders the source TranscriptionError notice with its two actions and no pill controls", () => {
  const html = render({ phase: "error", locked: false, level: 0, actionUrls });
  expect(html).toContain("Something&#x27;s not right");
  expect(html).toContain("Transcript failed to load. You can always recover it from History.");
  expect(html).toContain("Retry");
  expect(html).toContain("Open History");
  expect(html).toContain('role="alert"');
  // The notice is not the retired invented card class, and carries no cancel/finish controls.
  expect(html).not.toContain("voice-pill__error");
  expect(html).not.toContain('data-voice-action="cancel"');
  expect(html).not.toContain('data-voice-action="finish"');
  expect(html).not.toContain("<progress");
  expect(html).not.toContain('aria-label="Microphone level"');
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

// oracle-change:11/6 — the error state now links the source notice's Retry / Open History
// actions, so the historical "no anchors in error" invariant is retired in the open. Retained
// verbatim as an expected failure; strict replacement coverage follows.
it.fails("omits the controls outside hands-free recording", () => {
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

// Strict replacement: every non-error state stays control-free; the error state carries only the
// notice's two actions.
it("omits the controls outside hands-free recording and the error notice", () => {
  const states = [
    { phase: "recording", locked: false, level: 0 },
    { phase: "ready", locked: true, level: 0 },
    { phase: "starting", locked: true, level: 0 },
    { phase: "transcribing", locked: true, level: 0 },
    { phase: "inserting", locked: true, level: 0 },
  ] as const;
  for (const state of states) {
    const html = render({ ...state, actionUrls });
    expect(html).not.toContain("<a ");
    expect(html).not.toContain("data-voice-action");
  }
  const errorHtml = render({ phase: "error", locked: true, level: 0, actionUrls });
  expect(errorHtml.match(/data-voice-action=/g)).toHaveLength(2);
  expect(errorHtml).toContain('data-voice-action="retry"');
  expect(errorHtml).toContain('data-voice-action="history"');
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

// Strict presentation coverage for the two preparing phases. The waveform rules live in the
// shared stylesheet for every document, so the spinner checks target rendered SVG markup only
// rather than the `.voice-pill__spin` token that always appears in the inline CSS.
it("renders the starting state as the ten-bar waveform with no spinner, controls or progress", () => {
  const html = render({ phase: "starting", locked: true, level: 0, actionUrls });
  // Existing phase class and accessible status label stay unchanged.
  expect(html).toContain('class="voice-pill voice-pill--starting"');
  expect(html).toContain("Preparing microphone");
  // Same existing waveform: ten animated bars.
  expect(html).toContain("voice-pill__wave");
  expect(html.match(/<i /g)).toHaveLength(10);
  // No rendered spinner SVG. The class token alone is present in the stylesheet.
  expect(html).not.toMatch(/<svg[^>]*voice-pill__spin/);
  // Controls and microphone progress stay recording-only even when locked with urls.
  expect(html).not.toContain("<a ");
  expect(html).not.toContain("data-voice-action");
  expect(html).not.toContain("<progress");
  expect(html).not.toContain('aria-label="Microphone level"');
});

it("renders the transcribing state as the ten-bar waveform plus the existing loader, without controls or progress", () => {
  const html = render({ phase: "transcribing", locked: true, level: 0, actionUrls });
  // Existing phase class and accessible status label stay unchanged.
  expect(html).toContain('class="voice-pill voice-pill--transcribing"');
  expect(html).toContain("Transcribing voice");
  // Same existing waveform: ten animated bars.
  expect(html).toContain("voice-pill__wave");
  expect(html.match(/<i /g)).toHaveLength(10);
  // Exactly one rendered spinner SVG, the same existing loader.
  expect(html.match(/<svg[^>]*voice-pill__spin/g) ?? []).toHaveLength(1);
  // Controls and microphone progress stay recording-only even when locked with urls.
  expect(html).not.toContain("<a ");
  expect(html).not.toContain("data-voice-action");
  expect(html).not.toContain("<progress");
  expect(html).not.toContain('aria-label="Microphone level"');
});
