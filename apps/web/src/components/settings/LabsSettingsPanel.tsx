import {
  setLauncherChatStyle,
  useLauncherChatStyle,
  type LauncherChatStyle,
} from "../../lib/appLauncher";
import { APP_BASE_NAME, IS_AGENT_NATIVE } from "../../branding";
import { msg } from "gt-react";
import { useState } from "react";
import {
  backgroundCompactionDescription,
  managedCapabilityDenial,
} from "@t3tools/client-runtime/contract-labels";
import { useAuth } from "@clerk/react";
import { Link } from "@tanstack/react-router";

import {
  AgentFeedbackMode,
  DEFAULT_WORKFLOW_SKIPPED_RUNS_KEPT,
  MAX_WORKFLOW_SKIPPED_RUNS_KEPT,
} from "@t3tools/contracts/settings";
import { type BrowserSitePolicy } from "@t3tools/contracts/browserApproval";
import { withoutSitePolicy } from "@t3tools/shared/browserSitePolicy";

import { TriangleAlertIcon, XIcon } from "lucide-react";

import { T, useGT, useMessages } from "gt-react";
import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { ArrowUpIcon, CheckIcon } from "lucide-react";

import {
  BROWSER_SITE_POLICIES,
  BROWSER_SITE_POLICY_LABELS,
  browserSitePolicyFrom,
} from "~/browser/siteAccess";
import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { isElectron } from "~/env";
import {
  updateClientSettings,
  useClientSettings,
  useClientSettingsHydrationStatus,
} from "~/hooks/useSettings";
import { isMacPlatform } from "~/lib/utils";
import { useT3ConnectAuthPrompt } from "../clerk/useT3ConnectAuthPrompt";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { NumberField, NumberFieldGroup, NumberFieldInput } from "../ui/number-field";
import { RadioGroup } from "../ui/radio-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { commitNumberFieldOnEnter } from "./commitNumberFieldOnEnter";
import { ScopedSwitch } from "./ScopedSwitch";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSearchableSetting, useSettingsSubsection } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";
import { useOptionalSettingsScope, useSettingsScope } from "./SettingsScopeContext";
import { firstManagedDenial, usePrimaryManagedPolicy } from "~/state/managedPolicy";

import { threadPopoutsSupported } from "~/threadPopoutStore";
import { ComputerUseSetupDialog } from "../computerUse/ComputerUseSetupDialog";
import { BrowserMemoryEntries } from "./BrowserMemoryEntries";
import { AlwaysOnSettingsRows } from "../alwaysOn/AlwaysOnSettingsRows";
import { hasDesktopNotifications, hasNotificationSound } from "~/threadNotifications";

import { useNotificationMode } from "./useNotificationMode";

export function LabsSettingsPanel() {
  const subsection = useSettingsSubsection();
  return (
    <SettingsPageContainer banner={<LabsNotice />}>
      <SettingsSection {...subsection("beta")}>
        {IS_AGENT_NATIVE ? <LauncherChatStyleRow /> : null}
        <AlwaysOnSettingsRows />
        {isElectron ? <AiBrowserRow /> : null}
        {IS_AGENT_NATIVE ? <WorkspaceConnectionsRow /> : null}
        {IS_AGENT_NATIVE && isElectron ? <LocalAppEditingRow /> : null}
        {!IS_AGENT_NATIVE ? <BoringSidebarRow /> : null}
        <ThreadGroupsRow />
        <ThreadGroupTintRow />
        <BroadcastModeRow />
        {threadPopoutsSupported ? <ThreadPopoutWindowsRow /> : null}
        <FoldBackgroundUpdatesRow />
        {/* Clerk is only mounted when this build has T3 Connect. */}
        {hasCloudPublicConfig() ? <GuestLinksRowWithSignIn /> : <GuestLinksRow />}
        <WorkflowsRow />
        <WorkflowSkippedRunsRow />
        <BackgroundCompactionRow />
        <FastWorktreeCheckoutRow />
        <ComputerUseRow />
        <AgentFeedbackRow />
        {isElectron && !isMacPlatform(navigator.platform) ? <KeepRunningInTrayRow /> : null}
        <DeleteOldToolCallsRow />
      </SettingsSection>
    </SettingsPageContainer>
  );
}

