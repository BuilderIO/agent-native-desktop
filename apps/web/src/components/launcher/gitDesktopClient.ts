import { source } from "./sourceClient";

/** The preview is built in only when explicitly enabled; shipped builds never list it. */
export const gitDesktopPreview = import.meta.env.VITE_AGENT_NATIVE_GIT_PREVIEW === "1";

export interface GitDesktopRevision {
  readonly headSha: string;
  readonly branch: string | null;
  readonly commitSha: string | null;
  /** The object id of the file text the person selected from. */
  readonly blobSha: string | null;
}

export interface GitDesktopAgent {
  readonly handle: string;
  readonly name: string;
}

export interface GitDesktopSelection {
  readonly kind: "hunk" | "line";
  readonly repoPath: string;
  readonly repoName: string;
  readonly revision: GitDesktopRevision;
  readonly filePath: string;
  readonly hunkHeader: string;
  readonly side: "old" | "new";
  readonly startLine: number;
  readonly endLine: number;
  readonly hunkText: string;
  readonly truncated: boolean;
}

export interface GitDesktopReview {
  readonly mode: "since-last-pass" | "full";
  readonly note: string | null;
  readonly files: readonly { readonly status: string; readonly path: string }[];
  readonly patch: string;
  readonly truncated: boolean;
}

export interface GitDesktopRequest {
  readonly id: string;
  readonly kind: "ask-hunk" | "ask-line" | "review-since-last-pass";
  readonly createdAt: number;
  readonly selection: GitDesktopSelection | null;
  readonly repoPath: string;
  readonly repoName: string;
  readonly review: GitDesktopReview | null;
  /** The person's own question, for ask-hunk and ask-line. */
  readonly question: string | null;
  /** The one agent the person chose; the launcher never substitutes another. */
  readonly agent: GitDesktopAgent | null;
}

export type GitDesktopRequestStatus = "delivered" | "answered" | "failed";

export interface GitDesktopFinding {
  readonly id: string;
  readonly repoPath: string;
  readonly filePath: string;
  readonly side: "old" | "new";
  readonly line: number;
  readonly severity: "info" | "warning" | "error";
  readonly title: string;
  readonly body: string;
}

export interface GitDesktopContext {
  readonly app: { readonly name: string; readonly version: string };
  readonly repository: { readonly path: string; readonly name: string } | null;
  readonly selection: GitDesktopSelection | null;
  readonly pendingRequests: number;
  /** Questions the person withdrew after the launcher claimed them. */
  readonly cancelled?: readonly string[];
  readonly findingCount: number;
  readonly lastPass: {
    readonly headSha: string;
    readonly treeSha: string;
    readonly at: number;
  } | null;
}

export interface GitDesktopStatus {
  readonly supported: boolean;
  readonly installed: boolean;
  readonly version: string | null;
  readonly revision: string | null;
  readonly appPath: string | null;
  readonly running: boolean;
  readonly bridge: GitDesktopContext | null;
  readonly unavailable: string | null;
  /** The installed build predates this launcher's protocol and must be rebuilt. */
  readonly outdated?: boolean;
}

export async function gitStatus(): Promise<GitDesktopStatus> {
  const reply = await source({ action: "gitStatus" });
  if (!reply.git) throw new Error("Missing Agent Native Git status.");
  return reply.git;
}

export async function gitInstall(): Promise<GitDesktopStatus> {
  const reply = await source({ action: "gitInstall" });
  if (!reply.git) throw new Error("Missing Agent Native Git install result.");
  return reply.git;
}

export async function gitLaunch(repo?: string): Promise<GitDesktopStatus> {
  const reply = await source({ action: "gitLaunch", ...(repo ? { gitRepo: repo } : {}) });
  if (!reply.git) throw new Error("Missing Agent Native Git launch result.");
  return reply.git;
}

export async function gitRemove(): Promise<GitDesktopStatus> {
  const reply = await source({ action: "gitRemove" });
  if (!reply.git) throw new Error("Missing Agent Native Git remove result.");
  return reply.git;
}

export async function gitAction(
  action: string,
  params?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const reply = await source({
    action: "gitAction",
    gitAction: action,
    ...(params ? { gitParams: params } : {}),
  });
  if (!reply.gitResult) throw new Error("Missing Agent Native Git action result.");
  return reply.gitResult;
}
