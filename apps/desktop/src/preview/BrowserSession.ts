import { usePreviewGatewayHeaders } from "../native/DesktopGatewayOrigin.ts";
import * as CustomAppLocalSession from "./CustomAppLocalSession.ts";
import {
  customAppNavigationAllowed,
  prepareCustomAppRequest,
  localAppOrigin,
  localAppRequestHeaders,
  localAppResponseHeaders,
} from "./customAppOrigin.ts";
import { appSessionOpened } from "../native/AppSessionBindings.ts";
import {
  allowGoogleNavigation,
  gatePopupNavigation,
  isWebNavigation,
  registerAppSession,
  notifyBlockedNavigation,
} from "@agent-native/shell/authPolicy";
import { appSessionScope, appOriginForProfile } from "@agent-native/shell/appProfile";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type { Certificate, Session, WebContents, WebFrameMain } from "electron";
import { restoreGoogleIdentity, saveGoogleIdentity } from "./GoogleIdentity.ts";
import {
  divertGoogleConsent,
  isOAuthStartRequest,
  recordGoogleStart,
  OAUTH_HANDOFF_HEADER,
  systemBrowserOAuthScheme,
} from "./SystemBrowserOAuth.ts";
import {
  app,
  BrowserWindow,
  desktopCapturer,
  session,
  systemPreferences,
  webContents as electronWebContents,
} from "electron";
import { msg } from "gt-i18n";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SynchronizedRef from "effect/SynchronizedRef";

import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import {
  consumeDisplayCaptureIntent,
  registerDisplayCaptureSession,
} from "../native/DisplayCaptureIntent.ts";
import { m } from "../i18n/messages.ts";
import { resolveSpellCheckerLanguages } from "../window/SpellCheckerLanguages.ts";

const PREVIEW_PARTITION_PREFIX = "persist:t3code-preview-";
/** Ephemeral partitions omit persist: but retain a product prefix so the webview gate recognizes them. */
const PREVIEW_EPHEMERAL_PARTITION_PREFIX = "t3code-preview-ephemeral-";
const PROFILE_PARTITION_MARKER = "profile-";

export type BrowserSessionPartitionNamespace = "profile" | "agent-native-app";

// Electron's clipboard API uses clipboard-sanitized-write and checks both permission handlers.
/**
 * Microphone and camera for an app page: a not-yet-decided macOS permission prompts once instead
 * of failing silently.
 *
 * `unknown` is not a media kind. Chromium can send it on an early capability probe, and treating
 * it as a microphone request would turn a query into a grant, so it never maps to a device here.
 */
async function grantAppMedia(
  mediaTypes: ReadonlyArray<string> | undefined,
  isCurrent: () => boolean,
): Promise<boolean> {
  // Electron 44 emits `media` with [] for getDisplayMedia before invoking the
  // display handler. No camera/microphone was requested; that handler still
  // chooses the source and macOS still enforces its own capture permission.
  if (mediaTypes === undefined) return false;
  const kinds: Array<"camera" | "microphone"> = [];
  for (const type of mediaTypes) {
    if (type === "video") kinds.push("camera");
    else if (type === "audio") kinds.push("microphone");
    else return false;
  }
  for (const kind of kinds) {
    if (!isCurrent()) return false;
    // Only macOS and Windows report a media access status; elsewhere Chromium's own grant is the only gate.
    const status = systemPreferences.getMediaAccessStatus?.(kind) ?? "granted";
    if (status === "granted") continue;
    try {
      if (
        status !== "not-determined" ||
        !(await systemPreferences.askForMediaAccess?.(kind)) ||
        !isCurrent()
      )
        return false;
    } catch {
      // A rejected ask is a denial; never leave the permission callback unsettled.
      return false;
    }
  }
  return true;
}

const ALLOWED_PREVIEW_PERMISSIONS: ReadonlySet<string> = new Set([
  "clipboard-sanitized-write",
  // DesktopWindow confines HTML fullscreen to the guest's webview.
  "fullscreen",
  "pointerLock",
  // Loopback requests already succeed in Electron 44; permission-aware sign-in widgets query first.
  "loopback-network",
  // Deny local-fonts to untrusted previews: it exposes installed-font fingerprints and file bytes.
  // Deny notifications: pages could impersonate Agent-Native; app notifications use the default session.
]);

const NEVER_EXTERNAL_PROTOCOLS: ReadonlySet<string> = new Set([
  "about:",
  "blob:",
  "chrome:",
  "data:",
  "devtools:",
  "file:",
  "filesystem:",
  "http:",
  "https:",
  "javascript:",
  "view-source:",
]);

/**
 * The legacy desktop link a sign-in callback page opens once the app session is set. Desktop
 * has no handler for it; never display or forward its parameters.
 */
export const isOAuthCompleteLink = (rawUrl: string): boolean => {
  try {
    const url = new URL(rawUrl);
    return (
      (url.protocol === "agentnative:" || url.protocol === "agentnative-nightly:") &&
      url.hostname === "oauth-complete"
    );
  } catch {
    return false;
  }
};

const externalProtocolPromptUrl = (rawUrl: string | undefined): string | null => {
  if (!rawUrl) return null;
  try {
    const url = new URL(rawUrl);
    // An embedded Google return has already set the app session.
    if (isOAuthCompleteLink(rawUrl)) return null;
    return NEVER_EXTERNAL_PROTOCOLS.has(url.protocol) ? null : url.href;
  } catch {
    return null;
  }
};

// A Chrome User-Agent from a browser without Chrome's brands gets Google's full sign-in flow, which
// rejects this browser as embedded after the email step. The Electron User-Agent gets the lite flow.
const isGoogleSignInUrl = (url: string): boolean => url.startsWith("https://accounts.google.com/");

const GREASE_CHARS = [" ", "(", ":", "-", ".", "/", ")", ";", "=", "?", "_"];
const GREASE_VERSIONS = ["8", "99", "24"];

/**
 * The low-entropy User-Agent client hints the renderer sends on fetches. Mirrors Chromium's
 * GenerateBrandVersionList with no embedder brand, as Electron builds it.
 */
export const lowEntropyClientHints = (
  chromeVersion: string,
  platform: NodeJS.Platform,
): Record<string, string> => {
  const major = Number.parseInt(chromeVersion, 10);
  const grease = `"Not${GREASE_CHARS[major % 11]}A${GREASE_CHARS[(major + 1) % 11]}Brand";v="${GREASE_VERSIONS[major % 3]}"`;
  const chromium = `"Chromium";v="${major}"`;
  return {
    "sec-ch-ua": major % 2 === 0 ? `${grease}, ${chromium}` : `${chromium}, ${grease}`,
    "sec-ch-ua-mobile": "?0",
    "sec-ch-ua-platform": `"${platform === "darwin" ? "macOS" : platform === "win32" ? "Windows" : "Linux"}"`,
  };
};

/** Chrome's reduced User-Agent on this engine: Electron's own without its app and `Electron/` tokens. */
export const chromeUserAgent = (nativeUserAgent: string, chromeVersion: string): string =>
  nativeUserAgent.replace(
    /\(KHTML, like Gecko\) .* Safari\/537\.36$/,
    `(KHTML, like Gecko) Chrome/${Number.parseInt(chromeVersion, 10)}.0.0.0 Safari/537.36`,
  );

