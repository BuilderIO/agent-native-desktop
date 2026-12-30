import { backgroundCompactionDescription } from "@t3tools/client-runtime/contract-labels";
import {
  hiddenSettingInUse,
  hiddenSettingsTitle,
  hiddenSettingsVisible,
} from "@t3tools/client-runtime/hidden-settings";
import { T, msg, useGT, useMessages } from "gt-react-native";
import { Button } from "../../components/ui/Button";
import { Notice } from "../../components/ui/Notice";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import {
  type AgentFeedbackMode,
  type ServerSettingsPatch,
  DEFAULT_SERVER_SETTINGS,
} from "@t3tools/contracts/settings";
import { useEnvironmentsWithScope } from "../../state/session";
import { AutoSettleDaysField } from "./components/AutoSettleDaysField";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { Fragment, type ComponentProps } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { settingSwitch } from "@t3tools/client-runtime/scoped-switch";
import { supportsSharedSettingsSync } from "@t3tools/client-runtime/state/shared-settings";
import { AppText as Text } from "../../components/ui/AppText";
import { ScopedSwitchRow } from "../../components/ui/ScopedSwitchRow";
import { useEnvironments } from "../../state/environments";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ListChoiceRow as SettingsChoiceRow } from "../../components/ui/ListChoiceRow";
import { ComputerUsePermissionsRow } from "./components/ComputerUsePermissionsRow";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { SettingsSection } from "./components/SettingsSection";
import { BrowserMemoryRows } from "./components/BrowserMemoryRows";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { SettingsScreen } from "./components/SettingsScreen";
import { planAutoSettleSettingsSync, type AutoSettleSettings } from "./autoSettleSettingsSync";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import { useHiddenSettingsState } from "./useHiddenSettings";
import { managedSettingReason, resolveMobileSettingsTargets } from "./settings-scoped-server";

