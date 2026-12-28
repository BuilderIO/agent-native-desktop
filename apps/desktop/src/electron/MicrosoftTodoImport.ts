import { msg } from "gt-i18n";
import { m } from "../i18n/messages.ts";
import { createPkce, listenForCode } from "./OAuthLoopback.ts";

// Super Productivity 20.3.2, ms-todo-import/src/ui/oauth-config.ts (public native client).
const clientId = "e5c744c8-8f76-48fd-a834-84c37f8b379e";
const authority = "https://login.microsoftonline.com/common/oauth2/v2.0";
const scope = "Tasks.Read";
const lists = "https://graph.microsoft.com/v1.0/me/todo/lists";
const refused = msg(
  "Microsoft didn't accept the sign-in. Export your tasks from To Do instead, or try again later.",
);
const cancelled = msg("Sign-in was cancelled.");
const readFailed = msg("Could not read your Microsoft To Do lists. Try again later.");
const headers = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'",
  "X-Content-Type-Options": "nosniff",
};

interface Options {
  readonly openExternal: (url: string) => Promise<boolean>;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

async function readLists(request: typeof fetch, token: string, signal: AbortSignal) {
  async function pages(first: string) {
    const endpoint = new URL(first);
    let next: unknown = first;
    const items: unknown[] = [];
    const seen = new Set<string>();
    while (next !== undefined && next !== null) {
      if (typeof next !== "string" || seen.has(next)) throw new Error(readFailed);
      seen.add(next);
      const url = new URL(next);
      // Paging may change the query, never the endpoint that receives the bearer.
      if (
        url.origin !== endpoint.origin ||
        url.pathname.split("/").length !== endpoint.pathname.split("/").length ||
        decodeURIComponent(url.pathname) !== decodeURIComponent(endpoint.pathname) ||
        url.username ||
        url.password ||
        url.hash
      )
        throw new Error(readFailed);
      signal.throwIfAborted();
      const response = await request(url.href, {
        signal,
        redirect: "error",
        credentials: "omit",
        headers: { Authorization: "Bearer " + token },
      });
      if (!response.ok) throw new Error(readFailed);
      const page: unknown = await response.json();
      if (!page || typeof page !== "object" || !("value" in page) || !Array.isArray(page.value))
        throw new Error(readFailed);
      for (const item of page.value) items.push(item);
      next = "@odata.nextLink" in page ? page["@odata.nextLink"] : undefined;
    }
    return items;
  }
  const rows = await pages(lists);
  const tasksByListId: Record<string, unknown[]> = Object.create(null);
  for (const row of rows) {
    if (
      !row ||
      typeof row !== "object" ||
      !("id" in row) ||
      typeof row.id !== "string" ||
      !row.id ||
      row.id === "." ||
      row.id === ".."
    )
      throw new Error(readFailed);
    tasksByListId[row.id] = await pages(
      lists +
        "/" +
        encodeURIComponent(row.id) +
        "/tasks?$filter=status%20ne%20'completed'&$expand=checklistItems",
    );
  }
  return { lists: rows, tasksByListId };
}

export function createMicrosoftTodoImport(options: Options) {
  const request = options.fetch ?? fetch;
  const timeout = options.timeoutMs ?? 300_000;
  let active: { id: string; controller: AbortController } | undefined;
  function cancel(id?: string) {
    if (active && (!id || active.id === id)) {
      active.controller.abort();
      active = undefined;
    }
  }
  async function start(id: string, owner: AbortSignal) {
    if (active)
      return Response.json(
        { error: m(msg("A Microsoft sign-in is already in progress.")) },
        { status: 409, headers },
      );
    const flow = { id, controller: new AbortController() };
    active = flow;
    const deadline = AbortSignal.timeout(timeout);
    const signal = AbortSignal.any([deadline, owner, flow.controller.signal]);
    let message: typeof refused | typeof readFailed = refused;
    try {
      const { state, verifier, challenge } = createPkce();
      const { port, code } = await listenForCode(state, signal, "/", undefined, () => m(refused));
      signal.throwIfAborted();
      const redirect_uri = "http://127.0.0.1:" + port;
      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri,
        scope,
        state,
        response_type: "code",
        prompt: "select_account",
        code_challenge: challenge,
        code_challenge_method: "S256",
      });
      // A stalled browser launch must not outlive the attempt.
      const opened = options.openExternal(authority + "/authorize?" + params).then((ok) => {
        if (!ok) throw new Error(refused);
      });
      const authorizationCode = await Promise.race([code, opened.then(() => code)]);
      signal.throwIfAborted();
      const result = await request(authority + "/token", {
        method: "POST",
        signal,
        redirect: "error",
        credentials: "omit",
        body: new URLSearchParams({
          client_id: clientId,
          grant_type: "authorization_code",
          code: authorizationCode,
          redirect_uri,
          code_verifier: verifier,
          scope,
        }),
      });
      if (!result.ok) throw new Error(refused);
      const tokens: unknown = await result.json();
      if (
        !tokens ||
        typeof tokens !== "object" ||
        !("access_token" in tokens) ||
        typeof tokens.access_token !== "string" ||
        !tokens.access_token
      )
        throw new Error(refused);
      message = readFailed;
      // No stored session or refresh token. Only task data crosses the protocol.
      const data = await readLists(request, tokens.access_token, signal);
      signal.throwIfAborted();
      return Response.json(data, { headers });
    } catch {
      return Response.json(
        {
          error: deadline.aborted
            ? m(msg("The Microsoft To Do import timed out. Try again."))
            : m(signal.aborted ? cancelled : message),
        },
        { status: 400, headers },
      );
    } finally {
      if (active === flow) cancel();
    }
  }
  return { start, cancel };
}
