export type NotificationApplication = Readonly<{ id: string; label: string }>;

// Public application bundle identifiers used by the native call detector and preference UI.
const applications: readonly NotificationApplication[] = Object.freeze(
  [
    ["com.google.Chrome", "Chrome"],
    ["com.google.Chrome.beta", "Chrome Beta"],
    ["org.mozilla.firefox", "Firefox"],
    ["us.zoom.xos", "Zoom"],
    ["com.tinyspeck.slackmacgap", "Slack"],
    ["company.thebrowser.Browser", "Arc"],
    ["company.thebrowser.dia", "Dia"],
    ["com.cisco.webexmeetingsapp", "Webex"],
    ["com.microsoft.teams2", "Microsoft Teams"],
    ["com.apple.Safari", "Safari"],
    ["net.whatsapp.WhatsApp", "WhatsApp"],
    ["com.electron.8x8---virtual-office", "8x8 Work"],
    ["io.aircall.phone", "Aircall"],
    ["com.apple.FaceTime", "FaceTime"],
    ["com.microsoft.edgemac", "Microsoft Edge"],
    ["com.tencent.tencentmeeting", "VooV Meeting"],
    ["app.tuple.app", "Tuple"],
    ["com.brave.Browser", "Brave Browser"],
    ["net.imput.helium", "Helium"],
    ["ai.perplexity.comet", "Comet"],
    ["com.hnc.Discord", "Discord"],
    ["com.vivaldi.Vivaldi", "Vivaldi"],
    ["com.openai.atlas", "ChatGPT Atlas"],
    ["app.zen-browser.zen", "Zen Browser"],
    ["com.electron.dialpad", "Dialpad"],
    ["com.electron.uberconference", "Dialpad Meetings"],
    ["com.gather.Gather", "Gather"],
    ["com.gather.GatherV2", "Gather V2"],
    ["com.operasoftware.Opera", "Opera"],
    ["com.clickup.desktop-app", "ClickUp"],
    ["com.larksuite.larkApp", "Lark"],
    ["inc.wonder.roam", "Roam"],
    ["com.ringcentral.glip", "RingCentral"],
    ["ru.yandex.desktop.telemost", "Yandex Telemost"],
    ["com.google.Chrome.app.kjgfgldnnfoeklkmfkjfagphfepbbdan", "Google Meet"],
    ["com.google.Chrome.beta.app.kjgfgldnnfoeklkmfkjfagphfepbbdan", "Google Meet"],
    ["company.thebrowser.dia.app.kjgfgldnnfoeklkmfkjfagphfepbbdan", "Google Meet"],
  ].map(([id, label]) => Object.freeze({ id: id!, label: label! })),
);
const applicationIds = new Set(applications.map((application) => application.id));
const canonicalIds = new Map(
  applications.map((application) => [application.id.toLowerCase(), application.id]),
);

export function listNotificationApplications(): readonly NotificationApplication[] {
  return applications;
}

export function isKnownNotificationApplicationId(id: unknown): id is string {
  return typeof id === "string" && applicationIds.has(id);
}

/** The person-facing name of a detected application, for copy such as "Turn off notifications for Zoom". */
export function notificationApplicationLabel(id: unknown): string | undefined {
  if (typeof id !== "string") return;
  const canonical = canonicalIds.get(id.toLowerCase()) ?? id;
  return applications.find((application) => application.id === canonical)?.label;
}

function canonicalApplicationId(id: unknown): string | undefined {
  return typeof id === "string" ? canonicalIds.get(id.toLowerCase()) : undefined;
}

/** Browser calls belong to their browser, not the conference provider running in its tab. */
export function notificationApplicationId(event: Record<string, unknown>): string | undefined {
  if (event.source === "browser") return canonicalApplicationId(event.browserBundleId);
  if (event.source !== "native") return;
  if (event.bundleId !== undefined) return canonicalApplicationId(event.bundleId);
  // Older detector events identify native conferencing applications only by platform.
  if (event.platform === "zoom") return "us.zoom.xos";
  if (event.platform === "teams") return "com.microsoft.teams2";
  return;
}

export function isDetectedNotificationSilenced(
  ids: readonly string[],
  event: Record<string, unknown>,
): boolean {
  const id = notificationApplicationId(event);
  return id !== undefined && ids.includes(id);
}