export function SettingsLabsRouteScreen() {
  const m = useMessages();
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const hiddenSettings = useHiddenSettingsState();
  const { environments } = useEnvironments();
  const connected = environments.some(
    (environment) =>
      environment.connection.phase === "connected" && environment.serverConfig != null,
  );

  // Preference load errors resolve to empty preferences, so this only waits out the first read.
  if (!AsyncResult.isSuccess(preferences))
    return <SettingsScreen title={gt`Labs`}>{null}</SettingsScreen>;

  return (
    <SettingsScreen title={gt`Labs`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {preferences.value.labsWarningAccepted ? null : (
          <Notice
            tone="warning"
            icon="exclamationmark.triangle"
            title={gt`These are EXPERIMENTAL features.`}
            message={gt`Things here can break, change and disappear at any point`}
            dismissLabel={gt`Dismiss`}
            onDismiss={() => void savePreferences({ labsWarningAccepted: true })}
          />
        )}
        {/* First, so opening Labs with the search phrase shows it without scrolling. */}
        {hiddenSettingsVisible(hiddenSettings) ? (
          <View className="gap-3">
            <SettingsSection title={m(hiddenSettingsTitle)}>
              <SettingsSwitchRow
                icon="text.bubble"
                label={gt`Fold background updates`}
                value={hiddenSettings.foldBackgroundUpdates}
                onValueChange={(value) => void savePreferences({ foldBackgroundUpdates: value })}
              />
            </SettingsSection>
            <Text className="px-2 text-sm text-foreground-muted">
              {gt`Fold short subagent and pull request updates once a newer reply replaces them. Expand the work duration to see them again.`}
            </Text>
            {hiddenSettingInUse(hiddenSettings) ? null : (
              <Button
                label={gt`Hide again`}
                tone="secondary"
                onPress={() => void savePreferences({ hiddenSettingsUnlocked: false })}
              />
            )}
          </View>
        ) : null}
        <MachineBetaSection
          title={gt`Thread groups`}
          icon="square.grid.2x2"
          capability="threadGroups"
          setting="threadGroupsEnabled"
          description={
            Platform.OS === "ios"
              ? gt`Long-press a thread. Choose More → Add to group, or More → Group if already grouped. Forks and agent-started threads join automatically. Subagents stay separate.`
              : gt`Long-press a thread. Under More (then Organize if shown), choose Add to group or Move to group. Forks and agent-started threads join automatically. Subagents stay separate.`
          }
        />
        <MachineBetaSection
          title={gt`Delete old tool calls`}
          icon="trash"
          capability="deleteOldToolCalls"
          setting="deleteOldToolCalls"
          description={gt`Permanently delete tool calls and reasoning after a subagent is idle for 2 days or another thread for 30 days, and long tool input and output from before a compaction after 2 days. Messages and answers stay. Runs only when the database is over 1 GiB.`}
        />
        <MachineBetaSection
          title={gt`Computer use`}
          icon="desktopcomputer"
          capability="computerUse"
          setting="enableComputerUse"
          description={gt`On by default. Lets agents on a Mac see and control its screen, asking you first in each thread and before risky actions. Grant the Mac’s Accessibility and Screen Recording permissions on the Mac itself, in the desktop app’s setup.`}
        />
        <MachineBetaSection
          title={gt`Background compaction`}
          icon="arrow.down.right.and.arrow.up.left"
          setting="backgroundCompactionEnabled"
          description={m(backgroundCompactionDescription)}
        />
        <BrowserFlagsSection />
        <AgentFeedbackSection />
        {connected ? null : (
          <Text className="px-2 text-sm text-foreground-muted">
            {gt`Connect an environment to try its betas.`}
          </Text>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}

const AUTO_SETTLE_DEFAULT_DAYS = DEFAULT_SERVER_SETTINGS.sidebarAutoSettleAfterDays ?? 7;

/**
 * Usage-limit and auto-settle rows. The Threads page owns their writes, so they share its queue
 * with the page's other project overrides, and their project override reset.
 */
export function AutoSettleSettingsRows(props: {
  readonly write: (patch: ServerSettingsPatch) => void;
  readonly pending: boolean;
}) {
  const m = useMessages();
  const gt = useGT();
  const { selectedTargets, projectGroups, selectedProjectKey } = useSettingsEnvironmentFilter();
  const selectedProject = projectGroups.find((group) => group.key === selectedProjectKey);
  const writableEnvironments = useEnvironmentsWithScope(selectedTargets, AuthSettingsWriteScope);
  const projectSelected = selectedProjectKey !== null;

  const projectMembers = projectSelected
    ? (selectedProject?.members.map((member) => member.project) ?? [])
    : null;
  const displayTargets = resolveMobileSettingsTargets(
    selectedTargets.filter(supportsSharedSettingsSync),
    projectMembers,
  );
  const pageTargets = resolveMobileSettingsTargets(selectedTargets, projectMembers);
  // The page saves to all its targets, so any read-only one blocks the save.
  const canWriteSettings =
    displayTargets.length > 0 &&
    pageTargets.every((target) => writableEnvironments.has(target.environment.environmentId));
  const reference = displayTargets[0] ?? null;
  const referenceSettings = reference?.settings ?? null;

  if (reference === null || referenceSettings === null) {
    return null;
  }

  const writeToAll = (
    patch: Partial<AutoSettleSettings> & {
      autoResumeLimitedThreads?: boolean;
      snoozeLimitedThreads?: boolean;
      sidebarAutoSettleKeepPullRequests?: boolean;
    },
  ) => props.write(patch);

  const { patch: autoSettlePatch, mismatches } = planAutoSettleSettingsSync(
    {
      environmentId: reference.environment.environmentId,
      projectId: reference.projectId,
      settings: referenceSettings,
    },
    displayTargets.map((target) => ({
      environmentId: target.environment.environmentId,
      projectId: target.projectId,
      label: target.environment.label,
      settings: target.settings,
    })),
  );

  const disabled = !canWriteSettings || props.pending;
  const managed = (...keys: string[]) => managedSettingReason(displayTargets, keys, m);
  const disabledFor = (...keys: string[]) => disabled || managed(...keys) !== undefined;
  const inactiveDays = displayTargets.flatMap(
    ({ settings }) => settings.sidebarAutoSettleAfterDays ?? [],
  );
  /** The first count in use, so turning it on for the rest keeps what is already set. */
  const afterDays = inactiveDays[0] ?? AUTO_SETTLE_DEFAULT_DAYS;
  const settlesInactive = inactiveDays.length === displayTargets.length;
  // An older environment would settle these threads anyway.
  const offersKeepPullRequests =
    inactiveDays.length > 0 &&
    pageTargets.every(
      ({ environment }) =>
        environment.serverConfig.environment.capabilities.threadAutoSettlementScope === true,
    );
  const switchRow = (
    key:
      | "autoResumeLimitedThreads"
      | "snoozeLimitedThreads"
      | "sidebarAutoSettleOnMerge"
      | "sidebarAutoSettleKeepPullRequests",
    icon: ComponentProps<typeof ScopedSwitchRow>["icon"],
    label: string,
    description: string,
  ) => (
    <ScopedSwitchRow
      icon={icon}
      label={label}
      description={description}
      state={{
        ...settingSwitch(displayTargets, (settings) => settings[key], managed(key), m),
        disabled: disabledFor(key),
      }}
      saving={false}
      onChange={(value) => writeToAll({ [key]: value })}
    />
  );

  return (
    <View className="gap-6">
      {!projectSelected ? (
        <SettingsSection
          separated
          title={gt`Usage limits`}
          footer={gt`Snoozed threads continue only if resuming is on. You can cancel a resume in its thread.`}
        >
          {switchRow(
            "autoResumeLimitedThreads",
            "clock",
            gt`Resume threads`,
            gt`When their limits reset`,
          )}
          {switchRow(
            "snoozeLimitedThreads",
            "alarm",
            gt`Snooze threads`,
            gt`Until their limits reset`,
          )}
        </SettingsSection>
      ) : null}
      <SettingsSection separated title={gt`Auto-settle`}>
        {switchRow(
          "sidebarAutoSettleOnMerge",
          PullRequestGlyph.merged,
          gt`Merged threads`,
          gt`When the pull request merges`,
        )}
        <ScopedSwitchRow
          icon="clock"
          label={gt`Inactive threads`}
          description={gt`After days without activity`}
          state={{
            ...settingSwitch(
              displayTargets,
              (settings) => settings.sidebarAutoSettleAfterDays !== null,
              managed("sidebarAutoSettleAfterDays"),
              m,
            ),
            disabled: disabledFor("sidebarAutoSettleAfterDays"),
          }}
          saving={false}
          onChange={(on) => writeToAll({ sidebarAutoSettleAfterDays: on ? afterDays : null })}
        />
        {settlesInactive ? (
          <View className="min-h-14 flex-row items-center gap-3 px-4 py-3">
            <View className="size-6" />
            <Text textRole="body" className="flex-1 text-foreground">
              {gt`Inactive days`}
            </Text>
            <AutoSettleDaysField
              value={afterDays}
              disabled={disabledFor("sidebarAutoSettleAfterDays")}
              onValueChange={(value) => writeToAll({ sidebarAutoSettleAfterDays: value })}
            />
          </View>
        ) : null}
        {offersKeepPullRequests
          ? switchRow(
              "sidebarAutoSettleKeepPullRequests",
              PullRequestGlyph.pullRequest,
              gt`Keep threads with a PR`,
              gt`Until it merges or closes`,
            )
          : null}
      </SettingsSection>
      {!props.pending && mismatches.length > 0 ? (
        <SettingsSection title={gt`Across environments`}>
          <View className="gap-3 p-4">
            <Text className="text-base text-foreground">
              <T>Auto-settle defaults differ</T>
            </Text>
            <Text className="text-sm text-foreground-muted">
              {mismatches.map((mismatch) => mismatch.label).join(", ")}
            </Text>
            <Button
              label={gt`Apply auto-settle defaults`}
              tone="secondary"
              disabled={disabledFor("sidebarAutoSettleOnMerge", "sidebarAutoSettleAfterDays")}
              onPress={() => writeToAll(autoSettlePatch)}
            />
          </View>
        </SettingsSection>
      ) : null}
    </View>
  );
}

export function SidebarSettings() {
  const gt = useGT();
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const boringSidebarEnabled =
    AsyncResult.isSuccess(preferences) && preferences.value.boringSidebarEnabled === true;

  return (
    <View className="gap-3">
      <SettingsSection title={gt`Sidebar`}>
        <SettingsSwitchRow
          icon="folder"
          label={gt`Boring sidebar (group by project)`}
          value={boringSidebarEnabled}
          onValueChange={(value) => {
            void savePreferences({ boringSidebarEnabled: value });
          }}
        />
      </SettingsSection>
      <Text className="px-2 text-sm text-foreground-muted">
        {gt`Group sidebar threads into project folders. Pinned threads stay on top, and Snoozed and Settled stay below the folders.`}
      </Text>
    </View>
  );
}

export function NewThreadSettingsSection() {
  const gt = useGT();
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const useLastProject =
    AsyncResult.isSuccess(preferences) && preferences.value.useLastProjectForNewThreads !== false;

  return (
    <SettingsSection title={gt`New threads`}>
      <SettingsSwitchRow
        icon="square.and.pencil"
        label={gt`Use last project`}
        subtitle={gt`Start new threads in the last project you used on this device.`}
        value={useLastProject}
        onValueChange={(value) => {
          void savePreferences({ useLastProjectForNewThreads: value });
        }}
      />
    </SettingsSection>
  );
}

type MachineBetaSetting =
  | "deleteOldToolCalls"
  | "enableComputerUse"
  | "threadGroupsEnabled"
  | "backgroundCompactionEnabled";

const AGENT_FEEDBACK_CHOICES: ReadonlyArray<{
  readonly mode: AgentFeedbackMode;
  readonly label: string;
  readonly description: string;
}> = [
  {
    mode: "off",
    label: msg("Off"),
    description: msg("Agents send no feedback to the Agent-Native team."),
  },
  {
    mode: "on-request",
    label: msg("When I ask"),
    description: msg("When you ask, you see a short report and send it if you approve."),
  },
  {
    mode: "auto",
    label: msg("Automatic"),
    description: msg("Agents also report T3 Code problems they hit on their own."),
  },
];

/** One choice list per connected machine that offers it, since each machine's own setting decides. */
function AgentFeedbackSection() {
  const gt = useGT();
  const m = useMessages();
  const { environments } = useEnvironments();
  const supported = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" &&
      environment.serverConfig?.environment.capabilities.agentFeedback === true,
  );
  const writable = useEnvironmentsWithScope(supported, AuthSettingsWriteScope);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "agentFeedback beta update",
    reportFailure: true,
  });
  if (supported.length === 0) return null;
  return (
    <View className="gap-3">
      {supported.map((environment) => {
        const policy = environment.serverConfig?.managedPolicy;
        const managed = isManagedSettingPath(policy, "agentFeedback");
        const mode = environment.serverConfig?.settings.agentFeedback.mode;
        return (
          <SettingsSection
            key={environment.environmentId}
            title={
              supported.length === 1
                ? gt`Beta: Agent feedback`
                : gt`Beta: Agent feedback · ${{ label: environment.label }}`
            }
            {...(managed
              ? { footer: gt`Managed by ${{ organization: policy?.organization }}.` }
              : {})}
          >
            {AGENT_FEEDBACK_CHOICES.map((choice, index) => (
              <SettingsChoiceRow
                key={choice.mode}
                label={m(choice.label)}
                description={m(choice.description)}
                selected={mode === choice.mode}
                separated={index > 0}
                disabled={managed || !writable.has(environment.environmentId)}
                onPress={() =>
                  void updateSettings({
                    environmentId: environment.environmentId,
                    input: { patch: { agentFeedback: { mode: choice.mode } } },
                  })
                }
              />
            ))}
          </SettingsSection>
        );
      })}
      <Text className="px-2 text-sm text-foreground-muted">
        <T>
          Reports go to the Agent-Native team. A report you ask for is shown to you first in a card,
          with an outline of recent turns. Turn on Include the conversation there to add the
          messages of the turns the report is about.
        </T>
      </Text>
    </View>
  );
}

const BROWSER_FLAGS = [
  {
    setting: "aiBrowserEnabled",
    icon: "globe",
    label: msg({ context: "Labs switch, the built-in browser app" })`Browser`,
  },
  {
    setting: "aiBrowserAgentControl",
    icon: "bolt.circle",
    label: msg({ context: "Labs switch, matches the desktop app" })`Agent can use tabs`,
  },
  {
    setting: "aiBrowserPageContext",
    icon: "text.bubble",
    label: msg({ context: "Labs switch, matches the desktop app" })`Chat sees my pages`,
  },
] as const;

/** The browser's switches, on by default. Uses connected machines when available, else on-device preferences. */
function BrowserFlagsSection() {
  const gt = useGT();
  const resolveMessage = useMessages();
  const { environments } = useEnvironments();
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const preferences = AsyncResult.isSuccess(preferencesResult)
    ? preferencesResult.value
    : undefined;
  const connected = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" && environment.serverConfig !== null,
  );
  const writable = useEnvironmentsWithScope(connected, AuthSettingsWriteScope);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "browser setting update",
    reportFailure: true,
  });
  if (connected.length === 0) {
    return (
      <SettingsSection
        title={gt`Browser`}
        footer={gt`Connect a machine to configure machine-specific Labs features.`}
      >
        <SettingsSwitchRow
          icon="globe"
          label={resolveMessage(BROWSER_FLAGS[0].label)}
          value={preferences?.localBrowserEnabled !== false}
          onValueChange={(value) => {
            void savePreferences({ localBrowserEnabled: value });
          }}
        />
        <SettingsSwitchRow
          icon="text.bubble"
          label={resolveMessage(BROWSER_FLAGS[2].label)}
          value={preferences?.localBrowserPageContext !== false}
          onValueChange={(value) => {
            void savePreferences({ localBrowserPageContext: value });
          }}
        />
      </SettingsSection>
    );
  }
  return (
    <View className="gap-3">
      {connected.map((environment) => (
        <SettingsSection
          key={environment.environmentId}
          title={
            connected.length > 1 ? gt`Browser on ${{ machine: environment.label }}` : gt`Browser`
          }
        >
          {BROWSER_FLAGS.map((flag) => (
            <SettingsSwitchRow
              key={flag.setting}
              icon={flag.icon}
              label={resolveMessage(flag.label)}
              value={environment.serverConfig?.settings[flag.setting] !== false}
              disabled={!writable.has(environment.environmentId)}
              onValueChange={(value) =>
                void updateSettings({
                  environmentId: environment.environmentId,
                  input: { patch: { [flag.setting]: value } },
                })
              }
            />
          ))}
          <BrowserMemoryRows
            environmentId={environment.environmentId}
            enabled={environment.serverConfig?.settings.aiBrowserMemoryEnabled === true}
            writable={writable.has(environment.environmentId)}
          />
        </SettingsSection>
      ))}
    </View>
  );
}