const chatPreviews = {
  claude: {
    panel: "bg-[#faf9f5] dark:bg-[#191919]",
    composer: "rounded-md bg-white dark:bg-[#303030]",
    send: "rounded-sm bg-[#d97757] text-white",
  },
  chatgpt: {
    panel: "bg-white dark:bg-[#191919]",
    composer: "rounded-full bg-white dark:bg-[#303030]",
    send: "rounded-full bg-neutral-950 text-white dark:bg-white dark:text-neutral-950",
  },
  native: {
    panel: "bg-muted/50",
    composer: "rounded-lg bg-card",
    send: "rounded-full bg-primary text-primary-foreground",
  },
};

function ChatStylePreview({ choice }: { readonly choice: Exclude<LauncherChatStyle, "auto"> }) {
  const { panel, composer, send } = chatPreviews[choice];
  return (
    <span aria-hidden className={`flex h-16 flex-col justify-end gap-1 px-2.5 pb-2 ${panel}`}>
      <span className="ms-1 h-1 w-3/5 rounded-full bg-foreground/20" />
      <span className="ms-1 h-1 w-2/5 rounded-full bg-foreground/15" />
      <span className={`mt-1 flex justify-end border p-1 shadow-xs ${composer}`}>
        <ArrowUpIcon className={`size-3.5 p-0.5 ${send}`} />
      </span>
    </span>
  );
}

function LauncherChatStyleRow() {
  const style = useLauncherChatStyle();
  const gt = useGT();
  const setting = useSearchableSetting()("launcher-chat-style");
  const options = [
    { id: "auto", label: gt`Automatic` },
    { id: "claude", label: "Claude" },
    { id: "chatgpt", label: "ChatGPT" },
    { id: "native", label: APP_BASE_NAME },
  ] as const;
  return (
    <SettingsRow
      {...setting}
      description={gt`Automatic follows your provider. Styles only change how chat looks.`}
    >
      <RadioGroup
        aria-label={setting.title}
        value={style}
        onValueChange={(value) => {
          const option = options.find((item) => item.id === value);
          if (option) setLauncherChatStyle(option.id);
        }}
        className="mt-3 mb-2 grid grid-cols-2 @min-[32rem]/settings-row:grid-cols-4"
      >
        {options.map(({ id, label }) => (
          <RadioPrimitive.Root
            key={id}
            value={id}
            className="relative cursor-pointer overflow-hidden rounded-lg border bg-card outline-none hover:border-foreground/30 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring data-checked:border-primary data-checked:inset-ring-1 data-checked:inset-ring-primary"
          >
            {id === "auto" ? (
              <span className="relative block">
                <ChatStylePreview choice="chatgpt" />
                <span className="absolute inset-0 [clip-path:inset(0_50%_0_0)]">
                  <ChatStylePreview choice="claude" />
                </span>
              </span>
            ) : (
              <ChatStylePreview choice={id} />
            )}
            <span className="block border-t px-1 py-1.5 text-center text-xs font-medium">
              {label}
            </span>
            <RadioPrimitive.Indicator
              aria-hidden
              className="absolute end-1.5 top-1.5 grid size-4 place-items-center rounded-full bg-primary text-primary-foreground"
            >
              <CheckIcon className="size-3" />
            </RadioPrimitive.Indicator>
          </RadioPrimitive.Root>
        ))}
      </RadioGroup>
    </SettingsRow>
  );
}

function AiBrowserRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("ai-browser")}
      settingKeys={["aiBrowserEnabled"]}
      description={gt`A full-window browser with the agent beside it. Open it from the sidebar or with its keyboard shortcut, and the agent can see and use the pages you have open.`}
      control={
        <ScopedSwitch
          settingKeys={["aiBrowserEnabled"]}
          checked={settings.aiBrowserEnabled}
          onCheckedChange={(checked) => updateSettings({ aiBrowserEnabled: Boolean(checked) })}
          aria-label={gt`Browser`}
        />
      }
    >
      {settings.aiBrowserEnabled ? (
        <div className="mt-2 mb-2 border-l-2 border-border/60 ps-3">
          <AiBrowserOptionRow
            searchKey="ai-browser-page-context"
            settingKey="aiBrowserPageContext"
            checked={settings.aiBrowserPageContext}
            description={gt`Send the open page and your tab titles with each message, so you can ask about what you are looking at.`}
            label={gt`Chat sees my pages`}
          />
          <AiBrowserOptionRow
            searchKey="ai-browser-agent-control"
            settingKey="aiBrowserAgentControl"
            checked={settings.aiBrowserAgentControl}
            description={gt`Let the agent open tabs and click, type and scroll in them. It stops before it sends, buys or changes an account, and never types passwords or payment details.`}
            label={gt`Agent can use tabs`}
          />
          <AiBrowserOptionRow
            searchKey="ai-browser-memory"
            settingKey="aiBrowserMemoryEnabled"
            checked={settings.aiBrowserMemoryEnabled}
            description={gt`Keep the title and address of pages you visit so the agent can find them later. Never the page itself, and never in a private tab. Turning it off stops new pages; the ones kept stay below until you forget them.`}
            label={gt`Remember pages I visit`}
          />
          <BrowserMemoryList />
          <BrowserSiteRules />
        </div>
      ) : null}
    </SettingsRow>
  );
}

