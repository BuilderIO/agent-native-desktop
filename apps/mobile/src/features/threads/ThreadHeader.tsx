import { closeCompanion, companionKey, useCompanion } from "../workspace-apps/companionStore";
import { useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope, EnvironmentId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { shellEnvironment } from "../../state/shell";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

import { AppBar } from "../../components/ui/AppBar";
import type { AppBarAction, AppBarMenu } from "../../components/ui/AppBar.types";
import { AlwaysOnControlsSheet } from "../always-on/AlwaysOnControlsSheet";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import type { ThreadInspectorMode } from "./thread-inspector-navigation";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import {
  threadTerminalMenu,
  useThreadGitMenuDefinition,
  type ThreadGitControlsProps,
} from "./ThreadGitControls";

export function ThreadHeader(props: {
  readonly title: string;
  readonly subtitle: string;
  readonly subtitleAccent?: boolean;
  readonly gitControls: ThreadGitControlsProps;
  readonly onReturnToThread?: () => void;
  readonly draft?: boolean;
  readonly isAlwaysOnAgent?: boolean;
  readonly hasThreadCwd: boolean;
  readonly cwd: string | null;
  readonly inspectorMode: ThreadInspectorMode | null;
  readonly onOpenFilesInspector: () => void;
  readonly hasSubagents?: boolean;
  readonly onOpenAgentsInspector?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [agentOptionsOpen, setAgentOptionsOpen] = useState(false);
  const goBack = useWorkspaceBackNavigation();
  const navigation = useNavigation();
  const backFromAssistant = () => {
    if (navigation.canGoBack()) navigation.goBack();
    else goBack();
  };
  const { toggleAuxiliaryPane } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const gitMenu = useThreadGitMenuDefinition(props.gitControls);
  const terminalMenu = threadTerminalMenu(props.gitControls, m);
  const environmentId = EnvironmentId.make(String(props.gitControls.environmentId));
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const filesVisible = props.inspectorMode === "files" && panes.auxiliaryPaneVisible;
  const agentsVisible = props.inspectorMode === "agents" && panes.auxiliaryPaneVisible;
  const actions: AppBarAction[] = [];
  if (props.hasSubagents && props.onOpenAgentsInspector) {
    actions.push({
      accessibilityLabel: gt`Agents`,
      icon: "person.2",
      selected: agentsVisible,
      separateBackground: false,
      onPress: agentsVisible ? toggleAuxiliaryPane : props.onOpenAgentsInspector,
    });
  }
  if (props.hasThreadCwd) {
    actions.push({
      accessibilityLabel: filesVisible ? gt`Close files` : gt`Open files`,
      icon: "folder",
      selected: filesVisible,
      disabled: !props.gitControls.canOpenFiles,
      separateBackground: false,
      onPress: filesVisible ? toggleAuxiliaryPane : props.onOpenFilesInspector,
    });
  }
  if (props.cwd && serverConfig?.availableEditors.includes("devin")) {
    actions.push({
      accessibilityLabel: gt`Open in ${{ editor: "Devin" }}`,
      icon: "desktopcomputer",
      subtitle: serverConfig.environment.label,
      overflowOnly: true,
      disabled: !canOperate,
      onPress: async () => {
        if (!props.cwd || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
          return;
        const result = await openInEditor({
          environmentId,
          input: { cwd: props.cwd, editor: "devin" },
        });
        if (AsyncResult.isFailure(result)) {
          Dialog.alert(gt`Open in ${{ editor: "Devin" }}`, String(Cause.squash(result.cause)));
        }
      },
    });
  }
  // With the app on screen it brings its own header; beside the chat the bar names the app
  // and can close it.
  const appKey = companionKey(props.gitControls.environmentId, props.gitControls.threadId);
  const appCompanion = useCompanion(appKey);
  const barActions: AppBarAction[] = appCompanion
    ? [
        {
          accessibilityLabel: gt`Close app`,
          icon: "xmark",
          separateBackground: false,
          onPress: () => closeCompanion(appKey),
        },
      ]
    : props.isAlwaysOnAgent
      ? [
          {
            accessibilityLabel: gt`${{ name: props.title }} options`,
            icon: "gearshape",
            separateBackground: false,
            onPress: () => setAgentOptionsOpen(true),
          },
        ]
      : actions;
  const menus = [gitMenu, terminalMenu].filter((menu): menu is AppBarMenu => menu !== null);

  if (appCompanion?.mode === "app") return null;

  return (
    <>
      <AppBar
        title={appCompanion?.name ?? props.title}
        subtitle={props.subtitle}
        subtitleAccent={props.subtitleAccent}
        onBackToList={props.isAlwaysOnAgent ? backFromAssistant : goBack}
        onBack={props.isAlwaysOnAgent ? backFromAssistant : undefined}
        guardBack={props.isAlwaysOnAgent}
        backInSplitView={
          props.onReturnToThread
            ? {
                accessibilityLabel: gt`Return to chat`,
                icon: "chevron.left",
                onPress: props.onReturnToThread,
              }
            : undefined
        }
        actions={barActions}
        menus={appCompanion || props.isAlwaysOnAgent ? [] : menus}
        hideBottomBorder
      />
      {props.isAlwaysOnAgent && agentOptionsOpen ? (
        <AlwaysOnControlsSheet
          key={props.gitControls.environmentId}
          environmentId={EnvironmentId.make(props.gitControls.environmentId)}
          onClose={() => setAgentOptionsOpen(false)}
        />
      ) : null}
    </>
  );
}
