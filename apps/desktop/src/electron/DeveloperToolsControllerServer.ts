// oxlint-disable effecttsgo/node-builtin-import -- Loopback controller server runs strictly inside Electron main.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodePath from "node:path";
import type {
  DeveloperToolAppId,
  DeveloperToolDockMode,
  DeveloperToolPresentation,
  DeveloperToolViewportPreset,
  StorybookStoryEntry,
} from "./DeveloperToolsContract.ts";

export const DEVELOPER_TOOL_TOKEN_HEADER = "x-agent-native-launch";

const MAX_STATIC_BYTES = 256 * 1024;
const MAX_JSON_BODY_BYTES = 16 * 1024;

const STRICT_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

const ALLOWED_STATIC_FILES: Readonly<
  Record<string, { readonly file: string; readonly contentType: string }>
> = {
  "/": { file: "index.html", contentType: "text/html; charset=utf-8" },
  "/index.html": { file: "index.html", contentType: "text/html; charset=utf-8" },
  "/styles.css": { file: "styles.css", contentType: "text/css; charset=utf-8" },
  "/app.js": { file: "app.js", contentType: "application/javascript; charset=utf-8" },
};

export interface DeveloperToolControllerState {
  readonly appId: DeveloperToolAppId;
  readonly connected: boolean;
  readonly presentation: DeveloperToolPresentation;
  readonly dockMode: DeveloperToolDockMode;
  readonly activeUrl: string | null;
  readonly lastUrl: string;
  readonly enabledMods: readonly string[];
  readonly viewport: DeveloperToolViewportPreset;
  readonly storyCount?: number | undefined;
  readonly stories?: readonly StorybookStoryEntry[] | undefined;
  readonly activeStoryId?: string | undefined;
}

export interface DeveloperToolViewportCheckEntry {
  readonly viewport: DeveloperToolViewportPreset;
  /** Actual CSS pixel width the page was laid out at. */
  readonly width: number;
  /** Laid-out width of the main child frame (the Storybook story preview), when there is one. */
  readonly frameWidth?: number | undefined;
  /** Pixels the page or story scrolls sideways beyond that width; 0 means it fits. */
  readonly overflowPx: number;
  /** False when the content could not be measured; never treat that as a fit. */
  readonly checked: boolean;
  /** Plain-language reason when checked is false. */
  readonly reason?: string | undefined;
  readonly offenders: readonly { readonly selector: string; readonly overflowPx: number }[];
}

export interface DeveloperToolConnectPayload {
  readonly url: string;
  readonly dockMode?: DeveloperToolDockMode | undefined;
  readonly presentation?: DeveloperToolPresentation | undefined;
}

export interface StarterStoryEntry {
  readonly filename: string;
  readonly content: string;
}

export interface DeveloperToolControllerHandlers {
  readonly getState: () => DeveloperToolControllerState;
  readonly onConnect: (
    payload: DeveloperToolConnectPayload,
  ) => Promise<DeveloperToolControllerState>;
  readonly onDisconnect: () => Promise<DeveloperToolControllerState>;
  readonly onReload: () => Promise<DeveloperToolControllerState>;
  readonly onDock?: (dockMode: DeveloperToolDockMode) => Promise<DeveloperToolControllerState>;
  readonly onViewport?: (
    viewport: DeveloperToolViewportPreset,
  ) => Promise<DeveloperToolControllerState>;
  readonly onSelectStory?: (storyId: string) => Promise<DeveloperToolControllerState>;
  readonly onViewportCheck?: () => Promise<{
    readonly state: DeveloperToolControllerState;
    readonly check: readonly DeveloperToolViewportCheckEntry[];
  }>;
}

export interface DeveloperToolControllerServer {
  readonly origin: string;
  readonly url: string;
  readonly port: number;
  readonly token: string;
  close(): Promise<void>;
}

function tokensEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  return bufA.length === bufB.length && NodeCrypto.timingSafeEqual(bufA, bufB);
}

async function readRegularTextNoFollow(filePath: string, limit: number): Promise<string> {
  const info = await NodeFSP.lstat(filePath);
  if (!info.isFile() || info.isSymbolicLink() || info.size > limit) {
    throw new Error("Invalid asset file.");
  }
  const { O_RDONLY, O_NOFOLLOW } = NodeFSP.constants;
  await using handle = await NodeFSP.open(filePath, O_RDONLY | (O_NOFOLLOW ?? 0));
  const opened = await handle.stat();
  if (!opened.isFile() || opened.size > limit) {
    throw new Error("Invalid asset file.");
  }
  const buf = Buffer.alloc(opened.size);
  const { bytesRead } = await handle.read(buf, 0, opened.size, 0);
  return buf.subarray(0, bytesRead).toString("utf8");
}

async function loadStarterStories(
  starterStoriesDir?: string,
): Promise<readonly StarterStoryEntry[]> {
  if (!starterStoriesDir) return [];
  const entries = await NodeFSP.readdir(starterStoriesDir, { withFileTypes: true }).catch(() => []);
  const names = entries
    .filter(
      (entry) =>
        entry.isFile() &&
        !entry.isSymbolicLink() &&
        /^[A-Za-z0-9._-]+\.stories\.tsx$/.test(entry.name),
    )
    .map((entry) => entry.name)
    .toSorted();
  const stories: StarterStoryEntry[] = [];
  for (const filename of names) {
    const content = await readRegularTextNoFollow(
      NodePath.join(starterStoriesDir, filename),
      MAX_STATIC_BYTES,
    ).catch(() => null);
    if (content !== null) stories.push({ filename, content });
  }
  return stories;
}

