import { useEffect, useRef, useState } from "react";
import { SettingsActionButton, SettingsKeycap } from "./settings-ui.tsx";
export function compactShortcutLabel(shortcut: string, isMac: boolean): string {
  const glyphs: Record<string, string> = { Cmd: "⌘", Ctrl: "⌃", Alt: "⌥", Shift: "⇧" };
  const tokens = shortcut
    .split("+")
    .map((token) => token.trim())
    .filter(Boolean);
  return isMac ? tokens.map((token) => glyphs[token] ?? token).join("") : tokens.join(" ");
}
function formatShortcutKey(key: string): string {
  if (key === " ") return "Space";
  if (key.length === 1) return key.toUpperCase();
  const aliases: Record<string, string> = {
    ArrowDown: "ArrowDown",
    ArrowLeft: "ArrowLeft",
    ArrowRight: "ArrowRight",
    ArrowUp: "ArrowUp",
    Escape: "Escape",
    " ": "Space",
  };
  return aliases[key] ?? key;
}

function shortcutFromKeyboardEvent(event: React.KeyboardEvent): string | null {
  const modifierKeys = new Set(["Alt", "Control", "Meta", "Shift", "Fn"]);
  if (modifierKeys.has(event.key)) return null;

  const parts: string[] = [];
  if (event.metaKey) parts.push("Cmd");
  if (event.ctrlKey) parts.push("Ctrl");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  if (!parts.length) return null;

  return [...parts, formatShortcutKey(event.key)].join("+");
}

function hasShortcutModifier(event: React.KeyboardEvent): boolean {
  return event.metaKey || event.ctrlKey || event.altKey || event.shiftKey;
}

export function ShortcutRecorder({
  value,
  placeholder,
  onChange,
  isMac,
}: {
  value: string;
  placeholder: string;
  onChange: (value: string) => Promise<void>;
  isMac: boolean;
}) {
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const savedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    };
  }, []);

  function flashSaved() {
    setSaved(true);
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    savedTimerRef.current = window.setTimeout(() => {
      savedTimerRef.current = null;
      setSaved(false);
    }, 1600);
  }

  async function save(value: string) {
    try {
      await onChange(value);
      setError(null);
      if (value) flashSaved();
      else setSaved(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save shortcut.");
    }
  }

  return (
    <div className="flex flex-wrap items-center justify-end gap-1.5">
      <SettingsKeycap
        ref={buttonRef}
        active={recording}
        onClick={(event) => {
          if (recording) {
            event.preventDefault();
            return;
          }
          setError(null);
          setSaved(false);
          setRecording(true);
          requestAnimationFrame(() => buttonRef.current?.focus());
        }}
        onBlur={() => setRecording(false)}
        onKeyDown={(event) => {
          if (!recording) return;
          event.preventDefault();
          event.stopPropagation();
          if (event.key === "Escape") {
            setRecording(false);
            setError(null);
            return;
          }
          if (event.key === "Backspace" || event.key === "Delete") {
            void save("");
            setRecording(false);
            return;
          }
          const next = shortcutFromKeyboardEvent(event);
          if (!next) {
            setError(
              event.key === " " && !hasShortcutModifier(event)
                ? "Space needs Cmd, Ctrl, Option, or Shift so it doesn't hijack typing."
                : "Use at least one modifier plus a key.",
            );
            return;
          }
          void save(next);
          setRecording(false);
        }}
        onKeyUp={(event) => {
          if (!recording) return;
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        {recording ? "Press shortcut…" : value ? compactShortcutLabel(value, isMac) : placeholder}
      </SettingsKeycap>
      {value ? (
        <SettingsActionButton
          emphasis="quiet"
          onClick={() => {
            void save("");
          }}
        >
          Clear
        </SettingsActionButton>
      ) : null}
      {error ? <p className="w-full text-right text-xs text-destructive">{error}</p> : null}
      {saved && !error ? (
        <p className="w-full text-right text-xs text-success" aria-live="polite">
          Saved
        </p>
      ) : null}
    </div>
  );
}
