export type LauncherCommand =
  | { readonly action: "workspaceNotes"; readonly appId: string }
  | ({
      readonly appId: string;
      readonly version: string;
      readonly editionId: string;
      readonly generation: number;
    } & (
      | { readonly action: "open"; readonly checkedAt: number }
      | { readonly action: "inspect" }
      | { readonly action: "matchTheme"; readonly target: string; readonly enabled: boolean }
      | { readonly action: "undo"; readonly target: string }
    ));

export type LauncherControl = LauncherCommand & {
  readonly environmentId: string;
  readonly expires: number;
};

export type LauncherResult =
  | {
      readonly status: "workspace";
      readonly appId: string;
      readonly selection: string;
      readonly account?: string;
      readonly environmentId: string;
    }
  | { readonly status: "stale_target" | "unavailable" | "save_failed" }
  | { readonly status: "opened" }
  | {
      readonly status: "ok";
      readonly target: string;
      readonly matchTheme: boolean;
      readonly canUndo: boolean;
    };
