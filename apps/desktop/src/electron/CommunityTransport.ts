import { encodeAppProfileId, LABS_ORIGIN, LABS_WORKSPACE_ID } from "@agent-native/shell/appProfile";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { resolveBackgroundAppScope } from "../native/AppSessionBindings.ts";
import { BrowserSession } from "../preview/BrowserSession.ts";
import type { CommunityTransport } from "./CommunityApps.ts";

export const communityTransport = Effect.fn("desktop.communityTransport")(function* (
  environmentFile: string,
) {
  const context = yield* Effect.context<never>();
  const sessions = yield* BrowserSession;
  const fs = yield* FileSystem.FileSystem;
  const profile = encodeAppProfileId(LABS_WORKSPACE_ID, "dispatch");
  const request: CommunityTransport = async ({ method, path, headers, body }) => {
    const scope = await resolveBackgroundAppScope(undefined, profile, () =>
      Effect.runPromiseWith(context)(fs.readFileString(environmentFile)),
    );
    const session = await Effect.runPromiseWith(context)(
      sessions.getSession(scope, true, "agent-native-app"),
    );
    const url = new URL("/dispatch" + path, LABS_ORIGIN);
    if (
      ![
        "/dispatch/_agent-native/community-apps",
        "/dispatch/_agent-native/community-apps/report",
        "/dispatch/_agent-native/community-apps/revocations",
        "/dispatch/_agent-native/community-mod-review",
        "/dispatch/_agent-native/community-mod-review/report",
        "/dispatch/_agent-native/community-mod-review/revocations",
      ].includes(url.pathname)
    )
      throw new Error("Unknown Apps & Mods endpoint.");
    const response = await session.fetch(url.href, {
      method,
      headers: { ...headers, "X-Agent-Native-CSRF": "1" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      credentials: "include",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(30000),
    });
    const json: unknown = await response.json().catch(() => null);
    return { status: response.status, json };
  };
  return request;
});
