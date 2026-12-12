import { artcraftCatalog, type ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { openApps } from "./openApps";
import { hasSource, source, type SourceMod } from "./sourceClient";
import { useSyncExternalStore } from "react";

export type Schedule = "weekly" | "daily" | "manual";
export type Edition = { url: string; version: string; checkedAt: number };
type Runtime = {
  ensure(id: string, frequency: Schedule | "now"): Promise<Edition>;
  remove(id: string): Promise<void>;
};
const runtime = (globalThis as typeof globalThis & { launcherPackages?: Runtime }).launcherPackages;
const excalidraw: ArtcraftApp = {
  id: "excalidraw",
  name: "Excalidraw",
  get summary() {
    return m(msg("Sketch diagrams and whiteboards."));
  },
  get category() {
    return m(msg("Drawing", { $context: "application category" }));
  },
  url: "https://excalidraw.com/",
  source: "https://github.com/excalidraw/excalidraw",
};
export const t3App: ArtcraftApp = {
  id: "t3",
  name: "T3 Code",
  get summary() {
    return m(msg("Customize the code editor and agent workspace."));
  },
  get category() {
    return m(msg("Developer tools"));
  },
  url: "",
  source: "https://github.com/pingdotgg/t3code",
};
export const editors = [
  artcraftCatalog[0]!,
  artcraftCatalog[1]!,
  excalidraw,
  t3App,
  ...openApps,
  ...artcraftCatalog.slice(2),
];
export const designMods = [
  {
    id: "alignment-grid",
    name: msg("Alignment grid"),
    summary: msg("Check spacing against an adjustable grid."),
  },
  {
    id: "layout-guides",
    name: msg("Layout guides"),
    summary: msg("Drag guides over the canvas to line things up."),
  },
  {
    id: "device-frame",
    name: msg("Device frame"),
    summary: msg("Check your layout at different screen sizes."),
  },
] as const;
export function canLaunch(app: ArtcraftApp) {
  if (app.id === t3App.id) return hasSource;
  return Boolean((runtime && app.web) || app.url);
}
export function localPackage(app: ArtcraftApp) {
  return Boolean(runtime && app.web);
}
type Install = { version: string; checkedAt: number; schedule: Schedule; mods: string[] };
type Library = { installed: Record<string, Install>; recent: string[]; pins: string[] };
type Tab = { app: ArtcraftApp; url: string; version: string };
type Session = {
  library: Library;
  tabs: Tab[];
  active: string | null;
  busy: string | null;
  error: string;
  sideChat: boolean;
  drawer: boolean;
  requestedMod: SourceMod | null;
};
const key = "agent-native:launcher-library:v1";
function loadLibrary(): Library {
  const empty: Library = { installed: {}, recent: [], pins: [] };
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!data || !Array.isArray(data.pins) || !Array.isArray(data.recent) || !data.installed)
      return empty;
    for (const app of editors) {
      const value = data.installed[app.id];
      if (
        typeof value?.version === "string" &&
        typeof value.checkedAt === "number" &&
        Array.isArray(value.mods) &&
        ["weekly", "daily", "manual"].includes(value.schedule)
      )
        empty.installed[app.id] = value;
    }
    return {
      ...empty,
      pins: data.pins.filter((v: unknown) => typeof v === "string"),
      recent: data.recent.filter((v: unknown) => typeof v === "string"),
    };
  } catch {
    return empty;
  }
}
let session: Session = {
  library: loadLibrary(),
  tabs: [],
  active: null,
  busy: null,
  error: "",
  sideChat: false,
  drawer: false,
  requestedMod: null,
};
const subscribers = new Set<() => void>();
function subscribe(fn: () => void) {
  subscribers.add(fn);
  return () => {
    subscribers.delete(fn);
  };
}
function snapshot() {
  return session;
}
export function useLibrary() {
  return useSyncExternalStore(subscribe, snapshot);
}
function patch(next: Partial<Session>) {
  session = { ...session, ...next };
  if (next.library) {
    try {
      localStorage.setItem(key, JSON.stringify(next.library));
    } catch {
      session = {
        ...session,
        error: m(msg("Could not save your app preferences on this device.")),
      };
    }
  }
  for (const fn of subscribers) fn();
}
export function selectSourceMod(mod: SourceMod | null) {
  if (session.active === t3App.id) patch({ requestedMod: mod, drawer: true });
}
export function setEditor(id: string | null, sideChat = false) {
  patch({ active: id, requestedMod: null, sideChat, drawer: false, error: "" });
}
export function toggleDrawer() {
  patch({ drawer: !session.drawer });
}
export function clearError() {
  patch({ error: "" });
}
export function closeEditor(id: string) {
  if (id === t3App.id) void source({ action: "close" }).catch(() => {});
  patch({
    tabs: session.tabs.filter((t) => t.app.id !== id),
    ...(session.active === id ? { active: null, sideChat: false, drawer: false } : {}),
  });
}
export function recordLaunch(id: string) {
  const library = session.library;
  patch({
    library: { ...library, recent: [id, ...library.recent.filter((v) => v !== id)].slice(0, 16) },
  });
}
export function togglePin(id: string) {
  const library = session.library;
  patch({
    library: {
      ...library,
      pins: library.pins.includes(id)
        ? library.pins.filter((v) => v !== id)
        : [id, ...library.pins],
    },
  });
}
export function preferences(id: string, change: Partial<Pick<Install, "mods" | "schedule">>) {
  const library = session.library,
    prev = library.installed[id];
  if (prev)
    patch({
      library: { ...library, installed: { ...library.installed, [id]: { ...prev, ...change } } },
    });
}
export function toggleMod(id: string, mod: string, enabled: boolean) {
  const mods = session.library.installed[id]?.mods ?? [];
  preferences(id, { mods: enabled ? [...new Set([...mods, mod])] : mods.filter((v) => v !== mod) });
}
export async function acquire(app: ArtcraftApp, action: "get" | "open" | "check", modId?: string) {
  if (session.busy || !canLaunch(app)) return;
  const current = session.tabs.find((tab) => tab.app.id === app.id);
  if ((action === "open" || app.id === t3App.id) && current) {
    recordLaunch(app.id);
    setEditor(app.id);
    if (app.id === t3App.id) toggleDrawer();
    return;
  }
  patch({ busy: app.id, error: "" });
  try {
    const old = session.library.installed[app.id];
    const t3 = app.id === t3App.id ? await source({ action: "open" }) : null;
    const result = t3
      ? { url: "", version: t3.version ?? "", checkedAt: old?.checkedAt ?? 0 }
      : app.web && runtime
        ? await runtime.ensure(app.id, action === "check" ? "now" : (old?.schedule ?? "weekly"))
        : { url: app.url, version: "web", checkedAt: Date.now() };
    const library = session.library;
    const latest = library.installed[app.id];
    const saved: Install = {
      version: result.version,
      checkedAt: result.checkedAt,
      schedule: latest?.schedule ?? "weekly",
      mods: latest?.mods ?? [],
    };
    patch({
      library: { ...library, installed: { ...library.installed, [app.id]: saved } },
      busy: null,
    });
    if (modId) toggleMod(app.id, modId, true);
    if (action === "open" || app.id === t3App.id) {
      recordLaunch(app.id);
      patch({
        tabs: [...session.tabs, { app, url: result.url, version: result.version }],
        active: app.id,
        requestedMod: null,
        drawer: app.id === t3App.id,
        sideChat: false,
      });
    }
  } catch (error) {
    patch({
      busy: null,
      error: error instanceof Error ? error.message : m(msg("Could not open this app. Try again.")),
    });
  }
}
export async function removeEditor(app: ArtcraftApp) {
  if (session.busy || session.tabs.some((tab) => tab.app.id === app.id)) return;
  patch({ busy: app.id, error: "" });
  try {
    if (app.web && runtime) await runtime.remove(app.id);
    const library = session.library;
    const installed = { ...library.installed };
    delete installed[app.id];
    patch({
      busy: null,
      library: {
        installed,
        pins: library.pins.filter((v) => v !== app.id),
        recent: library.recent.filter((v) => v !== app.id),
      },
    });
  } catch (error) {
    patch({
      busy: null,
      error: error instanceof Error ? error.message : m(msg("Could not remove this app.")),
    });
  }
}
