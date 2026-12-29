import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Schema from "effect/Schema";

import {
  composerDraftHasUserContent,
  setupDraftId,
  useComposerDraftStore,
} from "~/composerDraftStore";
import { readLocalStorageValue, writeLocalStorageValue } from "~/hooks/useLocalStorage";
import { threadSelection } from "~/launcherThreadTabs";
import { trackDesktopEvent } from "~/lib/analytics";
import { focusComposerOnceVisible } from "~/lib/focusComposerOnceVisible";

const KEY = "agent-native:first-prompt";
/** As long as an interrupted Get can still go on. A later Get of the app is a new request. */
const LIFETIME_MS = 60 * 60_000;

const FirstPrompt = Schema.NullOr(
  Schema.Struct({
    appId: Schema.String,
    prompt: Schema.String,
    chosenAt: Schema.Number,
    /** The chat whose message box holds it, once the app is installed. */
    thread: Schema.optionalKey(Schema.String),
  }),
);
const read = () => readLocalStorageValue(KEY, null, FirstPrompt);
const write = (value: typeof FirstPrompt.Type) =>
  writeLocalStorageValue(KEY, value, null, FirstPrompt);

/** Saved, so it still arrives when the app is quit during the install. */
export function rememberFirstPrompt(appId: string, prompt: string) {
  write({ appId, prompt, chosenAt: Date.now() });
}

/** Puts the prompt in the new app's chat for the person to send. Text of theirs there or on the setup page wins. */
export function showFirstPrompt(appId: string, ref: ScopedThreadRef) {
  const saved = read();
  if (!saved || saved.thread || saved.appId !== appId) return;
  const drafts = useComposerDraftStore.getState();
  if (
    Date.now() - saved.chosenAt > LIFETIME_MS ||
    [ref, setupDraftId(ref.environmentId, appId)].some((box) =>
      composerDraftHasUserContent(drafts.getComposerDraft(box)),
    )
  )
    return write(null);
  const thread = scopedThreadKey(ref);
  write({ ...saved, thread });
  drafts.setPrompt(ref, saved.prompt);
  focusComposerOnceVisible(() => threadSelection.current === thread);
}

/** Reports that the first message in that chat went out and whether it was changed, not its words. */
export function reportFirstPrompt(thread: string, sent: string) {
  const saved = read();
  if (saved?.thread !== thread) return;
  write(null);
  trackDesktopEvent("onboarding.first_prompt_sent", {
    source: "welcome",
    appId: saved.appId,
    promptEdited: sent.trim() !== saved.prompt.trim(),
  });
}
