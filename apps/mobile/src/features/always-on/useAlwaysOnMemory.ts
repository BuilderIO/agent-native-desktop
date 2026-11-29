import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  executeAtomQuery,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { AlwaysOnHermesUnavailableReason, EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { use, type ComponentProps } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import type { AlwaysOnMemoryPanel, MemoryView } from "./AlwaysOnMemoryPanel";

type MemoryActions = ComponentProps<typeof AlwaysOnMemoryPanel>["actions"];

function checked<A>(result: AtomCommandResult<A, unknown>): A {
  if (result._tag === "Success") return result.value;
  throw squashAtomCommandFailure(result);
}

export function useAlwaysOnMemory(environmentId: EnvironmentId) {
  const gt = useGT();
  const registry = use(RegistryContext);
  const documents = useEnvironmentQuery(
    serverEnvironment.alwaysOnMemory({ environmentId, input: {} }),
  );
  const skills = useEnvironmentQuery(
    serverEnvironment.alwaysOnSkills({ environmentId, input: {} }),
  );
  const writable = useAtomValue(serverEnvironment.editAlwaysOnMemory.permissionAtom(environmentId));
  const editMemory = useAtomCommand(serverEnvironment.editAlwaysOnMemory, { reportFailure: false });
  const editSkill = useAtomCommand(serverEnvironment.editAlwaysOnSkill, { reportFailure: false });
  const deleteSkill = useAtomCommand(serverEnvironment.deleteAlwaysOnSkill, {
    reportFailure: false,
  });
  const reasonLabel = (reason: AlwaysOnHermesUnavailableReason) => {
    switch (reason) {
      case "notHermes":
        return gt("The agent isn’t running on Hermes.");
      case "notReady":
        return gt("Hermes isn’t ready on this environment.");
      case "unreadable":
        return gt("Could not read the Hermes files.");
    }
  };

  const refresh = () => {
    documents.refresh();
    skills.refresh();
  };
  const save: MemoryActions["save"] = async (target, text) => {
    if (target.kind === "memory") {
      checked(
        await editMemory({
          environmentId,
          input: { target: target.document.target, revision: target.document.revision, text },
        }),
      );
      documents.refresh();
    } else {
      checked(
        await editSkill({
          environmentId,
          input: { id: target.id, revision: target.revision, text },
        }),
      );
      skills.refresh();
    }
  };
  const actions: MemoryActions = {
    readSkill: async (id) =>
      checked(
        await executeAtomQuery(
          registry,
          serverEnvironment.alwaysOnSkill({ environmentId, input: { id } }),
          { refresh: true, reportFailure: false },
        ),
      ),
    save,
    remove: async (target) => {
      if (target.kind === "memory") await save(target, "");
      else {
        checked(await deleteSkill({ environmentId, input: { id: target.id } }));
        skills.refresh();
      }
    },
  };
  const memory: MemoryView | null =
    documents.data === null
      ? null
      : documents.data.state === "unavailable"
        ? { status: "unavailable", message: reasonLabel(documents.data.reason) }
        : {
            status: "available",
            documents: documents.data.documents,
            skills: skills.data?.state === "available" ? skills.data.skills : [],
            skillsError:
              skills.error ??
              (skills.data?.state === "unavailable" ? reasonLabel(skills.data.reason) : undefined),
            skillsLoading: skills.data === null && skills.error === null,
          };
  return { memory, error: documents.error, refresh, writable, actions };
}
