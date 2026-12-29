import { createBrowserApprovalEnvironmentAtoms } from "@t3tools/client-runtime/state/browserApprovals";
import type {
  BrowserApprovalDecision,
  BrowserPendingApproval,
} from "@t3tools/contracts/browserApproval";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { Button } from "../../components/ui/Button";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { ApprovalCard } from "../threads/ApprovalCard";

const browserApprovals = createBrowserApprovalEnvironmentAtoms(connectionAtomRuntime);

export function BrowserApprovalCard({
  threadRef,
  canOperate,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly canOperate: boolean;
}) {
  const { environments } = useEnvironments();
  const { environmentId, threadId } = threadRef;
  const environment = environments.find((entry) => entry.environmentId === environmentId);
  const enabled = environment?.serverConfig?.settings.aiBrowserEnabled === true;
  const { data } = useEnvironmentQuery(
    enabled ? browserApprovals.state({ environmentId, input: {} }) : null,
  );
  const approval = data?.pending.find(
    (entry) => entry.threadId === threadId && entry.kind !== "credential",
  );
  const respond = useAtomCommand(browserApprovals.respond);
  if (approval === undefined) return null;

  return (
    <View className="shrink-0 px-4 pb-3">
      <BrowserApprovalPrompt
        key={approval.approvalId}
        approval={approval}
        canOperate={canOperate}
        onRespond={(decision) =>
          respond({ environmentId, input: { threadId, approvalId: approval.approvalId, decision } })
        }
      />
    </View>
  );
}

function BrowserApprovalPrompt({
  approval,
  canOperate,
  onRespond,
}: {
  readonly approval: BrowserPendingApproval;
  readonly canOperate: boolean;
  readonly onRespond: (decision: BrowserApprovalDecision) => Promise<unknown>;
}) {
  const gt = useGT();
  const [responding, setResponding] = useState(false);
  const respond = async (decision: "allow" | "deny") => {
    if (!canOperate || responding) return;
    setResponding(true);
    await onRespond(decision).finally(() => setResponding(false));
  };
  return (
    <ApprovalCard.Root>
      <ApprovalCard.Label>
        <T>Approval needed</T>
      </ApprovalCard.Label>
      <ApprovalCard.Title>{approval.site}</ApprovalCard.Title>
      <ApprovalCard.Detail>{approval.summary}</ApprovalCard.Detail>
      <ApprovalCard.Actions>
        <Button
          label={gt`Allow once`}
          tone="primary"
          disabled={!canOperate || responding}
          onPress={() => void respond("allow")}
          fullWidth
        />
        <Button
          label={gt({ context: "verb, rejects the approval request" })`Decline`}
          tone="danger"
          disabled={!canOperate || responding}
          onPress={() => void respond("deny")}
          fullWidth
        />
      </ApprovalCard.Actions>
      {!canOperate ? (
        <ApprovalCard.Detail>
          <T>This connection cannot respond to approvals.</T>
        </ApprovalCard.Detail>
      ) : null}
    </ApprovalCard.Root>
  );
}