async function readJsonBody(request: NodeHttp.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : (chunk as Buffer);
    size += buf.length;
    if (size > MAX_JSON_BODY_BYTES) {
      throw new Error("Request body too large.");
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Expected a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

function sendJson(response: NodeHttp.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(Buffer.byteLength(body, "utf8")),
    "content-security-policy": STRICT_CSP,
    "x-content-type-options": "nosniff",
    "cache-control": "no-store",
  });
  response.end(body);
}

export async function startDeveloperToolControllerServer(options: {
  readonly uiDir: string;
  readonly starterStoriesDir?: string | undefined;
  readonly handlers: DeveloperToolControllerHandlers;
}): Promise<DeveloperToolControllerServer> {
  const token = NodeCrypto.randomBytes(32).toString("hex");
  const sockets = new Set<NodeNet.Socket>();
  const uiRoot = await NodeFSP.realpath(options.uiDir);

  let boundPort = 0;
  let boundOrigin = "";

  const server = NodeHttp.createServer((request, response) => {
    void (async () => {
      try {
        const host = request.headers.host;
        if (host !== `127.0.0.1:${boundPort}`) {
          sendJson(response, 403, { error: "Invalid host." });
          return;
        }
        const presentedToken = request.headers[DEVELOPER_TOOL_TOKEN_HEADER];
        if (typeof presentedToken !== "string" || !tokensEqual(presentedToken, token)) {
          sendJson(response, 403, { error: "Unauthorized request." });
          return;
        }

        const method = request.method ?? "GET";
        const parsedUrl = new URL(request.url ?? "/", boundOrigin);
        const pathname = parsedUrl.pathname;

        if (method === "GET") {
          if (pathname === "/api/state") {
            sendJson(response, 200, options.handlers.getState());
            return;
          }
          if (pathname === "/api/starter-stories") {
            const stories = await loadStarterStories(options.starterStoriesDir);
            sendJson(response, 200, { stories });
            return;
          }
          const staticEntry = ALLOWED_STATIC_FILES[pathname];
          if (!staticEntry) {
            sendJson(response, 404, { error: "Not found." });
            return;
          }
          const filePath = NodePath.join(uiRoot, staticEntry.file);
          const content = await readRegularTextNoFollow(filePath, MAX_STATIC_BYTES);
          response.writeHead(200, {
            "content-type": staticEntry.contentType,
            "content-length": String(Buffer.byteLength(content, "utf8")),
            "content-security-policy": STRICT_CSP,
            "x-content-type-options": "nosniff",
            "cache-control": "no-store",
          });
          response.end(content);
          return;
        }

        if (method === "POST") {
          if (request.headers.origin !== boundOrigin) {
            sendJson(response, 403, { error: "Cross-origin requests are not allowed." });
            return;
          }
          const contentType = request.headers["content-type"] ?? "";
          if (!contentType.toLowerCase().startsWith("application/json")) {
            sendJson(response, 415, { error: "Expected application/json." });
            return;
          }
          const body = await readJsonBody(request);

          if (pathname === "/api/connect") {
            const url = typeof body.url === "string" ? body.url : "";
            const dockMode =
              body.dockMode === "bottom" || body.dockMode === "right" ? body.dockMode : undefined;
            const presentation =
              body.presentation === "window" || body.presentation === "tab"
                ? body.presentation
                : undefined;
            const state = await options.handlers.onConnect({ url, dockMode, presentation });
            sendJson(response, 200, state);
            return;
          }
          if (pathname === "/api/disconnect") {
            const state = await options.handlers.onDisconnect();
            sendJson(response, 200, state);
            return;
          }
          if (pathname === "/api/reload") {
            const state = await options.handlers.onReload();
            sendJson(response, 200, state);
            return;
          }
          if (pathname === "/api/dock" && options.handlers.onDock) {
            const dockMode = body.dockMode === "bottom" ? "bottom" : "right";
            const state = await options.handlers.onDock(dockMode);
            sendJson(response, 200, state);
            return;
          }
          if (pathname === "/api/viewport" && options.handlers.onViewport) {
            const viewport: DeveloperToolViewportPreset =
              body.viewport === "mobile" || body.viewport === "tablet" ? body.viewport : "desktop";
            const state = await options.handlers.onViewport(viewport);
            sendJson(response, 200, state);
            return;
          }
          if (pathname === "/api/viewport-check" && options.handlers.onViewportCheck) {
            const { state, check } = await options.handlers.onViewportCheck();
            sendJson(response, 200, { ...state, check });
            return;
          }
          if (pathname === "/api/story" && options.handlers.onSelectStory) {
            const storyId = typeof body.storyId === "string" ? body.storyId : "";
            const state = await options.handlers.onSelectStory(storyId);
            sendJson(response, 200, state);
            return;
          }
          sendJson(response, 404, { error: "Not found." });
          return;
        }

        sendJson(response, 405, { error: "Method not allowed." });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Operation failed.";
        const status =
          error &&
          typeof error === "object" &&
          "statusCode" in error &&
          typeof error.statusCode === "number"
            ? error.statusCode
            : 400;
        if (!response.headersSent) sendJson(response, status, { error: message });
      }
    })();
  });

  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Could not bind loopback controller server.");
  }
  boundPort = address.port;
  boundOrigin = `http://127.0.0.1:${boundPort}`;

  let closed = false;
  async function close(): Promise<void> {
    if (closed) return;
    closed = true;
    for (const socket of sockets) socket.destroy();
    sockets.clear();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  return {
    origin: boundOrigin,
    url: `${boundOrigin}/`,
    port: boundPort,
    token,
    close,
  };
}
