// @effect-diagnostics nodeBuiltinImport:off -- This host adapter owns local files, subprocesses, and Electron protocol callbacks outside Effect.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { app, webContents, type Session } from "electron";
import {
  AppCustomizationStatus,
  AppPresentationStatus,
  type AppPresentationInput,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import {
  clientForkLocalPath,
  createClientForkHandler,
} from "@agent-native/customizations/protocol";
import {
  appOriginForProfile,
  DESKTOP_WORKSPACES,
  DESKTOP_ORIGIN_ALLOWLIST,
  resolveWorkspaceApps,
} from "@agent-native/shell/appProfile";
const catalog = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries;
import { ClientPresentationInterceptor } from "./interceptor.ts";

const decodeScope = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Tuple([Schema.String, Schema.String])),
);
const decodePresentation = Schema.decodeUnknownSync(AppPresentationStatus);
const decodeBuild = Schema.decodeUnknownSync(AppCustomizationStatus);
const decodeBuildInfo = Schema.decodeUnknownSync(
  Schema.Struct({ gitSha: Schema.NullOr(Schema.String) }),
);
export class AppPresentation {
  private readonly sessions = new Map<string, Session>();
  private readonly stateDir: string;
  private readonly loaded = new Map<Session, string>();
  private readonly pending = new Set<string>();
  private readonly watchers = new Map<string, NodeFS.FSWatcher>();
  private readonly refreshes = new Map<string, Promise<void>>();
  private readonly activeArtifacts = new Map<Session, string>();
  private readonly activeBuilds = new Map<Session, AppCustomizationStatus>();
  private readonly interceptors = new Map<Electron.WebContents, ClientPresentationInterceptor>();
  private closed = false;
  private readonly changed: () => void;
  private readonly onError: (error: unknown) => void;
  constructor(stateDir: string, onError: (error: unknown) => void, changed: () => void) {
    this.changed = changed;
    this.onError = onError;
    this.stateDir = stateDir;
    app.on("web-contents-created", this.created);
  }
  private readonly created = (_event: unknown, guest: Electron.WebContents) => {
    if (guest.getType() !== "webview") return;
    let navigation = 0;
    guest.on("did-start-navigation", () => {
      navigation++;
    });
    guest.once("destroyed", () => {
      this.interceptors.delete(guest);
    });
    guest.on("did-finish-load", () => {
      const scope = this.loaded.get(guest.session);
      const artifact = this.activeArtifacts.get(guest.session);
      const generation = navigation;
      const current = () =>
        !guest.isDestroyed() &&
        navigation === generation &&
        this.loaded.get(guest.session) === scope &&
        this.activeArtifacts.get(guest.session) === artifact;
      if (!scope) return;
      const origin = appOriginForProfile(decodeScope(scope)[1]);
      if (!origin || new URL(guest.getURL()).origin !== origin) return;
      if (
        clientForkLocalPath(
          new Request(guest.getURL(), { headers: { "sec-fetch-dest": "document" } }),
          origin,
        ) !== "index.html"
      )
        return;
      const probe = `new Promise(resolve => {
        const ready = () => document.documentElement.dataset.agentNativeClientHealth;
        if (ready()) return resolve(ready() === "ready");
        const observer = new MutationObserver(() => { if (ready()) { observer.disconnect(); clearTimeout(timer); resolve(ready() === "ready"); } });
        const timer = setTimeout(() => { observer.disconnect(); resolve(false); }, 20000);
        observer.observe(document.documentElement, {attributes:true, attributeFilter:["data-agent-native-client-health"]});
      })`;
      void guest
        .executeJavaScript(probe)
        .then(
          (ready) => {
            if (!ready && current())
              return this.fallback(
                scope,
                guest.session,
                new Error("The custom client did not start"),
              );
          },
          (cause) =>
            current()
              ? this.fallback(
                  scope,
                  guest.session,
                  cause instanceof Error ? cause : new Error("Client health check failed"),
                )
              : undefined,
        )
        .catch(this.onError);
    });
  };
  private async identity(scope: string) {
    const [environmentId, profileId] = decodeScope(scope);
    const local = (
      await NodeFSP.readFile(NodePath.join(this.stateDir, "environment-id"), "utf8")
    ).trim();
    if (environmentId !== local)
      throw new Error("My version requires the desktop's local environment");
    const origin = appOriginForProfile(profileId);
    if (!origin || !catalog.some((entry) => entry.profileId === profileId && entry.catalogId))
      throw new Error("This app does not support customization yet");
    return origin;
  }
  private appId(scope: string) {
    const profileId = decodeScope(scope)[1];
    const entry = catalog.find((entry) => entry.profileId === profileId);
    if (!entry?.catalogId) throw new Error("App source is not in the catalog");
    return entry.catalogId;
  }
  private file(scope: string) {
    const [, profileId] = decodeScope(scope);
    if (!/^[\w.-]{1,64}$/.test(profileId)) throw new Error("Invalid app profile");
    return NodePath.join(this.stateDir, "app-presentations", `${profileId}.json`);
  }
  async status(scope: string): Promise<AppPresentationStatus> {
    await this.identity(scope);
    try {
      return decodePresentation(JSON.parse(await NodeFSP.readFile(this.file(scope), "utf8")));
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
      return { mode: "original", error: null };
    }
  }
  private async save(scope: string, value: AppPresentationStatus) {
    const file = this.file(scope);
    await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true, mode: 0o700 });
    const temporary = `${file}.tmp`;
    await NodeFSP.writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
    await NodeFSP.rename(temporary, file);
    this.changed();
  }
  async restore(scope: string, session: Session) {
    // Other apps and remote environment sessions never install a local presentation.
    const [, profile] = decodeScope(scope);
    if (!catalog.some((entry) => entry.profileId === profile && entry.catalogId)) return;
    const local = (
      await NodeFSP.readFile(NodePath.join(this.stateDir, "environment-id"), "utf8")
    ).trim();
    if (decodeScope(scope)[0] !== local) return;
    this.sessions.set(scope, session);
    if (!this.watchers.has(scope)) {
      const directory = NodePath.join(this.stateDir, "app-customizations", this.appId(scope));
      await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
      const watcher = NodeFS.watch(directory, (_event, file) => {
        if (file !== "state.json" || this.closed) return;
        const refresh = async () => {
          if (this.closed || (await this.status(scope)).mode !== "mine") return;
          const state = decodeBuild(
            JSON.parse(await NodeFSP.readFile(NodePath.join(directory, "state.json"), "utf8")),
          );
          if (state.phase !== "ready" || state.artifactPath === this.activeArtifacts.get(session))
            return;
          await this.activate(scope, session);
          if (!this.closed) this.reload(session);
        };
        const work = (this.refreshes.get(scope) ?? Promise.resolve()).then(refresh, refresh);
        this.refreshes.set(scope, work);
        void work.catch(this.onError);
      });
      watcher.on("error", this.onError);
      this.watchers.set(scope, watcher);
    }
    const state = await this.status(scope);
    if (state.mode === "mine") {
      try {
        await this.activate(scope, session);
      } catch (cause) {
        await this.detach(session);
        await this.save(scope, {
          mode: "original",
          error: `Showing Original: ${cause instanceof Error ? cause.message : "custom client unavailable"}`,
        });
      }
    }
  }
  private reload(session: Session) {
    for (const guest of webContents.getAllWebContents()) {
      if (!guest.isDestroyed() && guest.session === session && guest.getType() === "webview")
        guest.reload();
    }
  }
  private async detach(session: Session) {
    for (const [guest, interceptor] of this.interceptors) {
      if (guest.session !== session) continue;
      this.interceptors.delete(guest);
      if (!guest.isDestroyed()) await interceptor.close();
    }
    this.loaded.delete(session);
    this.activeArtifacts.delete(session);
    this.activeBuilds.delete(session);
  }
  async attachGuest(guest: Electron.WebContents) {
    const scope = this.loaded.get(guest.session);
    const build = this.activeBuilds.get(guest.session);
    if (!scope || !build || this.interceptors.has(guest)) return false;
    if (!guest.debugger.isAttached()) throw new Error("Desktop browser control is unavailable");
    const origin = await this.identity(scope);
    if (
      this.closed ||
      guest.isDestroyed() ||
      this.interceptors.has(guest) ||
      this.activeBuilds.get(guest.session) !== build
    )
      return false;
    const interceptor = new ClientPresentationInterceptor(
      guest.debugger,
      origin,
      createClientForkHandler({
        origin,
        status: () => ({
          enabled: true,
          buildPath: build.artifactPath,
          previousBuildPath: build.previousArtifactPath ?? null,
        }),
        fail: (error) => {
          if (this.activeArtifacts.get(guest.session) === build.artifactPath)
            void this.fallback(scope, guest.session, error).catch(this.onError);
        },
      }),
      (error) => {
        if (this.activeArtifacts.get(guest.session) === build.artifactPath)
          void this.fallback(scope, guest.session, error).catch(this.onError);
      },
    );
    this.interceptors.set(guest, interceptor);
    try {
      await interceptor.start();
    } catch (cause) {
      this.interceptors.delete(guest);
      throw cause;
    }
    return true;
  }
  needsLocalDocument(guest: Electron.WebContents) {
    const interceptor = this.interceptors.get(guest);
    return interceptor !== undefined && !interceptor.documentServed;
  }
  private async activate(scope: string, session: Session) {
    const origin = await this.identity(scope);
    const state = decodeBuild(
      JSON.parse(
        await NodeFSP.readFile(
          NodePath.join(this.stateDir, "app-customizations", this.appId(scope), "state.json"),
          "utf8",
        ),
      ),
    );
    const builds = await NodeFSP.realpath(
      NodePath.join(this.stateDir, "app-customizations", this.appId(scope), "builds"),
    );
    for (const artifact of [state.artifactPath, state.previousArtifactPath]) {
      if (artifact && !(await NodeFSP.realpath(artifact)).startsWith(`${builds}${NodePath.sep}`))
        throw new Error("Invalid app artifact");
    }
    if (!state.artifactPath) throw new Error("Apply your changes before selecting My version");
    await NodeFSP.access(NodePath.join(state.artifactPath, "index.html"));
    if (
      this.loaded.get(session) === scope &&
      this.activeArtifacts.get(session) === state.artifactPath
    )
      return;
    const buildInfo = await session.fetch(`${origin}/_agent-native/build-info`, {
      bypassCustomProtocolHandlers: true,
    });
    if (buildInfo.ok && buildInfo.headers.get("content-type")?.includes("application/json")) {
      const info = decodeBuildInfo(await buildInfo.json());
      if (info.gitSha && info.gitSha !== state.baselineSha)
        throw new Error(
          "The hosted source version differs. Return to Original and use the matching source release before applying.",
        );
    }
    await this.detach(session);
    if (this.closed) return;
    this.activeArtifacts.set(session, state.artifactPath);
    this.activeBuilds.set(session, state);
    this.loaded.set(session, scope);
    for (const guest of webContents.getAllWebContents()) {
      if (!guest.isDestroyed() && guest.session === session && guest.getType() === "webview")
        await this.attachGuest(guest);
    }
  }
  private async fallback(scope: string, session: Session, error: Error) {
    if (this.pending.has(scope)) return;
    this.pending.add(scope);
    await this.detach(session);
    try {
      await this.save(scope, { mode: "original", error: `Showing Original: ${error.message}` });
      this.reload(session);
    } finally {
      this.pending.delete(scope);
    }
  }
  async execute(input: typeof AppPresentationInput.Type) {
    const scope = JSON.stringify([input.environmentId, input.profileId]);
    await this.identity(scope);
    if (input.operation === "status") return this.status(scope);
    const session = this.sessions.get(scope);
    if (!session) throw new Error("Open the app before changing its presentation");
    const previousArtifact = this.activeArtifacts.get(session);
    if (input.operation === "mine") await this.activate(scope, session);
    else {
      await this.detach(session);
    }
    const state = {
      mode: input.operation === "mine" ? ("mine" as const) : ("original" as const),
      error: null,
    };
    await this.save(scope, state);
    if (previousArtifact !== this.activeArtifacts.get(session)) this.reload(session);
    return state;
  }
  close() {
    this.closed = true;
    for (const watcher of this.watchers.values()) watcher.close();
    this.watchers.clear();
    app.removeListener("web-contents-created", this.created);
    for (const session of this.loaded.keys()) void this.detach(session).catch(this.onError);
    this.sessions.clear();
  }
}
let owner: AppPresentation | undefined;
export function installAppPresentation(value: AppPresentation) {
  owner = value;
  return () => {
    owner = undefined;
    value.close();
  };
}
export async function prepareAppPresentation(scope: string, session: Session) {
  await owner?.restore(scope, session);
}
export async function prepareAppPresentationGuest(guest: Electron.WebContents) {
  const current = owner;
  if (await current?.attachGuest(guest)) {
    if (guest.isLoadingMainFrame())
      guest.once("dom-ready", () => {
        if (!guest.isDestroyed() && current?.needsLocalDocument(guest)) guest.reload();
      });
    else if (current?.needsLocalDocument(guest)) guest.reload();
  }
}
