import type { CSSProperties, ReactNode } from "react";
import { IconAlertCircle, IconLoader2, IconPlayerStop, IconX } from "@tabler/icons-react";

export type VoicePillPhase =
  | "disabled"
  | "ready"
  | "starting"
  | "recording"
  | "transcribing"
  | "inserting"
  | "error";
export type VoicePillActionUrls = { cancel: string; finish: string };
export type VoicePillProps = {
  phase: VoicePillPhase;
  level?: number;
  locked?: boolean;
  actionUrls?: VoicePillActionUrls;
};
const labels: Record<VoicePillPhase, string> = {
  disabled: "Dictation paused",
  ready: "Ready to dictate",
  starting: "Preparing microphone",
  recording: "Recording voice",
  transcribing: "Transcribing voice",
  inserting: "Inserting text",
  error: "Dictation failed. Hold your shortcut to retry",
};
/**
 * Waveform bars and their center-bulge profile, taken from the original status
 * indicator: ten bars (`Array(10)`), `heightScale = max(0, 1 - |4.5-i|^2/48)` and
 * a stagger of `0.1s` out from the centre pair.
 */
export const voicePillWaveBars = Array.from({ length: 10 }, (_, index) => {
  const distance = Math.abs(4.5 - index);
  return {
    id: `bar-${index}`,
    heightScale: Math.max(0, 1 - (distance * distance) / 48),
    delaySeconds: index < 5 ? 0.1 * index : 0.1 * (index - 10),
  };
});
export const voicePillStyle = `
html,body{margin:0;background:transparent;color:#fff;font:12px -apple-system,BlinkMacSystemFont,sans-serif}
.voice-pill-stage{position:relative;display:flex;align-items:flex-end;justify-content:center;width:100%;height:100%;min-height:300px;box-sizing:border-box;padding-bottom:6px}
.voice-pill{box-sizing:border-box;display:flex;align-items:center;justify-content:center;gap:4px;width:73px;height:30px;border:1px solid #30302f;border-radius:22.5px;background:#000;color:#fff}
.voice-pill--ready{width:40px;height:8px;border-radius:6px;border-color:#ffffff80;background:#00000080}
.voice-pill--locked{width:102.5px}.voice-pill--transcribing{width:98px;padding:6px 12px}.voice-pill--error{width:91px;padding:6px;gap:2px;border:1.5px solid #ee6a6a;color:#ffaca5}
.voice-pill svg{width:16px;height:16px;flex:none}.voice-pill__spin{animation:voice-pill-spin 1s linear infinite}
.voice-pill__control{box-sizing:border-box;display:flex;align-items:center;justify-content:center;width:18px;height:18px;flex:none;border:0;border-radius:20px;background:var(--neutral-500,#4d4a42);color:#fff;text-decoration:none;transition:background .1s cubic-bezier(.05,.6,.4,.95)}
.voice-pill__control--cancel:hover{background:var(--neutral-600,#30302f)}
.voice-pill__control--finish{border-radius:30px;background:#f36a6a}.voice-pill__control--finish:hover{background:#da5050}
.voice-pill__control svg{width:12px;height:12px}
.voice-pill__wave{display:flex;gap:2px;height:18px;padding:8px 4px;box-sizing:border-box;align-items:center}
.voice-pill__wave i{display:block;width:2px;min-height:2px;height:2px;transform:scaleY(calc(var(--audio-scale, 1) * var(--bar-height-scale, 1)));border-radius:.5px;background:#fff;animation:voice-pill-wave 1s infinite ease-in-out}
.voice-pill__sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.voice-pill__error{position:absolute;bottom:48px;max-width:290px;padding:12px 16px;border:1px solid #414141;border-radius:12px;background:#202020;text-align:center;color:#fff;line-height:1.5}
.voice-pill__error strong{display:block;margin-bottom:4px;font-weight:550}.voice-pill__error span{color:#d2d2d2}
@keyframes voice-pill-spin{to{transform:rotate(360deg)}}
@keyframes voice-pill-wave{0%,100%{transform:scaleY(calc(var(--audio-scale, 1) * var(--bar-height-scale, 1)))}20%{transform:scaleY(calc(var(--audio-scale, 1) * var(--bar-height-scale, 1) * 1.2))}40%{transform:scaleY(calc(var(--audio-scale, 1) * var(--bar-height-scale, 1) * 1.5))}80%{transform:scaleY(calc(var(--audio-scale, 1) * var(--bar-height-scale, 1) * 1.1))}90%{transform:scaleY(calc(var(--audio-scale, 1) * var(--bar-height-scale, 1) * 1.3))}}
@media(prefers-reduced-motion:reduce){.voice-pill__spin{animation:none}.voice-pill__wave i{transition:none}}
`;