const isPotentiallyTrustworthy = (rawUrl: string): boolean => {
  try {
    const { protocol, hostname } = new URL(rawUrl);
    if (protocol === "https:") return true;
    return (
      protocol === "http:" &&
      (hostname === "localhost" ||
        hostname.endsWith(".localhost") ||
        hostname === "[::1]" ||
        /^127\.\d+\.\d+\.\d+$/.test(hostname))
    );
  } catch {
    return false;
  }
};

const MAX_PROMPT_URL_LENGTH = 300;

const truncateForPrompt = (text: string): string =>
  text.length > MAX_PROMPT_URL_LENGTH ? `${text.slice(0, MAX_PROMPT_URL_LENGTH)}…` : text;

const permissionOrigin = (rawUrl: string | undefined): string | null => {
  if (!rawUrl) return null;
  try {
    const { origin } = new URL(rawUrl);
    return origin === "null" ? null : origin;
  } catch {
    return null;
  }
};

/**
 * `appOrigin` only proves a partition was registered for an app profile. PR20 lets a
 * registered partition freely browse foreign pages, so registration is not authorization:
 * the live document must still be the app's own main frame in this exact session.
 */
const frameMatchesAppOrigin = (frame: WebFrameMain | null, appOrigin: string): boolean => {
  if (frame === null || frame.isDestroyed()) return false;
  // `origin` is the serialized document origin ("null" for opaque documents); the URL
  // must also agree so a same-origin child frame's empty/other URL cannot slip through.
  if (permissionOrigin(frame.url) !== appOrigin) return false;
  if (frame.origin !== appOrigin) return false;
  return true;
};

const isLiveAppMainFrame = (options: {
  readonly webContents: WebContents | null;
  readonly browserSession: Session;
  readonly appOrigin: string;
  /** Every provided origin/URL signal must agree with the app origin; at least one is required. */
  readonly origins: ReadonlyArray<string | undefined>;
  readonly requestUrl: string | undefined;
  readonly isMainFrame: boolean;
  /** A cross-frame request must name the same frame that owns this WebContents. */
  readonly requestFrame?: WebFrameMain | null;
  /** A permission check with no requesting document (service worker) must not carry over. */
  readonly requireRequestUrl: boolean;
}): boolean => {
  const { webContents, browserSession, appOrigin } = options;
  if (!options.isMainFrame) return false;
  if (webContents === null || webContents.isDestroyed()) return false;
  // A WebContents from another partition must not borrow this session's grant.
  if (webContents.session !== browserSession) return false;
  const mainFrame = webContents.mainFrame;
  if (!frameMatchesAppOrigin(mainFrame, appOrigin)) return false;
  // When Electron identifies the frame explicitly, it must be the contents' main frame and
  // belong to the app: a same-origin iframe or another partition's frame is still foreign.
  if (options.requestFrame !== undefined) {
    if (options.requestFrame !== mainFrame) return false;
    if (!frameMatchesAppOrigin(options.requestFrame, appOrigin)) return false;
  }
  // The request's origin signals must be present and mutually consistent with the document.
  const providedOrigins = options.origins.filter(
    (origin): origin is string => origin !== undefined,
  );
  if (providedOrigins.length === 0) return false;
  if (providedOrigins.some((origin) => permissionOrigin(origin) !== appOrigin)) return false;
  if (options.requireRequestUrl && options.requestUrl === undefined) return false;
  if (options.requestUrl !== undefined && permissionOrigin(options.requestUrl) !== appOrigin)
    return false;
  return true;
};

/** Invalidate a pending grant the moment the owned document starts navigating (reloads count). */
const watchedNavigations = (
  contents: WebContents | null | undefined,
): {
  readonly navigated: () => boolean;
  readonly dispose: () => void;
} => {
  let navigated = false;
  if (contents === null || contents === undefined)
    return { navigated: () => true, dispose: () => {} };
  const onStartNavigation = () => {
    navigated = true;
  };
  contents.on("did-start-navigation", onStartNavigation);
  return {
    navigated: () => navigated,
    dispose: () => contents.off("did-start-navigation", onStartNavigation),
  };
};

const decodeAppProfileScope = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Tuple([Schema.String, Schema.String])),
);

/**
 * Certificate errors a user may accept for a preview page, with the reason the
 * prompt shows. Every other error keeps Electron's denial.
 */
const OVERRIDABLE_CERTIFICATE_ERRORS: ReadonlyMap<string, string> = new Map([
  ["net::ERR_CERT_AUTHORITY_INVALID", msg("No trusted authority issued this certificate.")],
  ["net::ERR_CERT_COMMON_NAME_INVALID", msg("This certificate is not for this address.")],
  ["net::ERR_CERT_DATE_INVALID", msg("This certificate has expired or is not valid yet.")],
]);

/**
 * A `wss:` socket reaches the same TLS endpoint as the page, so it shares the
 * `https:` origin. It must: a socket is never a main frame, so it could not be
 * approved on its own, and a page's dev-server socket would stay blocked.
 */
const certificateOrigin = (rawUrl: string): string | null => {
  try {
    const url = new URL(rawUrl);
    return url.protocol === "https:" || url.protocol === "wss:" ? `https://${url.host}` : null;
  } catch {
    return null;
  }
};

const CertificateApproval = Schema.Struct({
  origin: Schema.String,
  fingerprint: Schema.String,
  error: Schema.String,
});
type CertificateApproval = typeof CertificateApproval.Type;
const CertificateApprovalsJson = Schema.fromJsonString(Schema.Array(CertificateApproval));
const decodeCertificateApprovals = Schema.decodeEffect(CertificateApprovalsJson);
const encodeCertificateApprovals = Schema.encodeEffect(CertificateApprovalsJson);

const certificateApprovalKey = ({ origin, fingerprint, error }: CertificateApproval): string =>
  JSON.stringify([origin, fingerprint, error]);

/** Kept beside the profile's cookies, so it lives and dies with them. */
const CERTIFICATE_APPROVALS_FILE = "t3code-certificate-approvals.json";

/** Server-chosen certificate names must not add lines or flood the prompt. */
const promptCertificateName = (name: string): string => {
  const flat = name.replace(/\s+/g, " ").trim();
  return flat.length > 120 ? `${flat.slice(0, 120).replace(/\p{Surrogate}$/u, "")}…` : flat;
};

const promptCertificateDate = (seconds: number): string =>
  DateTime.formatIsoDateUtc(DateTime.makeUnsafe(seconds * 1000));

/** The certificates a user accepted in one preview Session. */
interface CertificateTrust {
  /** `null` for an incognito Session, whose approvals end with the process. */
  readonly file: string | null;
  readonly approvals: Map<string, CertificateApproval>;
  /** Bumped by each revocation, so an answer to an older prompt cannot restore trust. */
  revocations: number;
}

type MediaDevice = "camera" | "microphone";

const mediaDeviceFor = (mediaType: string | undefined): MediaDevice | null =>
  mediaType === "video" ? "camera" : mediaType === "audio" ? "microphone" : null;

// Whole sentences per device set, so each language can phrase them its own way.
const mediaRequestMessage = (devices: ReadonlyArray<MediaDevice>, origin: string): string =>
  devices.length === 2
    ? m(msg`${{ origin }} wants to use your camera and microphone`)
    : devices[0] === "microphone"
      ? m(msg`${{ origin }} wants to use your microphone`)
      : m(msg`${{ origin }} wants to use your camera`);

