import { encodeAppProfileId, LABS_WORKSPACE_ID } from "@agent-native/shell/appProfile";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { resolveBackgroundAppScope } from "../native/AppSessionBindings.ts";
import { BrowserSession } from "../preview/BrowserSession.ts";
import { WebContentsView } from "electron";
import { createCommunityTransport, labsView } from "./TeamModTransport.ts";

export const communityTransport = Effect.fn("desktop.communityTransport")(function* (
  environmentFile: string,
) {
  const context = yield* Effect.context<never>();
  const sessions = yield* BrowserSession;
  const fs = yield* FileSystem.FileSystem;
  const profile = encodeAppProfileId(LABS_WORKSPACE_ID, "dispatch");
  return createCommunityTransport(async () => {
    const scope = await resolveBackgroundAppScope(undefined, profile, () =>
      Effect.runPromiseWith(context)(fs.readFileString(environmentFile)),
    );
    return Effect.runPromiseWith(context)(sessions.getSession(scope, true, "agent-native-app"));
  }, labsView(WebContentsView));
});
