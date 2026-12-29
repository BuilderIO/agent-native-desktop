import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { IconAlertTriangle, IconKeyboard, IconX } from "@tabler/icons-react";
import type { AppShortcutRow, AppShortcutsBridge } from "@t3tools/contracts/appShortcuts";

import { acceleratorFromKeyEvent } from "../appShortcuts";

/** Native key event shape accepted by the shared accelerator converter. */
export type RecorderKeyEvent = {
  readonly key: string;
  readonly code?: string;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly metaKey: boolean;
};

export type RecorderKeyDecision =
  | { readonly type: "ignore" }
  | { readonly type: "cancel" }
  | { readonly type: "commit"; readonly accelerator: string };

const MODIFIER_KEYS = new Set([
  "Alt",
  "AltGraph",
  "CapsLock",
  "Cmd",
  "Command",
  "Control",
  "Fn",
  "FnLock",
  "Hyper",
  "Meta",
  "NumLock",
  "Option",
  "OS",
  "ScrollLock",
  "Shift",
  "Super",
  "Symbol",
  "SymbolLock",
]);

/** True while only a modifier is held; such a key must never end a recording. */
export function isModifierOnlyKey(event: Pick<RecorderKeyEvent, "key">): boolean {
  return MODIFIER_KEYS.has(event.key);
}

/**
 * Pure recorder decision for one keydown. Escape cancels, a modifier alone keeps
 * recording, and anything the shared converter can turn into an accelerator commits.
 */
export function decideRecorderKey(
  event: RecorderKeyEvent,
  toAccelerator: (event: RecorderKeyEvent) => string | null = acceleratorFromKeyEvent,
): RecorderKeyDecision {
  if (event.key === "Escape") return { type: "cancel" };
  if (isModifierOnlyKey(event)) return { type: "ignore" };
  const accelerator = toAccelerator(event);
  return accelerator === null ? { type: "ignore" } : { type: "commit", accelerator };
}

const MODIFIER_SYMBOLS: Record<string, { readonly mac: string; readonly other: string }> = {
  commandorcontrol: { mac: "\u2318", other: "Ctrl" },
  cmdorctrl: { mac: "\u2318", other: "Ctrl" },
  command: { mac: "\u2318", other: "Meta" },
  cmd: { mac: "\u2318", other: "Meta" },
  super: { mac: "\u2318", other: "Meta" },
  meta: { mac: "\u2318", other: "Meta" },
  control: { mac: "\u2303", other: "Ctrl" },
  ctrl: { mac: "\u2303", other: "Ctrl" },
  alt: { mac: "\u2325", other: "Alt" },
  option: { mac: "\u2325", other: "Alt" },
  shift: { mac: "\u21e7", other: "Shift" },
};

function isMacPlatform(platform: string): boolean {
  const normalized = platform.toLowerCase();
  return normalized === "darwin" || normalized === "mac" || normalized.startsWith("mac");
}

/**
 * Friendly rendering of a canonical accelerator. The canonical string remains
 * the source of truth and is always exposed in the recorder's aria label.
 */
export function formatAcceleratorDisplay(accelerator: string | null, platform: string): string {
  if (accelerator === null || accelerator.length === 0) return "Not set";
  const mac = isMacPlatform(platform);
  const parts = accelerator
    .split("+")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  const rendered = parts.map((part) => {
    const symbol = MODIFIER_SYMBOLS[part.toLowerCase()];
    if (symbol !== undefined) return mac ? symbol.mac : symbol.other;
    return part.length === 1 ? part.toUpperCase() : part;
  });
  return mac ? rendered.join("") : rendered.join("+");
}

const STATUS_MESSAGES: Partial<Record<AppShortcutRow["status"], string>> = {
  conflict: "Conflicts with another app shortcut.",
  unavailable: "Registration unavailable on this platform.",
  invalid: "This shortcut is not supported.",
};