const actionLabels = { cancel: "Cancel", finish: "Finish and paste" } as const;
/**
 * Hands-free action control. With `url` it is an anchor (main supplies and validates the URL);
 * without one it is the same static glyph span so renderer previews stay inert. No script needed.
 */
/* eslint-disable t3code/no-native-title-tooltip -- scriptless static pill markup cannot mount the React tooltip component; title mirrors the source tooltip. */
function VoicePillControl({
  action,
  url,
}: {
  action: "cancel" | "finish";
  url?: string | undefined;
}) {
  const label = actionLabels[action];
  const glyph =
    action === "cancel" ? <IconX aria-hidden="true" /> : <IconPlayerStop aria-hidden="true" />;
  const className = `voice-pill__control voice-pill__control--${action}`;
  if (url)
    return (
      <a
        className={className}
        href={url}
        title={label}
        aria-label={label}
        data-voice-action={action}
        draggable={false}
      >
        {glyph}
      </a>
    );
  return (
    <span className={className} title={label} aria-label={label} data-voice-action={action}>
      {glyph}
    </span>
  );
}
/* eslint-enable t3code/no-native-title-tooltip */

/** Shared by the desktop window document and renderer previews. No capture or focus actions. */
export function VoicePill({ phase, level = 0, locked = false, actionUrls }: VoicePillProps) {
  if (phase === "disabled") return null;
  const measured = Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0;
  const listening = phase === "recording";
  return (
    <>
      <style>{voicePillStyle}</style>
      <div className="voice-pill-stage">
        {phase === "error" && (
          <div className="voice-pill__error">
            <strong>Couldn’t finish dictation</strong>
            <span>Hold your shortcut to retry.</span>
          </div>
        )}
        <div
          role="status"
          aria-label={listening && locked ? "Recording hands-free" : labels[phase]}
          className={`voice-pill voice-pill--${phase}${listening && locked ? " voice-pill--locked" : ""}`}
        >
          <span className="voice-pill__sr">{labels[phase]}</span>
          {listening && (
            <>
              {locked && <VoicePillControl action="cancel" url={actionUrls?.cancel} />}
              <div
                className="voice-pill__wave"
                aria-hidden="true"
                style={{ "--audio-scale": Math.max(1, 5 * measured) } as CSSProperties}
              >
                {voicePillWaveBars.map(({ id, heightScale, delaySeconds }) => (
                  <i
                    key={id}
                    style={
                      {
                        "--bar-height-scale": heightScale,
                        animationDelay: `${delaySeconds}s`,
                      } as CSSProperties
                    }
                  />
                ))}
              </div>
              {locked && <VoicePillControl action="finish" url={actionUrls?.finish} />}
              <progress
                className="voice-pill__sr"
                aria-label="Microphone level"
                max={1}
                value={measured}
              />
            </>
          )}
          {["starting", "transcribing", "inserting"].includes(phase) && (
            <IconLoader2 className="voice-pill__spin" aria-hidden="true" />
          )}
          {phase === "error" && (
            <>
              <IconAlertCircle aria-hidden="true" />
              <span>Retry</span>
            </>
          )}
        </div>
      </div>
    </>
  );
}

/** Main-process adapter supplies React DOM's static renderer; no renderer scripts or resources. */
export function createVoicePillDocument(render: (node: ReactNode) => string) {
  return (state: VoicePillProps): string =>
    `<!doctype html>${render(
      <html>
        <head>
          <meta charSet="utf-8" />
          <meta
            httpEquiv="Content-Security-Policy"
            content="default-src 'none'; style-src 'unsafe-inline'"
          />
          <title>Voice status</title>
        </head>
        <body>
          <VoicePill {...state} />
        </body>
      </html>,
    )}`;
}
