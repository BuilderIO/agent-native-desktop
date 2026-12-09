import { msg } from "gt-react";

type MsgText = string;

export type StarterModKind = "ai" | "ui";

export const MOD_PUBLISHER = "Agent-Native";
export const MOD_COMPATIBILITY = msg("Agent-Native app generation 2");

export interface StarterModOption {
  readonly featured?: boolean;
  readonly isNew?: boolean;
  readonly permissions: {
    readonly data: MsgText;
    readonly actions: MsgText;
    readonly triggers: MsgText;
  };
  readonly id: string;
  readonly appCatalogId: string;
  readonly appName: MsgText;
  readonly appIcon: string;
  readonly kind: StarterModKind;
  readonly title: MsgText;
  readonly tagline: MsgText;
  readonly defaultSelected?: boolean;
}

export const STARTER_MODS: ReadonlyArray<StarterModOption> = [];