/** One switch per connected machine that offers the beta, since each machine's own setting decides. */
function MachineBetaSection({
  title,
  icon,
  capability,
  setting,
  description,
}: {
  readonly title: string;
  readonly icon: ComponentProps<typeof SettingsSwitchRow>["icon"];
  readonly capability?: "computerUse" | "deleteOldToolCalls" | "threadGroups";
  readonly setting: MachineBetaSetting;
  readonly description: string;
}) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const supported = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" &&
      environment.serverConfig != null &&
      (capability === undefined ||
        environment.serverConfig.environment.capabilities[capability] === true),
  );
  const writable = useEnvironmentsWithScope(supported, AuthSettingsWriteScope);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: `${setting} beta update`,
    reportFailure: true,
  });
  if (supported.length === 0) return null;
  return (
    <View className="gap-3">
      <SettingsSection title={gt`Beta: ${{ feature: title }}`}>
        {supported.map((environment) => {
          const policy = environment.serverConfig?.managedPolicy;
          const managed = isManagedSettingPath(policy, setting);
          return (
            <Fragment key={environment.environmentId}>
              <SettingsSwitchRow
                icon={icon}
                label={environment.label}
                {...(managed
                  ? {
                      subtitle: gt`Managed by ${{ organization: policy?.organization }}.`,
                    }
                  : {})}
                value={environment.serverConfig?.settings[setting] === true}
                disabled={managed || !writable.has(environment.environmentId)}
                onValueChange={(value) =>
                  void updateSettings({
                    environmentId: environment.environmentId,
                    input: {
                      patch: { [setting]: value },
                    },
                  })
                }
              />
              {capability === "computerUse" &&
              environment.serverConfig?.settings.enableComputerUse === true ? (
                <ComputerUsePermissionsRow environmentId={environment.environmentId} />
              ) : null}
            </Fragment>
          );
        })}
      </SettingsSection>
      <Text className="px-2 text-sm text-foreground-muted">{description}</Text>
    </View>
  );
}