function BrowserMemoryList() {
  const { environment } = useSettingsScope();
  // Pages are kept on one machine, so a mixed selection has no single list to show.
  const mixed = useScopedSettingsMixed(["aiBrowserMemoryEnabled"]);
  if (mixed || environment === null || environment === undefined) return null;
  return <BrowserMemoryEntries environmentId={environment.environmentId} />;
}

function BrowserSiteRules() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  // Every machine in scope would receive the one list shown, replacing the rules it has.
  const mixed = useScopedSettingsMixed(["browserSitePolicies"]);
  const gt = useGT();
  const m = useMessages();
  const policies = settings.browserSitePolicies;
  if (mixed) return null;
  return Object.keys(policies)
    .toSorted()
    .map((site) => (
      <SettingsRow
        key={site}
        serverScoped
        settingKeys={["browserSitePolicies"]}
        className="px-0 py-2 sm:px-0"
        title={site}
        resetAction={
          <SettingResetButton
            ariaLabel={gt`Remove rule for ${{ site }}`}
            tooltip={gt`Remove rule`}
            onClick={() =>
              updateSettings({ browserSitePolicies: withoutSitePolicy(policies, site) })
            }
          />
        }
        control={
          <Select
            value={policies[site]}
            onValueChange={(next) => {
              const policy = browserSitePolicyFrom(next);
              if (policy !== null)
                updateSettings({ browserSitePolicies: { ...policies, [site]: policy } });
            }}
          >
            <SelectTrigger
              size="sm"
              className="w-full sm:w-40"
              aria-label={gt`Site access for ${{ site }}`}
            >
              <SelectValue>
                {(policy: BrowserSitePolicy | null) =>
                  policy === null ? null : m(BROWSER_SITE_POLICY_LABELS[policy])
                }
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {BROWSER_SITE_POLICIES.map((policy) => (
                <SelectItem key={policy} hideIndicator value={policy}>
                  {m(BROWSER_SITE_POLICY_LABELS[policy])}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
    ));
}

function AiBrowserOptionRow({
  searchKey,
  settingKey,
  checked,
  description,
  label,
}: {
  searchKey: "ai-browser-page-context" | "ai-browser-agent-control" | "ai-browser-memory";
  settingKey: "aiBrowserPageContext" | "aiBrowserAgentControl" | "aiBrowserMemoryEnabled";
  checked: boolean;
  description: string;
  label: string;
}) {
  const updateSettings = useUpdateScopedSettings();
  const searchableSetting = useSearchableSetting();
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting(searchKey)}
      settingKeys={[settingKey]}
      className="px-0 py-2 sm:px-0"
      description={description}
      control={
        <ScopedSwitch
          settingKeys={[settingKey]}
          checked={checked}
          onCheckedChange={(next) => updateSettings({ [settingKey]: Boolean(next) })}
          aria-label={label}
        />
      }
    />
  );
}

function WorkspaceConnectionsRow() {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  return (
    <SettingsRow
      {...searchableSetting("workspace-connections-beta")}
      description={
        <T>
          Connect hosted or local workspaces, add their apps to the sidebar, and manage them in{" "}
          <Link to="/settings/connections" className="underline underline-offset-2">
            Environments
          </Link>
          . Existing app connections stay active when off.
        </T>
      }
      control={
        <Switch
          checked={settings.workspaceConnectionsEnabled}
          onCheckedChange={(checked) =>
            updateSettings({ workspaceConnectionsEnabled: Boolean(checked) })
          }
          aria-label={gt`Connect workspaces`}
        />
      }
    />
  );
}

function LocalAppEditingRow() {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("local-app-editing-beta")}
      settingKeys={["localAppEditingEnabled"]}
      description={gt`Edit app code on this desktop.`}
      control={
        <ScopedSwitch
          settingKeys={["localAppEditingEnabled"]}
          checked={settings.localAppEditingEnabled}
          onCheckedChange={(checked) =>
            updateSettings({ localAppEditingEnabled: Boolean(checked) })
          }
          aria-label={gt`Local app editing`}
        />
      }
    />
  );
}
function LabsNotice() {
  const gt = useGT();
  const hydrationStatus = useClientSettingsHydrationStatus();
  const dismissed = useClientSettings((settings) => settings.labsWarningAccepted);
  if (hydrationStatus === "pending" || dismissed) return null;
  return (
    <Alert variant="warning" controlAlignment="first-line">
      <TriangleAlertIcon />
      <AlertTitle>
        <T>These are EXPERIMENTAL features.</T>
      </AlertTitle>
      <AlertDescription>
        <T>Things here can break, change and disappear at any point</T>
      </AlertDescription>
      <AlertAction>
        <Button
          aria-label={gt`Dismiss`}
          onClick={() => void updateClientSettings({ labsWarningAccepted: true })}
          size="icon-xs"
          variant="ghost-muted"
        >
          <XIcon />
        </Button>
      </AlertAction>
    </Alert>
  );
}