function rowMessage(row: AppShortcutRow): string | null {
  if (row.error !== null && row.error.length > 0) return row.error;
  return STATUS_MESSAGES[row.status] ?? null;
}

export type AppShortcutsSnapshot = {
  readonly status: "idle" | "loading" | "ready" | "error";
  readonly rows: readonly AppShortcutRow[];
  readonly error: string | null;
  readonly savingAppKey: string | null;
  readonly rowErrors: Readonly<Record<string, string>>;
};

const initialSnapshot: AppShortcutsSnapshot = {
  status: "idle",
  rows: [],
  error: null,
  savingAppKey: null,
  rowErrors: {},
};

function withoutKey(
  record: Readonly<Record<string, string>>,
  key: string,
): Readonly<Record<string, string>> {
  const { [key]: _removed, ...rest } = record;
  return rest;
}

/**
 * External store so an async refresh never disturbs the recorder's local state.
 * The component subscribes with useSyncExternalStore; the recorder keeps its own
 * per-row state, so refreshing rows cannot erase an in-progress recording.
 */
export function createAppShortcutsModel(bridge?: AppShortcutsBridge) {
  let snapshot: AppShortcutsSnapshot = initialSnapshot;
  const listeners = new Set<() => void>();
  let generation = 0;
  let refreshAfterUpdate = false;
  const publish = (next: AppShortcutsSnapshot) => {
    snapshot = next;
    listeners.forEach((listener) => listener());
  };
  const refresh = async () => {
    if (bridge === undefined) return;
    if (snapshot.savingAppKey !== null) {
      refreshAfterUpdate = true;
      return;
    }
    const current = ++generation;
    if (snapshot.status === "idle") publish({ ...snapshot, status: "loading" });
    try {
      const state = await bridge.getState();
      if (generation !== current) return;
      publish({ ...snapshot, status: "ready", rows: state.rows, error: null });
    } catch {
      if (generation !== current) return;
      publish({ ...snapshot, status: "error", error: "Could not load shortcuts. Try again." });
    }
  };
  const save = async (appKey: string, accelerator: string | null) => {
    if (bridge === undefined || snapshot.savingAppKey !== null) return;
    const previous = snapshot;
    const current = ++generation;
    publish({
      ...snapshot,
      savingAppKey: appKey,
      rowErrors: withoutKey(snapshot.rowErrors, appKey),
    });
    try {
      const state = await bridge.setBinding({ appKey, accelerator });
      if (generation === current) {
        publish({
          ...snapshot,
          status: "ready",
          rows: state.rows,
          savingAppKey: null,
          error: null,
        });
      }
    } catch {
      if (generation === current) {
        publish({
          ...previous,
          savingAppKey: null,
          rowErrors: {
            ...previous.rowErrors,
            [appKey]: "Could not save this shortcut. Try again.",
          },
        });
      }
    } finally {
      if (refreshAfterUpdate) {
        refreshAfterUpdate = false;
        await refresh();
      }
    }
  };
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Invalidate in-flight async work on unmount or bridge replacement. */
    dispose() {
      generation++;
    },
    refresh,
    save,
  };
}

