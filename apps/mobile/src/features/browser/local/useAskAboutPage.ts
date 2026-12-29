import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { NavigationContext } from "@react-navigation/native";
import * as FunctionUtils from "effect/Function";
import { useGT } from "gt-react-native";
import { use } from "react";

import * as Dialog from "../../../components/ui/Dialog";
import { m } from "../../../i18n/messages";
import { useEnvironments } from "../../../state/environments";
import { projectEnvironment } from "../../../state/projects";
import { useAtomCommand } from "../../../state/use-atom-command";
import {
  createNewTaskDraft,
  setComposerDraftText,
  waitForComposerDraftsLoaded,
} from "../../../state/use-composer-drafts";
import { useSelectWorkspaceDetail } from "../../layout/workspace/useSelectWorkspaceDetail";
import { pageQuestionDraft, pageQuestionTitle } from "./pageQuestion";

/**
 * Starts a chat about the page in the active tab: a draft on the first connected machine, with
 * the page's title and address already typed so the user sees what the agent will be told.
 */
export function useAskAboutPage() {
  const navigation = use(NavigationContext);
  const gt = useGT();
  const selectDetail = useSelectWorkspaceDetail();
  const { environments } = useEnvironments();
  const openScratch = useAtomCommand(projectEnvironment.openScratch, { reportFailure: false });

  const fail = (message: string) => Dialog.alert(gt`Could not ask about this page`, message);
  const target = environments.find(
    (environment) =>
      environment.connection.phase === "connected" &&
      environment.serverConfig?.settings.aiBrowserPageContext !== false,
  );

  return {
    available: navigation !== undefined && target !== undefined,
    ask: async (page: { readonly url: string; readonly title: string }) => {
      if (target === undefined || navigation === undefined)
        return fail(gt`Connect a machine, then try again.`);
      const text = pageQuestionDraft(page, gt`About this page:`);
      if (text === null) return fail(gt`Only web pages can be asked about.`);
      const startRoute = navigation.getState()?.routes.at(-1);
      const scratch = await openScratch({ environmentId: target.environmentId, input: {} });
      if (scratch._tag === "Failure") {
        if (!isAtomCommandInterrupted(scratch)) {
          FunctionUtils.pipe(
            squashAtomCommandFailure(scratch),
            (failure) =>
              failure instanceof Error
                ? (errorDisplayMessage(failure, m) ?? failure.message)
                : gt`This machine cannot start chats without a project.`,
            fail,
          );
        }
        return;
      }
      try {
        await waitForComposerDraftsLoaded();
      } catch {
        return fail(gt`Drafts could not be loaded.`);
      }
      // Leaving the browser while this waits keeps the draft closed instead of pulling the user back.
      if (navigation.getState()?.routes.at(-1) !== startRoute) return;
      const draftId = createNewTaskDraft({
        environmentId: target.environmentId,
        projectId: scratch.value.id,
      });
      setComposerDraftText(draftId, text);
      selectDetail({
        name: "Thread",
        params: {
          draft: {
            environmentId: target.environmentId,
            projectId: scratch.value.id,
            title: pageQuestionTitle(page),
            draftId,
          },
        },
      });
    },
  };
}
