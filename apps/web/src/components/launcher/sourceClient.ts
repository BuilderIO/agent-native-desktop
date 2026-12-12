export type SourceMod = {
  version: 1;
  app: "t3";
  base: string;
  name: string;
  instructions: string;
  patch: string;
};
export type SourceStatus = {
  prepared: boolean;
  saved: boolean;
  canRollback: boolean;
  preview: boolean;
  previewing: boolean;
};
type Request = {
  action:
    | "updates"
    | "create"
    | "open"
    | "close"
    | "prepare"
    | "status"
    | "review"
    | "preview"
    | "save"
    | "discard"
    | "rollback"
    | "apply"
    | "submit"
    | "sync"
    | "export"
    | "import"
    | "pop"
    | "shortcut"
    | "catalog"
    | "bounds";
  frequency?: "daily" | "manual" | "weekly" | "now";
  reviewedPatch?: string;
  mod?: SourceMod;
  rect?: { x: number; y: number; width: number; height: number } | null;
};
type Reply = Partial<SourceStatus> & {
  version?: string;
  available?: string | null;
  schedule?: "daily" | "manual" | "weekly";
  checkedAt?: number;
  workspace?: string;
  patch?: string;
  savedPatch?: string;
  mods?: SourceMod[];
  location?: string;
  path?: string;
  item?: SourceMod;
};
const bridge = (
  globalThis as typeof globalThis & {
    launcherPackages?: { source?: (request: Request) => Promise<Reply> };
  }
).launcherPackages;
export const hasSource = !!bridge?.source;
export function source(request: Request) {
  if (!bridge?.source) throw new Error("Source editing requires the desktop launcher.");
  return bridge.source(request);
}
