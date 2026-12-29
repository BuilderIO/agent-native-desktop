import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { AgentFeedbackMode } from "@t3tools/contracts/settings";
import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ModIdeaRequest } from "./ModIdeaRequest";

/**
 * Local QA pilot. The server answers with an offer only when T3CODE_MOD_IDEA_PILOT is on and it
 * refused source editing in this run itself, so everyone else gets nothing here.
 */
export function ModIdeaPilot(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** The latest run once it has settled; null while one is working. */
  readonly runId: RunId | null;
  readonly feedbackMode: AgentFeedbackMode;
}) {
  const { environmentId, threadId, runId } = props;
  const [optedOut, setOptedOut] = useLocalStorage(
    "t3code:mod-idea-opted-out",
    false,
    Schema.Boolean,
  );
  const ask = !optedOut && props.feedbackMode !== "off" && runId !== null;
  const offer = useEnvironmentQuery(
    ask ? serverEnvironment.modIdeaOffer({ environmentId, input: { threadId, runId } }) : null,
  ).data;
  const send = useAtomCommand(serverEnvironment.sendModIdea, { reportFailure: false });
  if (!ask || !offer) return null;
  return (
    <ModIdeaRequest
      key={JSON.stringify([environmentId, threadId, runId, offer.appId, offer.appName])}
      offer={offer}
      onOptOut={() => setOptedOut(true)}
      onSubmit={async (request) => {
        const result = await send({ environmentId, input: { threadId, runId, offer, ...request } });
        if (result._tag === "Success") return result.value;
        if (isAtomCommandInterrupted(result)) throw new Error("interrupted");
        throw squashAtomCommandFailure(result);
      }}
    />
  );
}
