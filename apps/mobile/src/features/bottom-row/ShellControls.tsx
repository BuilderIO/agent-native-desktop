import type { AppSymbolName } from "../../components/ui/AppSymbol";
import type { ReactNode } from "react";
import { Pressable, type ViewStyle } from "react-native";

import { GlassSurface } from "../../components/ui/GlassSurface";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { useAppNavigation } from "../workspace-apps/useAppNavigation";
import type { AppSurface } from "../workspace-apps/appViewSurface";
import { useGT } from "gt-react-native";

/** One icon button inside a capsule. */
export const SHELL_ICON_SIZE = 40;
/** Padding between a capsule's edge and its buttons. */
export const SHELL_CAPSULE_PADDING = 4;

/** The capsule's width for a number of icon buttons. */
export const capsuleWidth = (buttons: number) =>
  buttons * SHELL_ICON_SIZE + 2 * SHELL_CAPSULE_PADDING;

export function IconCapsule(props: {
  readonly children: ReactNode;
  readonly height?: number;
  readonly style?: ViewStyle;
}) {
  const height = props.height ?? SHELL_ICON_SIZE + 2 * SHELL_CAPSULE_PADDING;
  return (
    <GlassSurface
      chrome="none"
      className="border border-composer-border"
      glassEffectStyle="regular"
      tintColor="transparent"
      fallbackClassName="border border-composer-border bg-composer-surface"
      style={[
        {
          height,
          borderRadius: height / 2,
          borderCurve: "continuous",
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: SHELL_CAPSULE_PADDING,
        },
        props.style,
      ]}
    >
      {props.children}
    </GlassSurface>
  );
}

export function ShellIconButton(props: {
  readonly label: string;
  readonly symbol: AppSymbolName;
  readonly selected?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={props.selected === undefined ? undefined : { selected: props.selected }}
      hitSlop={4}
      onPress={props.onPress}
      className={
        props.selected
          ? "items-center justify-center rounded-full bg-primary/15 active:opacity-70"
          : "items-center justify-center rounded-full active:opacity-70"
      }
      style={{ width: SHELL_ICON_SIZE, height: SHELL_ICON_SIZE }}
    >
      <SymbolView
        name={props.symbol}
        size={17}
        tintColorClassName={props.selected ? "accent-primary" : "accent-icon"}
        type="monochrome"
      />
    </Pressable>
  );
}

/**
 * Chats, Apps and Settings as a small floating rail, for the chat column beside a full-height app:
 * the bottom of that column belongs to the chat bar alone.
 */
export function WorkspaceRail() {
  const gt = useGT();
  const navigation = useAppNavigation();
  const selectTab = useSelectWorkspaceTab();
  return (
    <IconCapsule>
      <ShellIconButton
        label={gt("Chats")}
        symbol="text.bubble"
        selected={navigation.selectedTab === "threads"}
        onPress={() => navigation.dispatch({ type: "tab", tab: "chats" })}
      />
      <ShellIconButton
        label={gt("Apps")}
        symbol="square.grid.2x2"
        selected={navigation.selectedTab === "apps"}
        onPress={() => navigation.dispatch({ type: "tab", tab: "apps" })}
      />
      <ShellIconButton
        label={gt("Settings")}
        symbol="gearshape"
        onPress={() => selectTab("settings")}
      />
    </IconCapsule>
  );
}

export const APP_CONTROLS_WIDTH = capsuleWidth(3);

/** The open app's own controls, beside the chat bar: there is no header over the app. */
export function AppControls(props: { readonly surface: AppSurface; readonly height: number }) {
  const gt = useGT();
  const { surface } = props;
  return (
    <IconCapsule height={props.height}>
      <ShellIconButton label={gt("Back to apps")} symbol="chevron.left" onPress={surface.onBack} />
      <ShellIconButton label={gt("Reload")} symbol="arrow.clockwise" onPress={surface.onReload} />
      <ShellIconButton label={gt("Chat")} symbol="bubble.left" onPress={surface.onChat} />
    </IconCapsule>
  );
}

/** A round floating button for the chat's top corners. */
export function FloatingIconButton(props: {
  readonly label: string;
  readonly symbol: AppSymbolName;
  readonly expanded?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <IconCapsule height={SHELL_ICON_SIZE + 4} style={{ paddingHorizontal: 2 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={props.label}
        accessibilityState={props.expanded === undefined ? undefined : { expanded: props.expanded }}
        hitSlop={4}
        onPress={props.onPress}
        className="items-center justify-center rounded-full active:opacity-70"
        style={{ width: SHELL_ICON_SIZE, height: SHELL_ICON_SIZE }}
      >
        <SymbolView
          name={props.symbol}
          size={18}
          tintColorClassName="accent-icon"
          type="monochrome"
        />
      </Pressable>
    </IconCapsule>
  );
}