function BoringSidebarRow() {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  return (
    <SettingsRow
      {...searchableSetting("boring-sidebar")}
      devicePreference
      description={gt`Group sidebar threads into project folders. Pinned threads stay on top, and Snoozed and Settled stay below the folders.`}
      control={
        <Switch
          checked={settings.boringSidebarEnabled}
          onCheckedChange={(checked) => updateSettings({ boringSidebarEnabled: Boolean(checked) })}
          aria-label={gt`Boring sidebar (group by project)`}
        />
      }
    >
      {settings.boringSidebarEnabled ? (
        <div className="mt-2 mb-2 border-l-2 border-border/60 ps-3">
          <BoringSidebarMultilineRow />
        </div>
      ) : null}
    </SettingsRow>
  );
}

function ThreadGroupsRow() {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("thread-groups")}
      settingKeys={["threadGroupsEnabled"]}
      description={gt`In the sidebar, choose Add to group… or Move to group… (under Organize if shown). Forks and agent-started threads join automatically. Subagents stay separate.`}
      control={
        <ScopedSwitch
          settingKeys={["threadGroupsEnabled"]}
          checked={settings.threadGroupsEnabled}
          onCheckedChange={(checked) => updateSettings({ threadGroupsEnabled: Boolean(checked) })}
          aria-label={gt`Thread groups`}
        />
      }
    />
  );
}

function ThreadGroupTintRow() {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  return (
    <SettingsRow
      {...searchableSetting("thread-group-tint")}
      devicePreference
      description={gt`Tint a thread group and its threads with the group's icon color.`}
      control={
        <Switch
          checked={settings.sidebarThreadGroupTint}
          onCheckedChange={(checked) =>
            updateSettings({ sidebarThreadGroupTint: Boolean(checked) })
          }
          aria-label={gt`Group color background`}
        />
      }
    />
  );
}

function BoringSidebarMultilineRow() {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  return (
    <SettingsRow
      {...searchableSetting("boring-sidebar-multiline")}
      devicePreference
      className="px-0 py-2 sm:px-0"
      description={gt`Show folder threads on two lines: the title, then the items you place on the sidebar thread card in Appearance.`}
      control={
        <Switch
          checked={settings.boringSidebarMultilineRows}
          onCheckedChange={(checked) =>
            updateSettings({ boringSidebarMultilineRows: Boolean(checked) })
          }
          aria-label={gt`Two-line folder rows`}
        />
      }
    />
  );
}

function BroadcastModeRow() {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  return (
    <SettingsRow
      {...searchableSetting("broadcast-mode")}
      devicePreference
      description={gt`Hide detected emails, IP addresses and API keys on screen. Some details may still be visible. Sent and copied text stays unchanged.`}
      control={
        <Switch
          checked={settings.broadcastMode}
          onCheckedChange={(broadcastMode) => updateSettings({ broadcastMode })}
          aria-label={searchableSetting("broadcast-mode").title}
        />
      }
    />
  );
}

