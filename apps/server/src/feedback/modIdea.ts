import * as NodeOS from "node:os";

import {
  FeedbackIdeaRefusedError,
  modIdeaPreview,
  type AgentFeedbackModIdeaOffer,
  type AgentFeedbackModIdeaOfferInput,
  type AgentFeedbackModIdeaSendInput,
} from "@t3tools/contracts/agentFeedback";
import { type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

import { storeSearchCatalog } from "../agentNativeApps/storeSearch.ts";
import * as Settings from "../serverSettings.ts";
import { FeedbackStorageError } from "./FeedbackReport.ts";
import * as Store from "./FeedbackStore.ts";
import { scrubFeedback } from "@t3tools/shared/telemetryScrub";

// Unsupported source editing this server refused, by run. In memory: after a restart, no offer.
const gaps = new Map<RunId, { readonly threadId: ThreadId; readonly appId: string }>();

export const recordModIdeaGap = (runId: RunId, threadId: ThreadId, appId: string) => {
  gaps.delete(runId);
  gaps.set(runId, { threadId, appId });
  if (gaps.size > 100) gaps.delete(gaps.keys().next().value!);
};

const publicApp = (appId: string) => storeSearchCatalog.find((app) => app.id === appId);

/** The local QA switch. Off unless the person running this server sets it. */
const pilotEnabled = Config.Boolean("T3CODE_MOD_IDEA_PILOT").pipe(
  Config.withDefault(false),
  Effect.orElseSucceed(() => false),
);

const gapFor = Effect.fn("ModIdea.gapFor")(function* (input: AgentFeedbackModIdeaOfferInput) {
  if (!(yield* pilotEnabled)) return undefined;
  const gap = gaps.get(input.runId);
  return gap?.threadId === input.threadId ? publicApp(gap.appId) : undefined;
});

export const modIdeaOffer = Effect.fn("ModIdea.offer")(function* (
  input: AgentFeedbackModIdeaOfferInput,
) {
  const app = yield* gapFor(input);
  if (app === undefined) return null;
  const settings = yield* Settings.ServerSettingsService;
  const off = yield* settings.getSettings.pipe(
    Effect.map(({ agentFeedback }) => agentFeedback.mode === "off"),
    Effect.orElseSucceed(() => true),
  );
  return off ? null : ({ appId: app.id, appName: app.name } satisfies AgentFeedbackModIdeaOffer);
});

/**
 * Sends a mod idea the person wrote for a public app in Apps & Mods. Refuses anything the person did not
 * preview as it is: an unknown or private app, an idea that needs scrubbing.
 */
export const submitModIdea = Effect.fn("ModIdea.submit")(function* (input: {
  readonly requestId: string;
  readonly appId: string;
  readonly idea: string;
}) {
  const settings = yield* Settings.ServerSettingsService;
  const store = yield* Store.FeedbackStore;
  const { agentFeedback } = yield* settings.getSettings.pipe(
    Effect.mapError((cause) => new FeedbackStorageError({ cause })),
  );
  // Off refuses before anything is read or stored; the store applies the rule again under lock.
  yield* Store.allowedBy(agentFeedback.mode, true, "user").pipe(
    // The person asked, so When I ask never refuses it.
    Effect.catchTags({ FeedbackNotRequestedError: Effect.die }),
  );
  const app = publicApp(input.appId);
  if (app === undefined) return yield* new FeedbackIdeaRefusedError({ reason: "unknown_app" });
  const preview = modIdeaPreview(app.name, input.idea);
  if (preview === null || input.requestId.trim() === "") {
    return yield* new FeedbackIdeaRefusedError({ reason: "invalid_idea" });
  }
  // The person saw this text. A send that scrubbing would change is not what they approved.
  const scrubbed = scrubFeedback(preview.expected, [
    NodeOS.homedir(),
    NodeOS.userInfo().username,
    NodeOS.hostname(),
  ]);
  if (scrubbed !== preview.expected) {
    return yield* new FeedbackIdeaRefusedError({ reason: "private_details" });
  }
  return yield* store.storeIdea({ id: `idea:${input.requestId.trim()}`, preview });
});

/** The desktop app's Send. The server names the app from its own record of the refusal. */
export const sendModIdea = Effect.fn("ModIdea.send")(function* (
  input: AgentFeedbackModIdeaSendInput,
) {
  const app = yield* gapFor(input);
  if (app === undefined || app.id !== input.offer.appId || app.name !== input.offer.appName) {
    return yield* new FeedbackIdeaRefusedError({ reason: "unavailable" });
  }
  return yield* submitModIdea({ requestId: input.requestId, appId: app.id, idea: input.idea }).pipe(
    Effect.catchTags({
      FeedbackOffError: () => new FeedbackIdeaRefusedError({ reason: "unavailable" }),
      FeedbackStorageError: () => new FeedbackIdeaRefusedError({ reason: "failed" }),
    }),
  );
});
