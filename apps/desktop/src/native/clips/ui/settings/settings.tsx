import {
  IconAdjustmentsHorizontal,
  IconArrowLeft,
  IconCalendar,
  IconCircleCheck,
  IconFlask,
  IconHistory,
  IconMicrophone,
  IconTool,
  IconVideo,
} from "@tabler/icons-react";
import type { ReactNode } from "react";
import { Switch } from "../components/ui/switch.tsx";
import { cn } from "../lib/utils.ts";
import { SettingsActionButton, SettingsGroup, SettingsRow } from "./settings-ui.tsx";

export type SettingsTab =
  | "general"
  | "recording"
  | "rewind"
  | "meetings"
  | "dictation"
  | "labs"
  | "advanced";
export interface SystemAccessRow {
  key: string;
  label: string;
  description: string;
  granted: boolean | null;
  onGrant: () => void;
}
export interface SettingsProps {
  tab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  onBack: () => void;
  meetingsEnabled?: boolean;
  dictationEnabled?: boolean;
  launchAtLogin: boolean;
  onLaunchAtLoginChange: (value: boolean) => void;
  hideWhenInactive: boolean;
  onHideWhenInactiveChange: (value: boolean) => void;
  accessRows: SystemAccessRow[];
  canOpenPrivacySettings: boolean;
  update: { label: string; description?: string | undefined; control: ReactNode; error?: string };
  renderTab: (tab: Exclude<SettingsTab, "general">) => ReactNode;
}
export function Settings(props: SettingsProps) {
  const tabs: Array<{ id: SettingsTab; label: string; icon: ReactNode }> = [
    {
      id: "general",
      label: "General",
      icon: <IconAdjustmentsHorizontal size={16} stroke={1.7} aria-hidden="true" />,
    },
    {
      id: "recording",
      label: "Recording",
      icon: <IconVideo size={16} stroke={1.7} aria-hidden="true" />,
    },
    {
      id: "rewind",
      label: "Rewind",
      icon: <IconHistory size={16} stroke={1.7} aria-hidden="true" />,
    },
    ...(props.meetingsEnabled
      ? [
          {
            id: "meetings" as const,
            label: "Meetings",
            icon: <IconCalendar size={16} stroke={1.7} aria-hidden="true" />,
          },
        ]
      : []),
    ...(props.dictationEnabled
      ? [
          {
            id: "dictation" as const,
            label: "Dictation",
            icon: <IconMicrophone size={16} stroke={1.7} aria-hidden="true" />,
          },
        ]
      : []),
    { id: "labs", label: "Labs", icon: <IconFlask size={16} stroke={1.7} aria-hidden="true" /> },
    {
      id: "advanced",
      label: "Advanced",
      icon: <IconTool size={16} stroke={1.7} aria-hidden="true" />,
    },
  ];
  const active = tabs.find((item) => item.id === props.tab) ?? tabs[0]!;
  return (
    <div
      data-tw-surface
      className="flex h-[560px] w-full flex-col overflow-hidden rounded-[14px] bg-background text-foreground"
    >
      <div className="grid min-h-0 flex-1 grid-cols-[176px_minmax(0,1fr)]">
        <nav
          className="flex min-w-0 flex-col gap-0.5 overflow-y-auto border-r border-border bg-muted/50 p-2.5 pt-3"
          aria-label="Settings sections"
        >
          <div className="flex items-center pb-2">
            <button
              type="button"
              className="flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-base font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              onClick={props.onBack}
            >
              <IconArrowLeft className="size-4 shrink-0" stroke={1.85} aria-hidden="true" />
              Back to app
            </button>
          </div>
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              className={cn(
                "flex min-h-8 w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-base font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                props.tab === item.id
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
              )}
              aria-current={props.tab === item.id ? "page" : undefined}
              onClick={() => props.onTabChange(item.id)}
            >
              {item.icon}
              <span className="flex-1 truncate">{item.label}</span>
            </button>
          ))}
        </nav>
        <main
          data-popover-scroll-region
          className="min-h-0 min-w-0 overflow-y-auto overscroll-contain scrollbar-gutter-both px-5 pb-6 pt-5"
          tabIndex={-1}
        >
          <h3 className="mx-auto mb-6 max-w-[620px] text-2xl font-semibold tracking-[-0.02em]">
            {active.label}
          </h3>
          {active.id === "general" ? (
            <div className="mx-auto grid w-full max-w-[620px] gap-7 pb-4">
              <SettingsGroup label="App">
                <SettingsRow
                  label="Open at login"
                  description="Open Clips automatically on login"
                  control={
                    <Switch
                      checked={props.launchAtLogin}
                      onCheckedChange={props.onLaunchAtLoginChange}
                      aria-label="Open at login"
                    />
                  }
                />
                <SettingsRow
                  label="Hide when inactive"
                  description="Close the Clips window when switching to another application"
                  control={
                    <Switch
                      checked={props.hideWhenInactive}
                      onCheckedChange={props.onHideWhenInactiveChange}
                      aria-label="Hide when inactive"
                    />
                  }
                />
              </SettingsGroup>
              <SettingsGroup label="System access">
                {props.accessRows.map((row) => (
                  <SettingsRow
                    key={row.key}
                    label={row.label}
                    description={row.description}
                    control={
                      row.granted === true ? (
                        <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
                          <IconCircleCheck className="size-4" stroke={1.8} aria-hidden="true" />
                          Granted
                        </span>
                      ) : props.canOpenPrivacySettings ? (
                        <SettingsActionButton onClick={row.onGrant}>
                          {row.granted === false ? "Grant" : "Open settings"}
                        </SettingsActionButton>
                      ) : (
                        <span className="text-sm text-muted-foreground">System prompt</span>
                      )
                    }
                  />
                ))}
              </SettingsGroup>
              <SettingsGroup label="Updates">
                <SettingsRow
                  label={props.update.label}
                  description={props.update.description}
                  control={props.update.control}
                >
                  {props.update.error ? (
                    <p className="text-xs text-destructive">{props.update.error}</p>
                  ) : null}
                </SettingsRow>
              </SettingsGroup>
            </div>
          ) : (
            props.renderTab(active.id)
          )}
        </main>
      </div>
    </div>
  );
}