function KeepRunningInTrayRow() {
  const searchableSetting = useSearchableSetting();
  const { mode, setMode, requesting, permissionMessage } = useNotificationMode();
  const gt = useGT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      {...searchableSetting("keep-running-in-tray")}
      devicePreference
      description={
        navigator.platform.toLowerCase().includes("linux")
          ? gt`Closing the window keeps Agent-Native running in the system tray, so agents and remote connections keep working. Open or quit it from the tray icon. If your desktop has no system tray, closing the window quits Agent-Native.`
          : gt`Closing the window keeps Agent-Native running in the system tray, so agents and remote connections keep working. Open or quit it from the tray icon.`
      }
      status={permissionMessage}
      control={
        <>
          {settings.keepRunningInTray && !hasDesktopNotifications(mode) ? (
            <Button
              size="xs"
              variant="secondary"
              disabled={requesting}
              onClick={() =>
                void setMode(
                  hasNotificationSound(mode) ? "notifications-and-sound" : "notifications",
                )
              }
            >
              <T>Turn on notifications</T>
            </Button>
          ) : null}
          <Switch
            checked={settings.keepRunningInTray}
            onCheckedChange={(checked) => updateSettings({ keepRunningInTray: Boolean(checked) })}
            aria-label={gt`Keep running in tray`}
          />
        </>
      }
    />
  );
}

function ThreadPopoutWindowsRow() {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  return (
    <SettingsRow
      {...searchableSetting("thread-popout-windows")}
      devicePreference
      description={gt`Open a thread in its own window, from its title or right-click menu.`}
      control={
        <Switch
          checked={settings.threadPopoutWindowsEnabled}
          onCheckedChange={(checked) =>
            updateSettings({ threadPopoutWindowsEnabled: Boolean(checked) })
          }
          aria-label={gt`Thread pop-out windows`}
        />
      }
    />
  );
}

function FoldBackgroundUpdatesRow() {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  return (
    <SettingsRow
      {...searchableSetting("fold-background-updates")}
      devicePreference
      description={gt`Fold short subagent and pull request updates once a newer reply replaces them. Expand the work duration to see them again.`}
      control={
        <Switch
          checked={settings.foldBackgroundUpdates}
          onCheckedChange={(checked) => updateSettings({ foldBackgroundUpdates: Boolean(checked) })}
          aria-label={gt`Fold background updates`}
        />
      }
    />
  );
}

/** Signed out of T3 Connect, the row offers to sign in instead of its switch. */
function GuestLinksRowWithSignIn() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const { isSignedIn } = useAuth();
  const { openAuthPrompt } = useT3ConnectAuthPrompt();
  // `isSignedIn` is undefined until Clerk loads.
  if (isSignedIn !== false) return <GuestLinksRow />;
  return (
    <SettingsRow
      {...searchableSetting("guest-links")}
      description={gt`Share a thread with a guest who watches it live in a browser and sends messages you approve. Sign in to T3 Connect to use guest links.`}
      control={
        <Button size="sm" variant="outline" onClick={openAuthPrompt}>
          <T>Sign in</T>
        </Button>
      }
    />
  );
}

function GuestLinksRow() {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  const messages = useMessages();
  const scope = useOptionalSettingsScope();
  const primaryPolicy = usePrimaryManagedPolicy();
  // Guests arrive through T3 Connect, so a policy that turns Connect off turns this off too.
  const connectDenial = firstManagedDenial(
    scope
      ? scope.connectedEnvironments.map((environment) => environment.serverConfig?.managedPolicy)
      : [primaryPolicy],
    (policy) => managedCapabilityDenial(policy, "connect", messages),
  );
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("guest-links")}
      settingKeys={["guestSharingEnabled"]}
      // Turning guest links off still works without T3 Connect.
      managed={settings.guestSharingEnabled ? undefined : connectDenial}
      description={
        <T>
          Share a thread with a guest who watches it live in a browser and sends messages you
          approve. Needs T3 Connect: sign in and link this machine in{" "}
          <Link to="/settings/access" className="underline underline-offset-2">
            Sharing & access
          </Link>
          . Turning it off stops every guest link.
        </T>
      }
      control={
        <ScopedSwitch
          settingKeys={["guestSharingEnabled"]}
          checked={settings.guestSharingEnabled}
          onCheckedChange={(checked) => updateSettings({ guestSharingEnabled: Boolean(checked) })}
          aria-label={gt`Guest links`}
        />
      }
    />
  );
}