const mediaBlockedMessage = (devices: ReadonlyArray<MediaDevice>): string =>
  devices.length === 2
    ? m(msg("macOS blocked Agent-Native from using your camera and microphone"))
    : devices[0] === "microphone"
      ? m(msg("macOS blocked Agent-Native from using your microphone"))
      : m(msg("macOS blocked Agent-Native from using your camera"));

/**
 * macOS gates capture devices per app and lists an app under Privacy & Security
 * only after it asks, so ask the OS once the user allowed the page.
 */
/** Returns the devices macOS blocks, so the recovery message names only those; empty means allowed. */
const ensureSystemMediaAccess = async (
  platform: NodeJS.Platform,
  devices: ReadonlyArray<MediaDevice>,
): Promise<ReadonlyArray<MediaDevice>> => {
  if (platform !== "darwin") return [];
  const statuses = devices.map((device) => systemPreferences.getMediaAccessStatus(device));
  const refused = devices.filter(
    (_device, index) => statuses[index] !== "granted" && statuses[index] !== "not-determined",
  );
  if (refused.length > 0) return refused;
  const results = await Promise.all(
    devices.map((device, index) =>
      statuses[index] === "granted"
        ? true
        : systemPreferences.askForMediaAccess(device).catch(() => false),
    ),
  );
  return devices.filter((_device, index) => !results[index]);
};

/** The camera and microphone answers given in one preview Session. */
interface MediaConsent {
  readonly decisions: Map<string, boolean>;
  /** Bumped by each reset, so an answer to an older prompt cannot restore a decision. */
  resets: number;
}

export class BrowserSessionPartitionDerivationError extends Schema.TaggedError<BrowserSessionPartitionDerivationError>()(
  "BrowserSessionPartitionDerivationError",
  {
    scope: Schema.String,
    cause: Schema.instanceOf(PlatformError.PlatformError),
  },
) {
  override get message(): string {
    return `Failed to derive a desktop preview browser partition for scope ${this.scope}.`;
  }
}

export class BrowserSessionCreationError extends Schema.TaggedError<BrowserSessionCreationError>()(
  "BrowserSessionCreationError",
  {
    scope: Schema.String,
    partition: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to create a desktop preview browser session for scope ${this.scope} (partition ${this.partition}).`;
  }
}

export class BrowserSessionStorageClearError extends Schema.TaggedError<BrowserSessionStorageClearError>()(
  "BrowserSessionStorageClearError",
  {
    partition: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to clear desktop preview browser storage for partition ${this.partition}.`;
  }
}

export class BrowserSessionCacheClearError extends Schema.TaggedError<BrowserSessionCacheClearError>()(
  "BrowserSessionCacheClearError",
  {
    partition: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to clear the desktop preview browser cache for partition ${this.partition}.`;
  }
}

export const BrowserSessionGetSessionError = Schema.Union([
  BrowserSessionPartitionDerivationError,
  BrowserSessionCreationError,
]);
export type BrowserSessionGetSessionError = typeof BrowserSessionGetSessionError.Type;

export class BrowserSession extends Context.Service<
  BrowserSession,
  {
    readonly getPartition: (
      scope?: string,
      persistent?: boolean,
      namespace?: BrowserSessionPartitionNamespace,
    ) => Effect.Effect<string, BrowserSessionPartitionDerivationError>;
    readonly isPartition: (partition: string) => boolean;
    readonly getSession: (
      scope?: string,
      persistent?: boolean,
      namespace?: BrowserSessionPartitionNamespace,
    ) => Effect.Effect<Session, BrowserSessionGetSessionError>;
    /** Omit `partitions` to clear every known partition. */
    readonly clearCookies: (
      partitions?: ReadonlyArray<string>,
    ) => Effect.Effect<void, BrowserSessionStorageClearError>;
    /** For cookies cleared outside `clearCookies`, such as over a tab's CDP session. */
    readonly cookiesCleared: (
      browserSession: Session,
    ) => Effect.Effect<void, BrowserSessionStorageClearError>;
    readonly clearCache: (
      partitions?: ReadonlyArray<string>,
    ) => Effect.Effect<void, BrowserSessionCacheClearError>;
  }
>()("@t3tools/desktop/preview/BrowserSession") {}

const selectSessions = (
  sessions: ReadonlyMap<string, Session>,
  partitions: ReadonlyArray<string> | undefined,
  excluded?: ReadonlySet<string>,
): ReadonlyArray<readonly [string, Session]> =>
  [...sessions.entries()].filter(([partition]) =>
    partitions === undefined ? !excluded?.has(partition) : partitions.includes(partition),
  );

/** Escape lone surrogates before UTF-8 hashing, which otherwise merges them with U+FFFD; escape backslashes too. */
const encodeScopeForDigest = (scope: string): Uint8Array =>
  new TextEncoder().encode(
    scope
      .replace(/\\/g, "\\\\")
      .replace(
        /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g,
        (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`,
      ),
  );

// Webview guests have no window; use their embedding page.
const previewHostWindow = (guest: WebContents | null): BrowserWindow | undefined => {
  if (guest === null || guest.isDestroyed()) return undefined;
  const host = guest.hostWebContents ?? guest;
  if (host.isDestroyed()) return undefined;
  return BrowserWindow.fromWebContents(host) ?? undefined;
};

