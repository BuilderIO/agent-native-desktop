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
  readonly smartFollowupsEnabled?: boolean;
  readonly splitInboxEnabled?: boolean;
  readonly checkRecipientsEnabled?: boolean;
  readonly modVersion: string;
  readonly agentsEnabled: boolean;
  readonly agentsPort: number | null;
  readonly agentsConnected: boolean;
  readonly restartNeeded: boolean;
  readonly sourceChanged: boolean;
}

type MailspringModId =
  | "keyboard-triage"
  | "mailspring-smart-followups"
  | "mailspring-split-inbox"
  | "mailspring-check-recipients";

type MailspringAction =
  | "mailspringStatus"
  | "mailspringLaunch"
  | "mailspringSetMod"
  | "mailspringSetAgents"
  | "mailspringRevertSource"
  | "mailspringRevealSource";

async function call(
  action: MailspringAction,
  enabled?: boolean,
  modId?: MailspringModId,
): Promise<MailspringStatus> {
  const reply = await source({
    action,
    ...(enabled === undefined ? {} : { enabled }),
    ...(modId && modId !== "keyboard-triage" ? { modId } : {}),
  });
  if (!reply.mailspring) throw new Error("Mailspring did not answer.");
  return reply.mailspring;
}

export const mailspringStatus = () => call("mailspringStatus");
export const mailspringLaunch = (modEnabled?: boolean) => call("mailspringLaunch", modEnabled);
export const mailspringSetMod = (enabled: boolean, modId?: MailspringModId) =>
  call("mailspringSetMod", enabled, modId);
export const mailspringSetAgents = (enabled: boolean) => call("mailspringSetAgents", enabled);
export const mailspringRevertSource = () => call("mailspringRevertSource");
export const mailspringRevealSource = () => call("mailspringRevealSource");