function WorkflowsRow() {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("workflows-beta")}
      settingKeys={["workflowsEnabled"]}
      description={gt`Run multi-step workflows from files in the workflows folder of this server's T3 home. Open them from the command palette. While off, nothing in that folder runs; runs wait until it is on again.`}
      control={
        <ScopedSwitch
          settingKeys={["workflowsEnabled"]}
          checked={settings.workflowsEnabled}
          onCheckedChange={(checked) => updateSettings({ workflowsEnabled: Boolean(checked) })}
          aria-label={gt`Workflows`}
        />
      }
    />
  );
}

const NO_GROUPING: Intl.NumberFormatOptions = { useGrouping: false };

function WorkflowSkippedRunsRow() {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["workflowSkippedRunsKept"]);
  const gt = useGT();
  if (!settings.workflowsEnabled) return null;
  const kept = settings.workflowSkippedRunsKept;
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("workflow-skipped-runs")}
      settingKeys={["workflowSkippedRunsKept"]}
      description={gt`How many skipped runs each workflow keeps in its history. Older skipped runs are deleted; runs that did something are always kept.`}
      resetAction={
        mixed || kept !== DEFAULT_WORKFLOW_SKIPPED_RUNS_KEPT ? (
          <SettingResetButton
            ariaLabel={gt`Reset skipped runs kept to default`}
            onClick={() =>
              updateSettings({ workflowSkippedRunsKept: DEFAULT_WORKFLOW_SKIPPED_RUNS_KEPT })
            }
          />
        ) : null
      }
      control={
        <div className="w-24">
          <NumberField
            value={mixed ? null : kept}
            min={0}
            max={MAX_WORKFLOW_SKIPPED_RUNS_KEPT}
            format={NO_GROUPING}
            size="sm"
            onValueCommitted={(value) => {
              if (value === null || !Number.isInteger(value) || (!mixed && value === kept)) return;
              updateSettings({ workflowSkippedRunsKept: value });
            }}
          >
            <NumberFieldGroup>
              <NumberFieldInput
                aria-label={gt`Skipped runs kept`}
                placeholder={mixed ? gt`Mixed` : undefined}
                onKeyDown={commitNumberFieldOnEnter}
              />
            </NumberFieldGroup>
          </NumberField>
        </div>
      }
    />
  );
}

function BackgroundCompactionRow() {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  const m = useMessages();
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("background-compaction-beta")}
      settingKeys={["backgroundCompactionEnabled"]}
      description={m(backgroundCompactionDescription)}
      control={
        <ScopedSwitch
          settingKeys={["backgroundCompactionEnabled"]}
          checked={settings.backgroundCompactionEnabled}
          onCheckedChange={(checked) =>
            updateSettings({ backgroundCompactionEnabled: Boolean(checked) })
          }
          aria-label={gt`Background compaction`}
        />
      }
    />
  );
}

/** Shows only when every machine in scope honors it. */
function FastWorktreeCheckoutRow() {
  const searchableSetting = useSearchableSetting();
  const { scope, connectedEnvironments } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  if (
    scope.kind === "project" ||
    scope.kind === "checkout" ||
    connectedEnvironments.length === 0 ||
    connectedEnvironments.some(
      (environment) =>
        environment.serverConfig?.environment.capabilities.fastWorktreeCheckout !== true,
    )
  )
    return null;
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("worktree-fast-checkout")}
      settingKeys={["fastWorktreeCheckout"]}
      description={gt`On Windows and Linux, prepares a new thread’s worktree while you type. If you don’t send, it’s deleted after five minutes. On a Mac, clones new worktrees from a cached checkout, which is deleted when you turn this off.`}
      control={
        <ScopedSwitch
          settingKeys={["fastWorktreeCheckout"]}
          checked={settings.fastWorktreeCheckout}
          onCheckedChange={(checked) => updateSettings({ fastWorktreeCheckout: Boolean(checked) })}
          aria-label={gt`Fast worktree checkout`}
        />
      }
    />
  );
}

