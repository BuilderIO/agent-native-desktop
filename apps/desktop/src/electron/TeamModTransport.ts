// oxlint-disable effecttsgo/global-timers -- Per-request deadline on an Electron view callback, outside any Effect fiber.
import { observeLabsSession } from "./LabsSession.ts";
import type { Session } from "electron";
import { LABS_ORIGIN } from "@agent-native/shell/appProfile";
import type { TeamHttpResponse, TeamTransport } from "./TeamModClient.ts";

/** Production base path of the Labs Dispatch team-mods service. */
export const TEAM_MODS_PATH = "/dispatch/_agent-native/team-mods";
/** A first-party JSON page on the same origin. The service request runs from inside it. */
const FIRST_PARTY_PAGE = `${LABS_ORIGIN}/dispatch/_agent-native/auth/session`;
const WORLD_ID = 1002;
const TIMEOUT_MS = 20_000;

/** The one expression that runs inside the page. Everything variable is JSON, never concatenated code. */
export function teamFetchScript(
  request: {
    readonly method: string;
    readonly path: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly body?: unknown;
  },
  personal = false,
): string {
  const init = {
    method: request.method,
    headers: request.headers,
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
  };
  return `fetch(${JSON.stringify(`${personal ? "/dispatch/_agent-native/personal-apps" : TEAM_MODS_PATH}${request.path}`)},${JSON.stringify(init)}).then(async r=>({status:r.status,text:(await r.text()).slice(0,4194304)}))`;
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Talks to the real Labs service with the signed-in Dispatch session. A main-process fetch has no
 * top-level site, so Chromium omits the partitioned session cookies. Loading a first-party page in
 * a hidden view and fetching from inside it keeps the cookie partition intact.
 */
export function createLabsTeamTransport(
  getSession: () => Promise<Session>,
  createView: (session: Session) => {
    readonly webContents: Electron.WebContents;
  },
  personal = false,
): TeamTransport {
  async function attempt(
    request: Parameters<TeamTransport>[0],
    retryable: boolean,
    listing: boolean,
    timeoutMs: number,
  ): Promise<TeamHttpResponse | undefined> {
    const session = await getSession();
    const { webContents } = createView(session);
    try {
      webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      webContents.on("will-redirect", (event) => event.preventDefault());
      webContents.on("will-navigate", (event) => event.preventDefault());
      const readSession = observeLabsSession(webContents, FIRST_PARTY_PAGE);
      const run = (async () => {
        try {
          await webContents.loadURL(FIRST_PARTY_PAGE, { extraHeaders: "Cache-Control: no-cache" });
        } catch (error) {
          if (retryable) return undefined;
          throw error;
        }
        if (webContents.getURL() !== FIRST_PARTY_PAGE) throw new Error("Labs is unavailable.");
        const response = webContents.executeJavaScriptInIsolatedWorld(WORLD_ID, [
          {
            code: teamFetchScript(
              {
                method: request.method,
                path: request.path,
                headers: request.headers ?? {},
                ...(request.body === undefined ? {} : { body: request.body }),
              },
              personal,
            ),
          },
        ]);
        const reply: unknown = await response.catch((error: unknown) => {
          if (retryable) return undefined;
          throw error;
        });
        if (reply === undefined && retryable) return undefined;
        const { status, text } = (reply ?? {}) as { status?: unknown; text?: unknown };
        if (typeof status !== "number") throw new Error("Labs is unavailable.");
        // Only a confirmed expired session should clear the cached library.
        if (listing && status === 401 && (await readSession()).status !== "signed-out") {
          return { status: 503, json: undefined };
        }
        return { status, json: parse(typeof text === "string" ? text : "") };
      })();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<undefined>((resolve, reject) => {
        timer = setTimeout(() => {
          if (retryable) resolve(undefined);
          else reject(new Error("Labs took too long to answer."));
        }, timeoutMs);
      });
      try {
        return await Promise.race([run, timeout]);
      } finally {
        clearTimeout(timer);
      }
    } finally {
      if (!webContents.isDestroyed()) webContents.close();
    }
  }
  return async (request) => {
    if (!request.path.startsWith("/") || request.path.includes("..")) throw new Error("Bad path");
    // A cold Dispatch view can fail before the first list reaches Labs. Only replay discovery.
    const listing =
      request.method === "GET" && (request.path === "/list" || request.path.startsWith("/list?"));
    const timeoutMs = listing ? TIMEOUT_MS / 2 : TIMEOUT_MS;
    if (listing) {
      const first = await attempt(request, true, listing, timeoutMs);
      if (first && ![502, 503, 504].includes(first.status)) return first;
    }
    const result = await attempt(request, false, listing, timeoutMs);
    if (!result) throw new Error("Labs is unavailable.");
    return result;
  };
}
