import type { NeedsYouRow } from "@t3tools/client-runtime/state/needs-you";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { memo } from "react";
import { View, useWindowDimensions } from "react-native";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { RowPressable } from "../../components/ui/RowPressable";
import { cn } from "../../lib/cn";
import type { SavedRemoteConnection } from "../../lib/connection";
import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import { useScaledTextRole } from "../settings/appearance/useScaledTextRole";
import {
  selectedThreadRowColors,
  THREAD_LIST_V2_ROW_CONTENT_CLASS_NAME,
  THREAD_LIST_V2_ROW_DIVIDERS,
  THREAD_LIST_V2_SIDEBAR_ROW_STYLE,
} from "./thread-list-v2-row-appearance";
import { STATUS_LABEL_BY_STATUS, ThreadListV2Section } from "./thread-list-v2-items";

type Pane = "screen" | "sidebar";

const NeedsYouListRow = memo(function NeedsYouListRow(props: {
  readonly row: NeedsYouRow;
  readonly pane: Pane;
  readonly selected: boolean;
  readonly project: EnvironmentProject | null;
  readonly environmentLabel: string | null;
  readonly showTrailingDivider: boolean;
  readonly onOpenThread: (thread: ScopedThreadRef) => void;
}) {
  const { row, onOpenThread } = props;
  const gt = useGT();
  const { fontScale } = useWindowDimensions();
  const titleTypography = useScaledTextRole("body");
  const sidebarPane = props.pane === "sidebar";
  const status = STATUS_LABEL_BY_STATUS[row.kind === "approval" ? "approval" : "input"]!;
  const actionLabel =
    row.kind === "approval"
      ? gt("Review", { $context: "verb, opens a chat waiting for approval" })
      : gt("Answer", { $context: "verb, opens a chat waiting for an answer" });
  const waitingLabel =
    row.kind === "approval" ? gt("Waiting for your approval") : gt("Waiting for your answer");
  const summary = row.summary ?? waitingLabel;
  const moreLabel =
    row.count > 1
      ? gt("{count, plural, one {{count} request waiting} other {{count} requests waiting}}", {
          count: row.count,
        })
      : null;
  const foreground = props.selected
    ? selectedThreadRowColors.foregroundClassName
    : sidebarPane
      ? "text-drawer-foreground"
      : "text-foreground";
  const mutedForeground = props.selected
    ? selectedThreadRowColors.mutedForegroundClassName
    : sidebarPane
      ? "text-drawer-foreground-muted"
      : "text-foreground-tertiary";
  const projectIconSize = titleTypography.fontSize * fontScale;
  const metaParts = [props.project?.title ?? null, props.environmentLabel, moreLabel].filter(
    (part): part is string => part !== null,
  );

  const content = (
    <>
      <View className="flex-row items-center gap-2">
        <SymbolView
          name={status.icon}
          size={16}
          tintColorClassName={
            props.selected ? selectedThreadRowColors.iconTintClassName : status.iconTintClassName
          }
          type="monochrome"
        />
        <Text className={cn("flex-1 text-base font-t3-medium", foreground)} numberOfLines={1}>
          {row.title}
        </Text>
        <Text
          className={cn(
            "shrink-0 text-sm font-t3-medium",
            props.selected ? selectedThreadRowColors.foregroundClassName : "text-primary-text",
          )}
        >
          {actionLabel}
        </Text>
      </View>
      <Text className={cn("mt-1 text-xs", mutedForeground)} numberOfLines={2}>
        {summary}
      </Text>
      {metaParts.length > 0 ? (
        <View className="mt-1 flex-row items-center gap-1.5">
          {props.project ? (
            <ProjectFavicon
              environmentId={row.thread.environmentId}
              faviconPath={props.project.faviconPath}
              projectIcon={props.project.projectIcon}
              size={projectIconSize * 0.8}
              projectTitle={props.project.title}
              workspaceRoot={props.project.workspaceRoot}
            />
          ) : null}
          <Text className={cn("shrink text-xs", mutedForeground)} numberOfLines={1}>
            {metaParts.join("  ·  ")}
          </Text>
        </View>
      ) : null}
    </>
  );

  return (
    <RowPressable
      accessibilityLabel={gt("{action}: {title}. {summary}", {
        action: actionLabel,
        title: row.title,
        summary,
      })}
      accessibilityRole="button"
      accessibilityState={{ selected: props.selected }}
      className={sidebarPane ? (props.selected ? "bg-thread-selected" : "bg-drawer") : "bg-screen"}
      interactionClassName={sidebarPane ? "bg-thread-hover" : "bg-row-hover"}
      interactionOpacity={props.selected ? 0 : 1}
      onPress={() => onOpenThread(row.thread)}
      style={sidebarPane ? THREAD_LIST_V2_SIDEBAR_ROW_STYLE : undefined}
    >
      {sidebarPane ? (
        content
      ) : (
        <View>
          <View className={THREAD_LIST_V2_ROW_CONTENT_CLASS_NAME}>{content}</View>
          {THREAD_LIST_V2_ROW_DIVIDERS && props.showTrailingDivider ? (
            <View className="ml-5 h-px bg-border-subtle" />
          ) : null}
        </View>
      )}
    </RowPressable>
  );
});

/**
 * Chats waiting on the user, above the thread list. A row only opens the chat, where the
 * request is answered; it never answers or dismisses one, and it leaves when the request does.
 */
export const NeedsYouSection = memo(function NeedsYouSection(props: {
  readonly rows: ReadonlyArray<NeedsYouRow>;
  readonly pane?: Pane;
  readonly selectedThreadKey: string | null;
  readonly projectByKey: ReadonlyMap<string, EnvironmentProject>;
  readonly savedConnectionsById: Readonly<Record<string, SavedRemoteConnection>>;
  readonly onOpenThread: (thread: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  if (props.rows.length === 0) return null;
  const pane = props.pane ?? "screen";
  const labelEnvironments = Object.keys(props.savedConnectionsById).length > 1;
  return (
    <View>
      <ThreadListV2Section label={gt("Needs you")} pane={pane} />
      {props.rows.map((row, index) => (
        <NeedsYouListRow
          key={row.key}
          row={row}
          pane={pane}
          selected={
            props.selectedThreadKey ===
            scopedThreadKey(row.thread.environmentId, row.thread.threadId)
          }
          project={
            props.projectByKey.get(scopedProjectKey(row.thread.environmentId, row.projectId)) ??
            null
          }
          environmentLabel={
            labelEnvironments
              ? (props.savedConnectionsById[row.thread.environmentId]?.environmentLabel ?? null)
              : null
          }
          showTrailingDivider={index < props.rows.length - 1}
          onOpenThread={props.onOpenThread}
        />
      ))}
    </View>
  );
});