function ShortcutRecorder({
  row,
  accelerator,
  disabled,
  onSave,
  bridge,
}: {
  readonly bridge: AppShortcutsBridge;
  readonly row: AppShortcutRow;
  readonly accelerator: string | null;
  readonly disabled: boolean;
  readonly onSave: (appKey: string, accelerator: string) => void;
}) {
  const [recording, setRecording] = useState(false);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const recordingGeneration = useRef(0);
  const arming = useRef(false);
  useEffect(
    () => () => {
      recordingGeneration.current++;
      void bridge.setRecording(false).catch(() => {});
    },
    [bridge],
  );
  const beginRecording = async () => {
    if (arming.current || recording) return;
    arming.current = true;
    const generation = ++recordingGeneration.current;
    try {
      await bridge.setRecording(true);
      if (
        generation === recordingGeneration.current &&
        document.activeElement === buttonRef.current
      )
        setRecording(true);
      else await bridge.setRecording(false);
    } catch {
      setRecording(false);
    } finally {
      arming.current = false;
    }
  };

  useEffect(() => {
    if (!recording) return;
    const button = buttonRef.current;
    if (button === null) return;
    let pending: { key: string; accelerator: string } | null = null;
    const onKeyDown = (event: KeyboardEvent) => {
      // Only the focused recorder sees this; suppress app-level handling while recording.
      event.preventDefault();
      event.stopPropagation();
      const decision = decideRecorderKey(event);
      if (decision.type === "cancel") {
        setRecording(false);
        return;
      }
      if (decision.type === "commit" && !pending)
        pending = { key: event.code || event.key, accelerator: decision.accelerator };
    };
    const onKeyUp = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (!pending || (event.code || event.key) !== pending.key) return;
      const accelerator = pending.accelerator;
      pending = null;
      setRecording(false);
      onSave(row.appKey, accelerator);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (button.contains(event.target as Node)) return;
      setRecording(false);
    };
    button.addEventListener("keydown", onKeyDown, true);
    button.addEventListener("keyup", onKeyUp, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      button.removeEventListener("keydown", onKeyDown, true);
      button.removeEventListener("keyup", onKeyUp, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      void bridge.setRecording(false).catch(() => {});
    };
  }, [recording, onSave, row.appKey, bridge]);

  const canonical = accelerator ?? "";
  return (
    <button
      ref={buttonRef}
      type="button"
      aria-label={`Shortcut for ${row.name}${canonical.length > 0 ? ` (${canonical})` : ""}`}
      aria-pressed={recording}
      data-canonical-accelerator={canonical}
      disabled={disabled}
      onClick={() => void beginRecording()}
      onBlur={() => {
        recordingGeneration.current++;
        setRecording(false);
        void bridge.setRecording(false).catch(() => {});
      }}
      className={`inline-flex h-7 cursor-pointer items-center rounded-(--control-radius) border px-2.5 text-xs font-medium shadow-xs/5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 ${
        recording
          ? "border-primary/40 bg-primary/10 text-primary"
          : "border-border/60 bg-background text-foreground hover:bg-accent/60"
      }`}
    >
      {recording ? "Press keys\u2026" : accelerator === null ? "Set shortcut" : "Change"}
    </button>
  );
}