/** Shows only when every machine in scope serves computer use, which only macOS servers do. */
function ComputerUseRow() {
  const searchableSetting = useSearchableSetting();
  const { scope, connectedEnvironments } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  const [setupOpen, setSetupOpen] = useState(false);
  const setupEnvironment = connectedEnvironments[0];
  if (
    scope.kind === "project" ||
    scope.kind === "checkout" ||
    setupEnvironment === undefined ||
    connectedEnvironments.some(
      (environment) => environment.serverConfig?.environment.capabilities.computerUse !== true,
    )
  )
    return null;
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("computer-use")}
      settingKeys={["enableComputerUse"]}
      description={gt`Let agents see and control apps on this Mac. Each thread asks first, and Stop ends it.`}
      control={
        <div className="flex items-center gap-3">
          {settings.enableComputerUse && connectedEnvironments.length === 1 ? (
            <Button size="sm" variant="outline" onClick={() => setSetupOpen(true)}>
              <T>Set up</T>
            </Button>
          ) : null}
          <ScopedSwitch
            settingKeys={["enableComputerUse"]}
            checked={settings.enableComputerUse}
            onCheckedChange={(checked) => updateSettings({ enableComputerUse: Boolean(checked) })}
            aria-label={gt`Computer use`}
          />
          {connectedEnvironments.length === 1 ? (
            <ComputerUseSetupDialog
              environmentId={setupEnvironment.environmentId}
              open={setupOpen}
              onOpenChange={setSetupOpen}
            />
          ) : null}
        </div>
      }
    />
  );
}

/** Shows only when every machine in scope honors it; older servers drop the setting. */
const AGENT_FEEDBACK_MODES = AgentFeedbackMode.literals;
const AGENT_FEEDBACK_MODE_LABELS: Record<AgentFeedbackMode, string> = {
  off: msg("Off"),
  "on-request": msg("When I ask"),
  auto: msg("Automatic"),
};
const AGENT_FEEDBACK_MODE_DESCRIPTIONS: Record<AgentFeedbackMode, string> = {
  off: msg("Agents send no feedback."),
  "on-request": msg(
    "When you ask, agents show you a short report about Agent-Native and send it if you approve.",
  ),
  auto: msg(
    "Agents also report Agent-Native problems they hit on their own, such as an Agent-Native tool that failed.",
  ),
};

function AgentFeedbackRow() {
  const searchableSetting = useSearchableSetting();
  const { scope, connectedEnvironments } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  const m = useMessages();
  const mixed = useScopedSettingsMixed(["agentFeedback"]);
  if (
    scope.kind === "project" ||
    scope.kind === "checkout" ||
    connectedEnvironments.length === 0 ||
    connectedEnvironments.some(
      (environment) => environment.serverConfig?.environment.capabilities.agentFeedback !== true,
    )
  )
    return null;
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("agent-feedback")}
      settingKeys={["agentFeedback"]}
      description={
        mixed
          ? gt`The selected machines use different agent feedback modes.`
          : m(AGENT_FEEDBACK_MODE_DESCRIPTIONS[settings.agentFeedback.mode])
      }
      control={
        <Select
          value={mixed ? null : settings.agentFeedback.mode}
          onValueChange={(mode) => {
            if (mode !== null) updateSettings({ agentFeedback: { mode } });
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-40" aria-label={gt`Agent feedback`}>
            <SelectValue>
              {(mode: AgentFeedbackMode | null) =>
                mode === null ? gt`Mixed` : m(AGENT_FEEDBACK_MODE_LABELS[mode])
              }
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {AGENT_FEEDBACK_MODES.map((mode) => (
              <SelectItem key={mode} hideIndicator value={mode}>
                {m(AGENT_FEEDBACK_MODE_LABELS[mode])}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}
function DeleteOldToolCallsRow() {
  const searchableSetting = useSearchableSetting();
  const { scope, connectedEnvironments } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  if (
    scope.kind === "project" ||
    scope.kind === "checkout" ||
    connectedEnvironments.length === 0 ||
    connectedEnvironments.some(
      (environment) =>
        environment.serverConfig?.environment.capabilities.deleteOldToolCalls !== true,
    )
  )
    return null;
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("delete-old-tool-calls")}
      settingKeys={["deleteOldToolCalls"]}
      description={gt`Permanently delete tool calls and reasoning after a subagent is idle for 2 days or another thread for 30 days, and long tool input and output from before a compaction after 2 days. Messages and answers stay. Runs only when the database is over 1 GiB.`}
      control={
        <ScopedSwitch
          settingKeys={["deleteOldToolCalls"]}
          checked={settings.deleteOldToolCalls}
          onCheckedChange={(checked) => updateSettings({ deleteOldToolCalls: Boolean(checked) })}
          aria-label={gt`Delete old tool calls`}
        />
      }
    />
  );
}
