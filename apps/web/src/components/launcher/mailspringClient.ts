import { source } from "./sourceClient";

export interface MailspringStatus {
  readonly supported: boolean;
  readonly installed: boolean;
  readonly version: string;
  readonly commit: string;
  readonly license: string;
  readonly sourcePath: string | null;
  readonly profilePath: string;
  readonly running: boolean;
  readonly engineVerified: boolean;
  readonly modEnabled: boolean;
  readonly modVersion: string;
  readonly agentsEnabled: boolean;
  readonly agentsPort: number | null;
  readonly agentsConnected: boolean;
  readonly restartNeeded: boolean;
  readonly sourceChanged: boolean;
}

type MailspringAction =
  | "mailspringStatus"
  | "mailspringInstall"
  | "mailspringLaunch"
  | "mailspringSetMod"
  | "mailspringSetAgents"
  | "mailspringRevertSource"
  | "mailspringRevealSource";

async function call(action: MailspringAction, enabled?: boolean): Promise<MailspringStatus> {
  const reply = await source({ action, ...(enabled === undefined ? {} : { enabled }) });
  if (!reply.mailspring) throw new Error("Mailspring did not answer.");
  return reply.mailspring;
}

export const mailspringStatus = () => call("mailspringStatus");
export const mailspringInstall = () => call("mailspringInstall");
export const mailspringLaunch = (modEnabled?: boolean) => call("mailspringLaunch", modEnabled);
export const mailspringSetMod = (enabled: boolean) => call("mailspringSetMod", enabled);
export const mailspringSetAgents = (enabled: boolean) => call("mailspringSetAgents", enabled);
export const mailspringRevertSource = () => call("mailspringRevertSource");
export const mailspringRevealSource = () => call("mailspringRevealSource");