function ShortcutRow({
  row,
  platform,
  saving,
  disabled,
  error,
  onSave,
  onClear,
  bridge,
}: {
  readonly bridge: AppShortcutsBridge;
  readonly row: AppShortcutRow;
  readonly platform: string;
  readonly saving: boolean;
  readonly disabled: boolean;
  readonly error: string | null;
  readonly onSave: (appKey: string, accelerator: string) => void;
  readonly onClear: (appKey: string) => void;
}) {
  const message = error ?? rowMessage(row);
  const clearDisabled = row.accelerator === null || disabled;
  const display = formatAcceleratorDisplay(row.accelerator, platform);
  return (
    <div data-slot="settings-row" className="px-3 py-3 sm:px-4">
      <div className="@container/shortcut-row">
        <div className="flex flex-col gap-3 @min-[34rem]/shortcut-row:grid @min-[34rem]/shortcut-row:grid-cols-[minmax(0,1fr)_auto] @min-[34rem]/shortcut-row:items-center">
          <div className="min-w-0 space-y-1">
            <h3 className="truncate text-sm font-medium text-foreground">{row.name}</h3>
            <p className="truncate text-xs text-muted-foreground">{row.workspaceName}</p>
            {message !== null && (
              <p
                className="flex items-start gap-1 text-xs text-destructive-foreground"
                role="alert"
              >
                <IconAlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <span>{message}</span>
              </p>
            )}
          </div>
          <div className="flex items-center gap-2 @min-[34rem]/shortcut-row:justify-end">
            <span
              role="status"
              className={
                row.accelerator !== null && !saving
                  ? "inline-flex h-7 items-center rounded-(--control-radius) border border-border/70 bg-muted/60 px-2 font-mono text-2xs font-medium text-foreground"
                  : "text-xs text-muted-foreground"
              }
            >
              {saving ? "Saving…" : display}
            </span>
            <ShortcutRecorder
              row={row}
              bridge={bridge}
              accelerator={row.accelerator}
              disabled={disabled}
              onSave={onSave}
            />
            <button
              type="button"
              aria-label={`Clear shortcut for ${row.name}`}
              disabled={clearDisabled}
              onClick={() => onClear(row.appKey)}
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-(--control-radius) border border-border/60 bg-background text-muted-foreground shadow-xs/5 transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
            >
              <IconX className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Render only in settings. Without a trusted bridge the section stays inert. */
export function AppShortcutsSettings({
  bridge,
  platform,
}: {
  readonly bridge: AppShortcutsBridge | undefined;
  /** Override only for tests; the running app reads the platform from the browser. */
  readonly platform?: string;
}) {
  const model = useMemo(() => createAppShortcutsModel(bridge), [bridge]);
  const state = useSyncExternalStore(model.subscribe, model.getSnapshot, model.getSnapshot);
  useEffect(() => {
    void model.refresh();
    const unsubscribe = bridge?.onChanged(() => {
      void model.refresh();
    });
    return () => {
      unsubscribe?.();
      model.dispose();
    };
  }, [bridge, model]);

  const resolvedPlatform =
    platform ?? (typeof navigator === "undefined" ? "" : (navigator.platform ?? ""));
  const onSave = useCallback(
    (appKey: string, accelerator: string) => void model.save(appKey, accelerator),
    [model],
  );
  const onClear = useCallback((appKey: string) => void model.save(appKey, null), [model]);

  return (
    <section aria-labelledby="app-shortcuts-title" className="space-y-2.5">
      <div className="flex min-h-7 items-center gap-2 px-3 sm:px-4">
        <h2
          id="app-shortcuts-title"
          className="flex min-h-7 items-center gap-2 text-base font-semibold text-foreground"
        >
          <IconKeyboard className="size-4 text-muted-foreground" aria-hidden="true" />
          Shortcuts
        </h2>
      </div>
      <p className="px-3 text-xs leading-normal text-muted-foreground sm:px-4">
        A shortcut toggles its app window: pressing the recorded combination shows the app when it
        is hidden and hides it when it is already frontmost.
      </p>
      <div className="rounded-xl border border-border/60 bg-card/40 shadow-xs/5">
        {bridge === undefined ? (
          <div data-slot="settings-row" className="px-3 py-3 sm:px-4">
            <p className="text-sm text-muted-foreground">
              App shortcuts are available in the desktop app, where the operating system can
              register them globally.
            </p>
          </div>
        ) : state.status === "error" ? (
          <div data-slot="settings-row" className="px-3 py-3 sm:px-4">
            <p role="alert" className="text-sm text-destructive">
              {state.error}
            </p>
          </div>
        ) : state.status !== "ready" ? (
          <div data-slot="settings-row" className="px-3 py-3 sm:px-4">
            <p role="status" className="text-sm text-muted-foreground">
              Loading shortcuts…
            </p>
          </div>
        ) : state.rows.length === 0 ? (
          <div data-slot="settings-row" className="px-3 py-3 sm:px-4">
            <p className="text-sm text-muted-foreground">No apps are available for shortcuts.</p>
          </div>
        ) : (
          state.rows.map((row) => (
            <div key={row.appKey} className="border-t border-border/50 first:border-t-0">
              <ShortcutRow
                row={row}
                bridge={bridge}
                platform={resolvedPlatform}
                saving={state.savingAppKey === row.appKey}
                disabled={state.savingAppKey !== null}
                error={state.rowErrors[row.appKey] ?? null}
                onSave={onSave}
                onClear={onClear}
              />
            </div>
          ))
        )}
      </div>
    </section>
  );
}