/** @public */
export const make = Effect.gen(function* BrowserSessionMake() {
  const localSessions = yield* CustomAppLocalSession.CustomAppLocalSession;
  const context = yield* Effect.context<never>();
  const localPreviewMode = (url: string) =>
    Effect.runPromiseWith(context)(localSessions.previewMode(url));
  const crypto = yield* Digest.Digest;
  const electronApp = yield* ElectronApp.ElectronApp;
  const electronDialog = yield* ElectronDialog.ElectronDialog;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  // Programmatic loopback audio is available on macOS and Windows.
  const supportsSystemAudio = platform === "darwin" || platform === "win32";
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  // One prompt at a time, so a page cannot stack dialogs by looping a deep link.
  let permissionPromptOpen = false;
  let mediaRecoveryOpen = false;
  /** Settles with `undefined` when the user gave no answer: another prompt was open or the dialog failed. */
  const promptPermission = (
    requester: WebContents | null,
    prompt: {
      readonly buttons: readonly [allow: string, deny: string];
      readonly message: string;
      readonly detail?: string;
    },
    callback: (answer: boolean | undefined) => void,
  ): void => {
    if (permissionPromptOpen || requester?.isDestroyed()) {
      callback(undefined);
      return;
    }
    permissionPromptOpen = true;
    const dismiss = new AbortController();
    const abandon = () => dismiss.abort();
    requester?.once("destroyed", abandon);
    const settle = (answer: boolean | undefined) =>
      Effect.sync(() => {
        permissionPromptOpen = false;
        requester?.off("destroyed", abandon);
        callback(dismiss.signal.aborted || requester?.isDestroyed() ? undefined : answer);
      });
    runFork(
      electronDialog
        .showMessageBox(
          {
            type: "question",
            signal: dismiss.signal,
            buttons: [...prompt.buttons],
            // Default to deny so an Enter typed into the page cannot accept a prompt it raised.
            defaultId: 1,
            cancelId: 1,
            message: prompt.message,
            ...(prompt.detail === undefined ? {} : { detail: prompt.detail }),
          },
          platform === "win32" ? undefined : previewHostWindow(requester),
        )
        .pipe(
          Effect.map(({ response }): boolean | undefined => response === 0),
          Effect.orElseSucceed(() => undefined),
          Effect.flatMap(settle),
          Effect.onInterrupt(() => settle(undefined)),
        ),
    );
  };
  /** Electron launches external protocols after granting openExternal; untrusted pages require confirmation. */
  const confirmOpenExternal = (
    requester: WebContents | null,
    rawUrl: string | undefined,
    callback: (granted: boolean) => void,
  ): void => {
    const url = externalProtocolPromptUrl(rawUrl);
    if (url === null) {
      callback(false);
      return;
    }
    promptPermission(
      requester,
      {
        buttons: [
          m(msg({ context: "button, opens a link in another app" })`Open`),
          m(msg("Cancel")),
        ],
        message: m(msg`Open this ${{ protocol: new URL(url).protocol.slice(0, -1) }} link?`),
        detail: m(msg`A page in the browser wants to open another application:

${{ url: truncateForPrompt(url) }}`),
      },
      (answer) => callback(answer === true),
    );
  };

  const certificateTrust = new WeakMap<Session, CertificateTrust>();
  const writeCertificateApprovals = yield* Semaphore.make(1);
  const loadCertificateTrust = Effect.fn("BrowserSession.loadCertificateTrust")(function* (
    browserSession: Session,
  ) {
    const file =
      browserSession.storagePath == null
        ? null
        : path.join(browserSession.storagePath, CERTIFICATE_APPROVALS_FILE);
    const approvals: ReadonlyArray<CertificateApproval> =
      file === null
        ? []
        : yield* fileSystem.readFileString(file).pipe(
            Effect.flatMap(decodeCertificateApprovals),
            Effect.catchTags({
              PlatformError: (error) =>
                error.reason._tag === "NotFound" ? Effect.succeed([]) : Effect.fail(error),
            }),
            Effect.catch((cause) =>
              Effect.logWarning("Ignored saved certificate approvals.", { file, cause }).pipe(
                Effect.as([]),
              ),
            ),
          );
    const trust: CertificateTrust = {
      file,
      approvals: new Map(approvals.map((approval) => [certificateApprovalKey(approval), approval])),
      revocations: 0,
    };
    return trust;
  });
  const writeApprovalsFile = Effect.fn("BrowserSession.writeApprovalsFile")(function* (
    file: string,
    approvals: ReadonlyMap<string, CertificateApproval>,
  ) {
    if (approvals.size === 0) return yield* fileSystem.remove(file, { force: true });
    yield* fileSystem.makeDirectory(path.dirname(file), { recursive: true });
    yield* fileSystem.writeFileString(
      file,
      yield* encodeCertificateApprovals([...approvals.values()]),
    );
  });
  /**
   * Saved before it is trusted, so a failed write cannot leave an approval that
   * silently ends at restart. Writes share one lock, so a slower write cannot
   * restore stale data.
   */
  const rememberCertificate = Effect.fn("BrowserSession.rememberCertificate")(function* (
    trust: CertificateTrust,
    key: string,
    approval: CertificateApproval,
    revocations: number,
  ) {
    if (trust.revocations !== revocations) return false;
    if (trust.file !== null) {
      yield* writeApprovalsFile(trust.file, new Map(trust.approvals).set(key, approval));
      // A revocation during the write queues its own rewrite behind this one.
      if (trust.revocations !== revocations) return false;
    }
    trust.approvals.set(key, approval);
    return true;
  }, writeCertificateApprovals.withPermits(1));
  /**
   * Rewrites the file from memory. Clearing cookies runs this even when memory
   * is already empty, so retrying after a failed removal still deletes the file.
   */
  const saveCertificateApprovals = Effect.fn("BrowserSession.saveCertificateApprovals")(function* (
    trust: CertificateTrust,
  ) {
    if (trust.file !== null) yield* writeApprovalsFile(trust.file, trust.approvals);
  }, writeCertificateApprovals.withPermits(1));

  // One prompt at a time; tabs that hit the same certificate wait on it.
  let certificatePrompt: {
    readonly trust: CertificateTrust;
    readonly key: string;
    readonly callbacks: Array<(trusted: boolean) => void>;
  } | null = null;
  const confirmCertificate = (
    contents: WebContents,
    trust: CertificateTrust,
    approval: CertificateApproval,
    certificate: Certificate,
    reason: string,
    callback: (trusted: boolean) => void,
  ): void => {
    const key = certificateApprovalKey(approval);
    if (certificatePrompt !== null) {
      if (certificatePrompt.trust === trust && certificatePrompt.key === key) {
        certificatePrompt.callbacks.push(callback);
      } else {
        callback(false);
      }
      return;
    }
    const prompt = { trust, key, callbacks: [callback] };
    certificatePrompt = prompt;
    // A prompt for a tab that closed or moved on would approve a page nobody is waiting for.
    const dismiss = new AbortController();
    const abandon = () => dismiss.abort();
    const navigated = (
      event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
    ) => {
      if (event.isMainFrame && !event.isSameDocument) abandon();
    };
    contents.once("destroyed", abandon);
    contents.on("did-start-navigation", navigated);
    const settle = (trusted: boolean) =>
      Effect.sync(() => {
        certificatePrompt = null;
        if (!contents.isDestroyed()) {
          contents.off("destroyed", abandon);
          contents.off("did-start-navigation", navigated);
        }
        for (const waiter of prompt.callbacks) waiter(trusted);
      });
    const host = new URL(approval.origin).host;
    const revocations = trust.revocations;
    runFork(
      electronDialog
        .showMessageBox(
          {
            type: "warning",
            buttons: [m(msg("Trust and Remember")), m(msg("Cancel"))],
            defaultId: 1,
            cancelId: 1,
            signal: dismiss.signal,
            message: m(msg`${{ host }} has an untrusted certificate`),
            detail: [
              m(reason),
              "",
              m(msg`Issued to: ${{ name: promptCertificateName(certificate.subjectName) }}`),
              m(msg`Issued by: ${{ name: promptCertificateName(certificate.issuerName) }}`),
              m(
                msg`Valid: ${{ start: promptCertificateDate(certificate.validStart) }} – ${{ end: promptCertificateDate(certificate.validExpiry) }}`,
              ),
              m(msg`Fingerprint: ${{ fingerprint: approval.fingerprint }}`),
              "",
              m(
                msg(
                  "Trust it only if you know this certificate belongs to the site. Clearing this browser profile's cookies forgets it.",
                ),
              ),
            ].join("\n"),
          },
          // In the reporter's Windows test, a box owned by the host window
          // blocked all mouse input, its own buttons included, until it closed.
          platform === "win32" ? undefined : previewHostWindow(contents),
        )
        .pipe(
          Effect.flatMap(({ response }) =>
            response === 0 && !dismiss.signal.aborted
              ? rememberCertificate(trust, key, approval, revocations).pipe(
                  Effect.catch((cause) =>
                    Effect.logWarning("Failed to save a certificate approval.", { cause }).pipe(
                      Effect.andThen(
                        electronDialog.showErrorBox(
                          m(msg`Could not trust the certificate for ${{ host }}`),
                          m(
                            msg(
                              "Agent-Native could not save this approval, so the page stays blocked. Check that the disk is not full and its data folder is writable, then try again.",
                            ),
                          ),
                        ),
                      ),
                      Effect.as(false),
                    ),
                  ),
                )
              : Effect.succeed(false),
          ),
          Effect.orElseSucceed(() => false),
          Effect.flatMap(settle),
          Effect.onInterrupt(() => settle(false)),
        ),
    );
  };
  yield* electronApp.on(
    "certificate-error",
    (
      event: Electron.Event,
      contents: WebContents,
      url: string,
      error: string,
      certificate: Certificate,
      callback: (trusted: boolean) => void,
      isMainFrame: boolean,
    ) => {
      if (contents.isDestroyed()) return;
      // Sessions this service did not create keep Electron's denial.
      const trust = certificateTrust.get(contents.session);
      const origin = certificateOrigin(url);
      const reason = OVERRIDABLE_CERTIFICATE_ERRORS.get(error);
      if (trust === undefined || origin === null || reason === undefined) return;
      const approval = { origin, fingerprint: certificate.fingerprint, error };
      event.preventDefault();
      if (trust.approvals.has(certificateApprovalKey(approval))) {
        callback(true);
        return;
      }
      // Only a page navigation asks; a subresource the user has not accepted stays blocked.
      if (!isMainFrame) {
        callback(false);
        return;
      }
      confirmCertificate(contents, trust, approval, certificate, reason, callback);
    },
  );

  /** Clearing a profile's cookies also forgets the certificates its user trusted. */
  const revokeCertificates = Effect.fn("BrowserSession.revokeCertificates")(function* (
    partition: string,
    browserSession: Session,
  ) {
    const trust = certificateTrust.get(browserSession);
    if (trust === undefined) return;
    const hadApprovals = trust.approvals.size > 0;
    trust.revocations += 1;
    trust.approvals.clear();
    const saved = yield* saveCertificateApprovals(trust).pipe(Effect.result);
    // An open connection already passed its certificate check.
    if (hadApprovals) {
      yield* Effect.tryPromise({
        try: () => browserSession.closeAllConnections(),
        catch: (cause) => new BrowserSessionStorageClearError({ partition, cause }),
      });
    }
    if (Result.isFailure(saved)) {
      return yield* new BrowserSessionStorageClearError({ partition, cause: saved.failure });
    }
  });

  /** Camera and microphone answers by Session; clearing a profile's cookies forgets them too. */
  const mediaConsentBySession = new WeakMap<Session, MediaConsent>();
  const forgetMediaDecisions = (browserSession: Session): void => {
    const consent = mediaConsentBySession.get(browserSession);
    if (consent === undefined) return;
    consent.resets += 1;
    consent.decisions.clear();
  };

  const sessionsRef = yield* SynchronizedRef.make<ReadonlyMap<string, Session>>(new Map());
  const registeredAppPartitions = new Set<string>();

  const getPartition = Effect.fn("BrowserSession.getPartition")(function* (
    scope = "shared",
    persistent = true,
    namespace?: BrowserSessionPartitionNamespace,
  ) {
    const sessionScope = namespace === "agent-native-app" ? appSessionScope(scope) : scope;
    const digest = yield* crypto.digest(Digest.sha256, encodeScopeForDigest(sessionScope)).pipe(
      Effect.mapError(
        (cause) =>
          new BrowserSessionPartitionDerivationError({
            scope,
            cause,
          }),
      ),
    );
    const prefix = persistent ? PREVIEW_PARTITION_PREFIX : PREVIEW_EPHEMERAL_PARTITION_PREFIX;
    const marker =
      namespace === "profile"
        ? PROFILE_PARTITION_MARKER
        : namespace === "agent-native-app"
          ? "agent-native-app-"
          : "";
    return `${prefix}${marker}${Hex.encode(digest).slice(0, 20)}`;
  });

  const getSession = Effect.fn("BrowserSession.getSession")(function* (
    scope = "shared",
    persistent = true,
    namespace?: BrowserSessionPartitionNamespace,
  ) {
    const partition = yield* getPartition(scope, persistent, namespace);
    const appOrigin =
      namespace === "agent-native-app"
        ? yield* decodeAppProfileScope(scope).pipe(
            Effect.mapError(
              (cause) => new BrowserSessionCreationError({ scope, partition, cause }),
            ),
            Effect.flatMap((identity) =>
              Effect.try({
                try: () => appOriginForProfile(identity[1]),
                catch: (cause) => new BrowserSessionCreationError({ scope, partition, cause }),
              }),
            ),
          )
        : undefined;
    const preferredSystemLanguages = yield* electronApp.preferredSystemLanguages;
    const result = yield* SynchronizedRef.modifyEffect(sessionsRef, (sessions) => {
      const existing = sessions.get(partition);
      if (existing) return Effect.succeed([existing, sessions] as const);
      return Effect.try({
        try: () => {
          // Sites refuse the app and Electron tokens. Workers read only the app-wide fallback, and a
          // page whose workers disagree with it fails Turnstile (600010), so a session override can't
          // do this. The app window's session follows the fallback too, so it is pinned first.
          const nativeUserAgent = app.userAgentFallback;
          const previewUserAgent = chromeUserAgent(nativeUserAgent, process.versions.chrome);
          if (previewUserAgent !== nativeUserAgent) {
            session.defaultSession.setUserAgent(nativeUserAgent);
            app.userAgentFallback = previewUserAgent;
          }
          const browserSession = session.fromPartition(partition);
          if (appOrigin !== undefined) {
            // Agent-Native apps send Google sign-in to the system browser only for this marker. Previews keep the
            // native User-Agent for Turnstile.
            browserSession.setUserAgent(
              `${browserSession.getUserAgent()} AgentNativeDesktop/${app.getVersion()}`,
            );
            registerAppSession(browserSession, appOrigin);
            registerDisplayCaptureSession(browserSession, scope);
            const googleRestores = new Map<number, Promise<void>>();
            browserSession.webRequest.onBeforeRequest((request, callback) => {
              if (
                prepareCustomAppRequest(
                  browserSession,
                  appOrigin,
                  request,
                  callback,
                  localPreviewMode,
                )
              )
                return;
              const navigation =
                request.resourceType === "mainFrame" || request.resourceType === "subFrame";
              const leavingApp = navigation && !customAppNavigationAllowed(request.url, appOrigin);
              const contentsId = request.webContentsId;
              const gated = navigation
                ? gatePopupNavigation(
                    browserSession,
                    contentsId,
                    request.url,
                    request.resourceType === "mainFrame",
                  )
                : "default";
              if (gated === "blank") {
                callback({ cancel: false });
                return;
              }
              if (gated === "block") {
                callback({ cancel: true });
                if (request.resourceType === "mainFrame") {
                  const host = URL.canParse(request.url) ? new URL(request.url).host : "unparsable";
                  runFork(Effect.logWarning(`Blocked connect popup navigation to ${host}`));
                  notifyBlockedNavigation(browserSession, contentsId, host);
                }
                return;
              }
              const ownsGuest = () =>
                allowGoogleNavigation(
                  browserSession,
                  contentsId,
                  "https://accounts.google.com/",
                  request.resourceType === "mainFrame",
                );
              const toGoogle =
                leavingApp &&
                allowGoogleNavigation(
                  browserSession,
                  contentsId,
                  request.url,
                  request.resourceType === "mainFrame",
                );
              if (
                toGoogle &&
                request.resourceType === "mainFrame" &&
                contentsId !== undefined &&
                divertGoogleConsent(request.url, contentsId, () => {
                  runFork(
                    electronDialog.showErrorBox(
                      m(msg("Could not open your browser")),
                      m(msg("Check your default browser, then try signing in with Google again.")),
                    ),
                  );
                })
              ) {
                const current = electronWebContents.fromId(contentsId)?.getURL();
                callback(
                  current && customAppNavigationAllowed(current, appOrigin)
                    ? { redirectURL: current }
                    : { cancel: true },
                );
                return;
              }
              // Share one restore throughout a Google redirect chain. Returning to
              // the app ends the attempt, so a later sign-in sees the latest identity.
              if (toGoogle && contentsId !== undefined) {
                let restoring = googleRestores.get(contentsId);
                if (!restoring) {
                  const restore: Promise<void> = restoreGoogleIdentity(
                    browserSession,
                    () => ownsGuest() && googleRestores.get(contentsId) === restore,
                  ).catch(() => {
                    if (googleRestores.get(contentsId) === restore)
                      googleRestores.delete(contentsId);
                    runFork(Effect.logWarning("Unable to restore Google sign-in"));
                  });
                  googleRestores.set(contentsId, restore);
                  restoring = restore;
                }
                void restoring.then(() => callback({ cancel: !ownsGuest() }));
                return;
              }
              if (
                request.resourceType === "mainFrame" &&
                contentsId !== undefined &&
                request.url !== "about:blank" &&
                !leavingApp &&
                googleRestores.has(contentsId)
              ) {
                const restoring = googleRestores.get(contentsId);
                googleRestores.delete(contentsId);
                void restoring
                  ?.then(() => saveGoogleIdentity(browserSession, ownsGuest))
                  .catch(() => runFork(Effect.logWarning("Unable to save Google sign-in")))
                  .finally(() => callback({ cancel: !ownsGuest() }));
                return;
              }
              const blocked = leavingApp && !toGoogle && !isWebNavigation(request.url);
              callback({ cancel: blocked });
              if (blocked && request.resourceType === "mainFrame") {
                // Host only: the path and query of a sign-in URL can carry tokens.
                const host = URL.canParse(request.url) ? new URL(request.url).host : "unparsable";
                runFork(Effect.logWarning(`Blocked app navigation to ${host}`));
                notifyBlockedNavigation(
                  browserSession,
                  request.webContentsId ?? request.webContents?.id,
                  host,
                );
              }
            });
          }
          // Each session has its own dictionaries; the app window's follow the OS the same way.
          if (platform !== "darwin") {
            const spellCheckerLanguages = resolveSpellCheckerLanguages(
              browserSession.getSpellCheckerLanguages(),
              preferredSystemLanguages,
              browserSession.availableSpellCheckerLanguages,
            );
            if (spellCheckerLanguages)
              browserSession.setSpellCheckerLanguages(spellCheckerLanguages);
          }
          // Location and clipboard decisions are remembered separately for each origin.
          const permissionDecisions = {
            "clipboard-read": new Map<string, boolean>(),
            geolocation: new Map<string, boolean>(),
          };
          const confirmOriginPermission = (
            requester: WebContents,
            permission: keyof typeof permissionDecisions,
            rawUrl: string | undefined,
            callback: (granted: boolean) => void,
          ): void => {
            const origin = permissionOrigin(rawUrl);
            if (origin === null) {
              // A frame URL such as about:srcdoc cannot establish whether its origin is inherited or opaque.
              callback(false);
              return;
            }
            const decisions = permissionDecisions[permission];
            const remembered = decisions.get(origin);
            if (remembered !== undefined) {
              callback(remembered);
              return;
            }
            promptPermission(
              requester,
              {
                buttons: [
                  m(msg({ context: "button, grants a site permission" })`Allow`),
                  m(msg({ context: "button, denies a site permission" })`Block`),
                ],
                message:
                  permission === "geolocation"
                    ? m(msg`${{ origin: truncateForPrompt(origin) }} wants to know your location`)
                    : m(
                        msg`${{ origin: truncateForPrompt(origin) }} wants to see text and images copied to the clipboard`,
                      ),
              },
              (answer) => {
                if (answer !== undefined) decisions.set(origin, answer);
                callback(answer === true);
              },
            );
          };
          // Camera and microphone ask once per origin and device, like clipboard reads.
          const mediaConsent: MediaConsent = { decisions: new Map(), resets: 0 };
          mediaConsentBySession.set(browserSession, mediaConsent);
          const mediaDecisions = mediaConsent.decisions;
          const mediaKey = (origin: string, device: MediaDevice) => `${device} ${origin}`;
          const confirmMedia = (
            requester: WebContents,
            rawUrl: string | undefined,
            mediaTypes: ReadonlyArray<string> | undefined,
            callback: (granted: boolean) => void,
          ): void => {
            const origin = permissionOrigin(rawUrl);
            const devices = [
              ...new Set((mediaTypes ?? []).map(mediaDeviceFor).filter((d) => d !== null)),
            ];
            if (origin === null || devices.length === 0) {
              callback(false);
              return;
            }
            // A reset while a prompt or the macOS check is pending must not grant or remember.
            const resets = mediaConsent.resets;
            const isStale = () =>
              mediaConsent.resets !== resets || requester?.isDestroyed() === true;
            const finish = (granted: boolean) => {
              if (!granted || isStale()) {
                callback(false);
                return;
              }
              void ensureSystemMediaAccess(platform, devices).then(
                (blocked) => {
                  const systemGranted = blocked.length === 0;
                  if (isStale()) {
                    callback(false);
                    return;
                  }
                  if (!systemGranted && !mediaRecoveryOpen) {
                    mediaRecoveryOpen = true;
                    runFork(
                      electronDialog
                        .showMessageBox(
                          {
                            type: "info",
                            buttons: [m(msg("OK"))],
                            message: mediaBlockedMessage(blocked),
                            detail: m(
                              msg(
                                "Allow Agent-Native in System Settings › Privacy & Security, then restart Agent-Native.",
                              ),
                            ),
                          },
                          previewHostWindow(requester),
                        )
                        .pipe(
                          Effect.ignore,
                          Effect.ensuring(
                            Effect.sync(() => {
                              mediaRecoveryOpen = false;
                            }),
                          ),
                        ),
                    );
                  }
                  callback(systemGranted);
                },
                () => callback(false),
              );
            };
            const remembered = devices.map((device) =>
              mediaDecisions.get(mediaKey(origin, device)),
            );
            if (remembered.some((answer) => answer === false)) {
              callback(false);
              return;
            }
            if (remembered.every((answer) => answer === true)) {
              finish(true);
              return;
            }
            const undecided = devices.filter(
              (device) => !mediaDecisions.has(mediaKey(origin, device)),
            );
            promptPermission(
              requester,
              {
                buttons: [
                  m(msg({ context: "button, grants a site permission" })`Allow`),
                  m(msg({ context: "button, denies a site permission" })`Block`),
                ],
                message: mediaRequestMessage(undecided, truncateForPrompt(origin)),
              },
              (answer) => {
                if (answer !== undefined && !isStale()) {
                  for (const device of undecided)
                    mediaDecisions.set(mediaKey(origin, device), answer);
                }
                finish(answer === true);
              },
            );
          };
          browserSession.setPermissionRequestHandler(
            (webContents, permission, callback, details) => {
              // Our own apps record and dictate (Voice, Meeting Notes, Clips); untrusted previews never get capture.
              if (
                (permission === "media" || permission === "display-capture") &&
                appOrigin !== undefined
              ) {
                const requestOrigin =
                  "securityOrigin" in details ? details.securityOrigin : undefined;
                const requestUrl = "requestingUrl" in details ? details.requestingUrl : undefined;
                const ownedFrame = () =>
                  isLiveAppMainFrame({
                    webContents,
                    browserSession,
                    appOrigin,
                    origins: [requestOrigin, requestUrl],
                    requestUrl,
                    isMainFrame: details.isMainFrame === true,
                    // Media requests always carry `requestingUrl`; a missing one is malformed.
                    requireRequestUrl: true,
                  });
                // Only a live app main-frame document may capture. A subframe, null frame, or
                // a foreign page in this partition is a general preview and gets no capture.
                if (!ownedFrame()) {
                  callback(false);
                  return;
                }
                const navigation = watchedNavigations(webContents);
                let settled = false;
                const settle = (granted: boolean) => {
                  if (settled) return;
                  settled = true;
                  navigation.dispose();
                  callback(granted);
                };
                const decide = () => {
                  // The document may have navigated or closed while macOS asked. Recheck the
                  // live frame before answering so a stale grant cannot outlive its document.
                  settle(!navigation.navigated() && ownedFrame());
                };
                // display-capture is the screen-share capability; the device grant and macOS
                // prompt belong to `media` only, so it is decided without touching media access.
                if (permission === "display-capture") {
                  decide();
                } else {
                  const mediaTypes = "mediaTypes" in details ? details.mediaTypes : undefined;
                  void grantAppMedia(
                    mediaTypes,
                    () => !navigation.navigated() && ownedFrame(),
                  ).then(
                    (granted) => settle(granted && !navigation.navigated() && ownedFrame()),
                    () => settle(false),
                  );
                }
                return;
              }
              if (permission === "openExternal") {
                confirmOpenExternal(
                  webContents,
                  "externalURL" in details ? details.externalURL : undefined,
                  callback,
                );
                return;
              }
              if (permission === "clipboard-read" || permission === "geolocation") {
                confirmOriginPermission(
                  webContents,
                  permission,
                  "requestingUrl" in details ? details.requestingUrl : undefined,
                  callback,
                );
                return;
              }
              if (permission === "media") {
                confirmMedia(
                  webContents,
                  ("securityOrigin" in details ? details.securityOrigin : undefined) ??
                    details.requestingUrl,
                  "mediaTypes" in details ? details.mediaTypes : undefined,
                  callback,
                );
                return;
              }
              callback(ALLOWED_PREVIEW_PERMISSIONS.has(permission));
            },
          );
          browserSession.setPermissionCheckHandler(
            (webContents, permission, requestingOrigin, details) => {
              if (permission === "clipboard-read" || permission === "geolocation") {
                return (
                  permissionDecisions[permission].get(permissionOrigin(requestingOrigin) ?? "") ===
                  true
                );
              }
              if (permission === "display-capture") {
                if (appOrigin === undefined) return false;
                return isLiveAppMainFrame({
                  webContents,
                  browserSession,
                  appOrigin,
                  origins: [details.securityOrigin, requestingOrigin],
                  requestUrl: details.requestingUrl,
                  isMainFrame: details.isMainFrame === true,
                  requireRequestUrl: true,
                });
              }
              if (permission === "media") {
                if (appOrigin !== undefined) {
                  // `mediaType: "unknown"` is a capability probe, not a request: answer it for the
                  // app's own live main frame and leave the device grant to the request handler.
                  return isLiveAppMainFrame({
                    webContents,
                    browserSession,
                    appOrigin,
                    origins: [details.securityOrigin, requestingOrigin],
                    requestUrl: details.requestingUrl,
                    isMainFrame: details.isMainFrame === true,
                    requireRequestUrl: true,
                  });
                }
                const origin = permissionOrigin(requestingOrigin);
                const device = mediaDeviceFor(details?.mediaType);
                return (
                  origin !== null &&
                  device !== null &&
                  mediaDecisions.get(mediaKey(origin, device)) === true &&
                  (platform !== "darwin" ||
                    systemPreferences.getMediaAccessStatus(device) === "granted")
                );
              }
              return ALLOWED_PREVIEW_PERMISSIONS.has(permission);
            },
          );
          if (appOrigin !== undefined) {
            // getDisplayMedia in an app page (the Clips web recorder) needs a source. Enumerate
            // and ask the user on every platform, never auto-selecting the first screen.
            browserSession.setDisplayMediaRequestHandler(
              (request, callback) => {
                let settled = false;
                const settle = (streams: Electron.Streams | null) => {
                  if (settled) return;
                  settled = true;
                  callback(streams);
                };
                const frame = request.frame;
                const requestOrigin = request.securityOrigin;
                // `fromFrame` maps the requesting frame back to its WebContents, which is the
                // only proof that the frame belongs to this session's live main frame.
                const contents = frame === null ? undefined : electronWebContents.fromFrame(frame);
                const stillOwnsRequest = () => {
                  if (frame === null || frame.isDestroyed()) return false;
                  if (contents === undefined || contents.isDestroyed()) return false;
                  if (contents.session !== browserSession) return false;
                  if (contents.mainFrame !== frame) return false;
                  return isLiveAppMainFrame({
                    webContents: contents,
                    browserSession,
                    appOrigin,
                    origins: [requestOrigin],
                    requestUrl: frame.url,
                    isMainFrame: true,
                    requestFrame: frame,
                    requireRequestUrl: true,
                  });
                };
                // A foreign frame, a same-origin iframe, a frame from another partition, or a
                // request that only wants audio (we capture video screens) is denied before any
                // enumeration runs.
                if (!request.userGesture || !request.videoRequested || !stillOwnsRequest()) {
                  settle({});
                  return;
                }
                const navigation = watchedNavigations(contents);
                const stillLive = () => !navigation.navigated() && stillOwnsRequest();
                const settleStreams = (streams: Electron.Streams | null) => {
                  navigation.dispose();
                  settle(streams);
                };
                const intent = frame === null ? undefined : consumeDisplayCaptureIntent(frame);
                if (intent?.surface === "monitor") {
                  if (intent.expired) {
                    settleStreams({});
                    return;
                  }
                  void desktopCapturer
                    .getSources({ types: ["screen"] })
                    .then((sources) => {
                      if (!stillLive()) {
                        settleStreams({});
                        return;
                      }
                      const source = sources.find(
                        (candidate) => candidate.display_id === intent.displayId,
                      );
                      if (!source) {
                        settleStreams({});
                        return;
                      }
                      settleStreams({
                        video: source,
                        ...(request.audioRequested && supportsSystemAudio
                          ? { audio: "loopback" }
                          : {}),
                      });
                    })
                    .catch(() => settleStreams({}));
                  return;
                }
                void desktopCapturer
                  .getSources({
                    types: intent?.surface === "window" ? ["window"] : ["screen", "window"],
                  })
                  .then((sources) => {
                    // Enumerating sources is async too; recheck before deciding anything.
                    if (!stillLive()) {
                      settleStreams({});
                      return;
                    }
                    if (sources.length === 0) {
                      settleStreams({});
                      return;
                    }
                    const chosen = new Promise<number>((resolve) => {
                      runFork(
                        electronDialog
                          .showMessageBox({
                            type: "question",
                            buttons: [...sources.map((source) => source.name), "Cancel"],
                            // Cancel is both the default and the Escape path.
                            defaultId: sources.length,
                            cancelId: sources.length,
                            message: "Choose what to share",
                            detail: "The app page asked to capture your screen.",
                          })
                          .pipe(
                            Effect.map(({ response }) => response),
                            Effect.orElseSucceed(() => sources.length),
                            Effect.flatMap((response) => Effect.sync(() => resolve(response))),
                            Effect.onInterrupt(() => Effect.sync(() => resolve(sources.length))),
                          ),
                      );
                    });
                    void chosen.then((response) => {
                      const source = sources[response];
                      // The frame may have navigated while the dialog was open; a stale choice
                      // must not bind capture to a page that is no longer the app document.
                      if (source === undefined || !stillLive()) {
                        settleStreams({});
                        return;
                      }
                      settleStreams({
                        video: source,
                        ...(request.audioRequested && supportsSystemAudio
                          ? { audio: "loopback" }
                          : {}),
                      });
                    });
                  })
                  .catch(() => settleStreams({}));
              },
              { useSystemPicker: false },
            );
          }
          const gatewayHeaders = usePreviewGatewayHeaders(browserSession);
          const clientHints = lowEntropyClientHints(process.versions.chrome, platform);
          const electronUserAgent = session.defaultSession.getUserAgent();
          // Electron adds client hints to subresources only; sites that compare them across a session reject navigations without them.
          browserSession.webRequest.onBeforeSendHeaders(
            { urls: ["http://*/*", "https://*/*"] },
            ({ url, method, resourceType, requestHeaders, webContentsId, frame }, callback) => {
              let next = gatewayHeaders({ url, requestHeaders });
              const handoffHeaders = Object.keys(next).filter(
                (name) => name.toLowerCase() === OAUTH_HANDOFF_HEADER.toLowerCase(),
              );
              if (handoffHeaders.length > 0) {
                next = { ...next };
                for (const name of handoffHeaders) delete next[name];
              }
              if (
                (resourceType === "mainFrame" || resourceType === "subFrame") &&
                !Object.keys(requestHeaders).some((name) => name.toLowerCase() === "sec-ch-ua") &&
                isPotentiallyTrustworthy(url)
              ) {
                next = { ...next, ...clientHints };
              }
              if (appOrigin !== undefined && isOAuthStartRequest(url, appOrigin)) {
                const handoffScheme = systemBrowserOAuthScheme();
                const accepted =
                  handoffScheme &&
                  webContentsId !== undefined &&
                  (resourceType === "mainFrame" ||
                    (resourceType === "xhr" &&
                      frame &&
                      frame === electronWebContents.fromId(webContentsId)?.mainFrame &&
                      URL.parse(frame.url)?.origin === appOrigin)) &&
                  recordGoogleStart(webContentsId, url);
                callback({
                  requestHeaders: accepted
                    ? { ...next, [OAUTH_HANDOFF_HEADER]: handoffScheme }
                    : next,
                });
                return;
              }
              if (appOrigin === "https://labs.agent-native.com" && localAppOrigin(url)) {
                void localAppRequestHeaders(
                  browserSession,
                  url,
                  next,
                  localPreviewMode,
                  method,
                ).then(
                  (headers) => callback({ requestHeaders: headers }),
                  () => callback({ cancel: true }),
                );
                return;
              }
              if (isGoogleSignInUrl(url)) {
                const name = Object.keys(next).find((key) => key.toLowerCase() === "user-agent");
                if (name !== undefined) next = { ...next, [name]: electronUserAgent };
              }
              callback(next === requestHeaders ? {} : { requestHeaders: next });
            },
          );
          if (appOrigin === "https://labs.agent-native.com") {
            browserSession.webRequest.onHeadersReceived(
              { urls: ["http://127.0.0.1:*/*"] },
              ({ url, responseHeaders }, callback) => {
                void localAppResponseHeaders(
                  browserSession,
                  url,
                  responseHeaders ?? {},
                  localPreviewMode,
                ).then(
                  (headers) => callback({ responseHeaders: headers }),
                  () => callback({ cancel: true }),
                );
              },
            );
          }
          return browserSession;
        },
        catch: (cause) =>
          new BrowserSessionCreationError({
            scope,
            partition,
            cause,
          }),
      }).pipe(
        Effect.flatMap((browserSession) =>
          loadCertificateTrust(browserSession).pipe(
            Effect.map((trust) => {
              certificateTrust.set(browserSession, trust);
              const next = new Map(sessions);
              next.set(partition, browserSession);
              if (appOrigin !== undefined) registeredAppPartitions.add(partition);
              return [browserSession, next] as const;
            }),
          ),
        ),
      );
    });
    if (appOrigin !== undefined && persistent) appSessionOpened(scope, result);
    return result;
  });

  return BrowserSession.of({
    getPartition,
    isPartition: (partition) => {
      const appPartition = [PREVIEW_PARTITION_PREFIX, PREVIEW_EPHEMERAL_PARTITION_PREFIX].some(
        (prefix) => partition.startsWith(`${prefix}agent-native-app-`),
      );
      if (appPartition) return registeredAppPartitions.has(partition);
      return (
        partition.startsWith(PREVIEW_PARTITION_PREFIX) ||
        partition.startsWith(PREVIEW_EPHEMERAL_PARTITION_PREFIX)
      );
    },
    getSession,
    clearCookies: Effect.fn("BrowserSession.clearCookies")(function* (partitions?) {
      const sessions = yield* SynchronizedRef.get(sessionsRef);
      const selected = selectSessions(sessions, partitions, registeredAppPartitions);
      for (const [, browserSession] of selected) forgetMediaDecisions(browserSession);
      yield* Effect.forEach(
        selected,
        ([partition, browserSession]) =>
          Effect.gen(function* () {
            const cleared = yield* Effect.tryPromise({
              try: () =>
                browserSession.clearStorageData({
                  storages: [
                    "cookies",
                    "localstorage",
                    "indexdb",
                    "serviceworkers",
                    "cachestorage",
                  ],
                }),
              catch: (cause) =>
                new BrowserSessionStorageClearError({
                  partition,
                  cause,
                }),
            }).pipe(Effect.result);
            // Approvals go even when the storage clear fails, since the user asked to forget them.
            yield* revokeCertificates(partition, browserSession);
            if (Result.isFailure(cleared)) return yield* cleared.failure;
          }),
        { concurrency: "unbounded", discard: true },
      );
    }),
    cookiesCleared: Effect.fn("BrowserSession.cookiesCleared")(function* (browserSession) {
      const sessions = yield* SynchronizedRef.get(sessionsRef);
      for (const [partition, candidate] of sessions) {
        if (candidate !== browserSession) continue;
        forgetMediaDecisions(browserSession);
        yield* revokeCertificates(partition, browserSession);
      }
    }),
    clearCache: Effect.fn("BrowserSession.clearCache")(function* (partitions?) {
      const sessions = yield* SynchronizedRef.get(sessionsRef);
      yield* Effect.forEach(
        selectSessions(sessions, partitions),
        ([partition, browserSession]) =>
          Effect.tryPromise({
            try: () => browserSession.clearCache(),
            catch: (cause) =>
              new BrowserSessionCacheClearError({
                partition,
                cause,
              }),
          }),
        { concurrency: "unbounded", discard: true },
      );
    }),
  });
}).pipe(Effect.withSpan("BrowserSession.make"));

export const layer = Layer.effect(BrowserSession, make);
