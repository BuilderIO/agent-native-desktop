import { defaultMeetingPreferences } from "./preferences.ts";
import { listNotificationApplications } from "./notification-applications.ts";
import type {
  NotificationPreferencesSnapshot,
  NotificationPreferencesUpdate,
} from "./notification-preferences.ts";
import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import {
  bootMeetingAuxiliary,
  type AuxiliaryActions,
  type AuxiliaryWindow,
  type NotesRequestResult,
  type PermissionKind,
  type Rect,
  type SurfaceWindowOptions,
} from "./auxiliary.ts";

async function flush(): Promise<void> {
  for (let step = 0; step < 40; step++) await Promise.resolve();
}

class FakeWindow implements AuxiliaryWindow {
  listener?: (event: { preventDefault(): void }, url: string) => void;
  shown = 0;
  hidden = 0;
  destroyed = false;
  loads: string[] = [];
  focusable: boolean[] = [];
  bounds: Rect[] = [];
  protections: boolean[] = [];
  mouseEvents: boolean[] = [];
  setContentProtection: ((value: boolean) => void) | undefined = (value) => {
    this.protections.push(value);
  };
  setIgnoreMouseEvents: ((value: boolean) => void) | undefined = (value) => {
    this.mouseEvents.push(value);
  };
  webContents = {
    on: (_event: "will-navigate", listener: NonNullable<FakeWindow["listener"]>) => {
      this.listener = listener;
    },
    setWindowOpenHandler: (handler: () => { action: "deny" }) => {
      NodeAssert.equal(handler().action, "deny");
    },
  };
  constructor(capabilities = true) {
    if (!capabilities) {
      this.setContentProtection = undefined;
      this.setIgnoreMouseEvents = undefined;
    }
  }
  setFocusable(value: boolean) {
    this.focusable.push(value);
  }
  setBounds(value: Rect) {
    this.bounds.push({ ...value });
  }
  showInactive() {
    this.shown++;
  }
  hide() {
    this.hidden++;
  }
  async loadURL(url: string) {
    this.loads.push(url);
  }
  isDestroyed() {
    return this.destroyed;
  }
  destroy() {
    this.destroyed = true;
  }
  navigate(url: string) {
    let prevented = false;
    this.listener!(
      {
        preventDefault() {
          prevented = true;
        },
      },
      url,
    );
    NodeAssert.equal(prevented, true);
  }
}

function markup(window: FakeWindow): string {
  return decodeURIComponent(window.loads.at(-1)!);
}

function hrefs(window: FakeWindow): string[] {
  return [...markup(window).matchAll(/href="([^"]+)"/g)].map((match) =>
    match[1]!.replaceAll("&amp;", "&"),
  );
}

function href(window: FakeWindow, fragment: string): string {
  const found = hrefs(window).find((value) => value.includes(fragment));
  NodeAssert.ok(found, `expected an action href containing ${fragment}`);
  return found!;
}

type FixtureActions = Pick<
  AuxiliaryActions,
  | "recheckPermissions"
  | "openNotes"
  | "requestNotes"
  | "snoozePresence"
  | "dismissPrivacy"
  | "connectCalendar"
  | "enableNotifications"
  | "updateMeetingPreferences"
  | "notificationSettings"
> & {
  openPermissionSettings?: (permission: PermissionKind) => void | Promise<void>;
};

function fixture(
  options: { backgroundProof?: boolean; capabilities?: boolean; actions?: FixtureActions } = {},
) {
  let owner = true;
  let area: Rect = { x: 0, y: 0, width: 1000, height: 800 };
  const calls: string[] = [];
  const windows: FakeWindow[] = [];
  const optionsSeen: SurfaceWindowOptions[] = [];
  const recordPermission = (permission: PermissionKind) => {
    calls.push(`settings:${permission}`);
  };
  const provided = options.actions;
  const actions: AuxiliaryActions = provided
    ? {
        openPermissionSettings: provided.openPermissionSettings ?? recordPermission,
        ...(provided.recheckPermissions ? { recheckPermissions: provided.recheckPermissions } : {}),
        ...(provided.openNotes ? { openNotes: provided.openNotes } : {}),
        ...(provided.connectCalendar ? { connectCalendar: provided.connectCalendar } : {}),
        ...(provided.updateMeetingPreferences
          ? { updateMeetingPreferences: provided.updateMeetingPreferences }
          : {}),
        ...(provided.notificationSettings
          ? { notificationSettings: provided.notificationSettings }
          : {}),
        ...(provided.enableNotifications
          ? { enableNotifications: provided.enableNotifications }
          : {}),
        ...(provided.requestNotes ? { requestNotes: provided.requestNotes } : {}),
        ...(provided.snoozePresence ? { snoozePresence: provided.snoozePresence } : {}),
        ...(provided.dismissPrivacy ? { dismissPrivacy: provided.dismissPrivacy } : {}),
      }
    : {
        openPermissionSettings: recordPermission,
        recheckPermissions: () => {
          calls.push("refresh");
        },
        openNotes: () => {
          calls.push("open-notes");
        },
        requestNotes: () => {
          calls.push("request-notes");
          return { success: true };
        },
        snoozePresence: (hours: number) => {
          calls.push(`snooze:${hours}`);
        },
        dismissPrivacy: () => {
          calls.push("dismiss-privacy");
        },
      };
  const auxiliary = bootMeetingAuxiliary({
    platform: "darwin",
    createWindow(windowOptions) {
      optionsSeen.push(windowOptions);
      const window = new FakeWindow(options.capabilities ?? true);
      windows.push(window);
      return window;
    },
    workArea: () => area,
    isOwnerCurrent: () => owner,
    ...(options.backgroundProof ? { backgroundProof: true } : {}),
    actions,
  });
  return {
    auxiliary,
    calls,
    windows,
    optionsSeen,
    setWorkArea(next: Rect) {
      area = next;
    },
    revokeOwner() {
      owner = false;
    },
  };
}

const denied = {
  microphone: "denied",
  "system-audio": "unknown",
  accessibility: "granted",
  calendar: "unknown",
} as const;

NodeTest.test("calendar connection cannot expose an OS calendar permission repair", async () => {
  const f = fixture();
  try {
    await f.auxiliary.showPermissions(denied, "calendar", {
      calendar: "not-connected",
      notifications: "unknown",
    });
    const window = f.windows[0]!;
    NodeAssert.match(markup(window), /Calendar connection/);
    NodeAssert.doesNotMatch(markup(window), /Open Calendar settings|\/open\/calendar/);
  } finally {
    f.auxiliary.dispose();
  }
});

NodeTest.test("auxiliary windows are local, background, and torn down on dispose", async () => {
  const f = fixture();
  await f.auxiliary.showStatus({ title: "Status", body: "Body" });
  await f.auxiliary.showPreview({ title: "Preview", body: "Body" });
  await f.auxiliary.showAccessibility({ title: "Access", body: "Body" });
  await f.auxiliary.showPrivacy({ screenSharing: true, captureProtected: true });
  await f.auxiliary.showPermissions(denied);
  await f.auxiliary.showPresence({ participants: [{ name: "Ada" }] });
  NodeAssert.equal(f.windows.length, 6);
  NodeAssert.ok(
    f.optionsSeen.every(
      (o) =>
        o.focusable === false &&
        o.show === false &&
        o.frame === false &&
        o.transparent === true &&
        o.webPreferences.nodeIntegration === false &&
        o.webPreferences.contextIsolation === true &&
        o.webPreferences.sandbox === true &&
        o.webPreferences.webSecurity === true &&
        o.webPreferences.focusOnNavigation === false,
    ),
  );
  NodeAssert.ok(f.windows.every((w) => w.shown === 1 && w.focusable.every((v) => v === false)));
  f.auxiliary.dispose();
  f.auxiliary.dispose();
  f.auxiliary.revoke();
  NodeAssert.ok(f.windows.every((w) => w.destroyed));
  await f.auxiliary.showStatus({ title: "Later", body: "Body" });
  NodeAssert.equal(f.windows.length, 6);
});

NodeTest.test("background proof hides every surface instead of presenting it", async () => {
  const f = fixture({ backgroundProof: true });
  await f.auxiliary.showStatus({ title: "Status", body: "Body" });
  const window = f.windows[0]!;
  NodeAssert.equal(window.shown, 0);
  NodeAssert.equal(window.hidden, 1);
});

NodeTest.test(
  "permission guide shows capture statuses and one selected-permission action",
  async () => {
    const f = fixture();
    await f.auxiliary.showPermissions(denied, "system-audio");
    const window = f.windows[0]!;
    const html = markup(window);
    NodeAssert.match(html, /data-state="denied"/);
    NodeAssert.match(html, /data-state="unknown"/);
    NodeAssert.match(html, /data-state="granted"/);
    NodeAssert.equal((html.match(/Open /g) ?? []).length, 1);
    NodeAssert.match(html, /Open System audio settings/);
    NodeAssert.doesNotMatch(html, /camera|extension/i);
    NodeAssert.doesNotMatch(html, /request/i);
    NodeAssert.equal(href(window, "/open/").endsWith("/system-audio"), true);
    window.navigate(href(window, "/refresh"));
    await flush();
    NodeAssert.deepEqual(f.calls, ["refresh"]);
  },
);

NodeTest.test("selecting a pending permission retargets the single settings action", async () => {
  const f = fixture();
  await f.auxiliary.showPermissions(denied, "system-audio");
  const window = f.windows[0]!;
  window.navigate(href(window, "/select/0"));
  await flush();
  NodeAssert.equal(href(window, "/open/").endsWith("/microphone"), true);
  window.navigate(href(window, "/open/microphone"));
  await flush();
  NodeAssert.deepEqual(f.calls, ["settings:microphone"]);
});

NodeTest.test("all-granted permissions hide the guide without inferring anything", async () => {
  const f = fixture();
  await f.auxiliary.showPermissions(denied);
  const window = f.windows[0]!;
  await f.auxiliary.showPermissions({
    microphone: "granted",
    "system-audio": "granted",
    accessibility: "granted",
    calendar: "granted",
  });
  NodeAssert.equal(window.hidden, 1);
  window.navigate(href(window, "/open/microphone"));
  await flush();
  NodeAssert.deepEqual(f.calls, []);
});

NodeTest.test(
  "explicit access status stays visible when every OS permission is granted",
  async () => {
    const f = fixture();
    await f.auxiliary.showPermissions(
      {
        microphone: "granted",
        "system-audio": "granted",
        accessibility: "granted",
        calendar: "granted",
      },
      undefined,
      undefined,
      "status",
    );
    NodeAssert.equal(f.windows.length, 1);
    const window = f.windows[0]!;
    NodeAssert.match(markup(window), /Meeting access/);
    NodeAssert.match(markup(window), /Microphone/);
    NodeAssert.doesNotMatch(markup(window), /Select a permission, then open settings/);
    NodeAssert.equal(window.hidden, 0);
    NodeAssert.equal(
      hrefs(window).some((url) => url.includes("/open/")),
      false,
    );
    window.navigate(href(window, "/dismiss"));
    await flush();
    NodeAssert.equal(window.hidden, 1);
    NodeAssert.deepEqual(f.calls, []);
  },
);

NodeTest.test("an action from an older render cannot dispatch on a reused window", async () => {
  const f = fixture();
  const statuses = {
    microphone: "denied",
    "system-audio": "unknown",
    accessibility: "granted",
    calendar: "granted",
  } as const;
  await f.auxiliary.showPermissions(statuses);
  const window = f.windows[0]!;
  const stale = href(window, "/open/microphone");
  await f.auxiliary.showPermissions(statuses);
  window.navigate(stale);
  await flush();
  NodeAssert.deepEqual(f.calls, []);
  window.navigate(href(window, "/open/microphone"));
  await flush();
  NodeAssert.deepEqual(f.calls, ["settings:microphone"]);
});

NodeTest.test("a hidden window cannot dispatch its last rendered action", async () => {
  const f = fixture();
  await f.auxiliary.showPresence({ participants: [{ name: "Ada" }], allowRequestNotes: true });
  const window = f.windows[0]!;
  const request = href(window, "/request-notes");
  f.auxiliary.hide("presence");
  window.navigate(request);
  await flush();
  NodeAssert.deepEqual(f.calls, []);
});

NodeTest.test("owner revocation between click and microtask prevents the host write", async () => {
  const f = fixture();
  await f.auxiliary.showPresence({ participants: [{ name: "Ada" }], allowRequestNotes: true });
  const window = f.windows[0]!;
  window.navigate(href(window, "/request-notes"));
  f.revokeOwner();
  await flush();
  NodeAssert.deepEqual(f.calls, []);
});

NodeTest.test("note request shows pending, retries after failure, then confirms", async () => {
  let resolve!: (result: NotesRequestResult) => void;
  let next: NotesRequestResult | Promise<NotesRequestResult> = new Promise((done) => {
    resolve = done;
  });
  const f = fixture({
    actions: {
      requestNotes: () => {
        f.calls.push("request-notes");
        return next;
      },
    },
  });
  await f.auxiliary.showPresence({ participants: [{ name: "Ada" }], allowRequestNotes: true });
  const window = f.windows[0]!;
  window.navigate(href(window, "/request-notes"));
  await flush();
  NodeAssert.match(markup(window), /Requesting notes/);
  NodeAssert.equal(
    hrefs(window).some((value) => value.includes("/request-notes")),
    false,
  );
  resolve({ success: false, error: "Could not request notes. Try again." });
  await flush();
  const retry = markup(window);
  NodeAssert.match(retry, /Could not request notes. Try again./);
  NodeAssert.equal(
    hrefs(window).some((value) => value.includes("/request-notes")),
    true,
  );
  next = { success: true };
  window.navigate(href(window, "/request-notes"));
  await flush();
  NodeAssert.deepEqual(f.calls, ["request-notes", "request-notes"]);
  NodeAssert.match(markup(window), /Notes requested/);
});

NodeTest.test(
  "failed snooze keeps the presence card available; invalid hours are ignored",
  async () => {
    const f = fixture({
      actions: {
        snoozePresence: async () => {
          throw new Error("Fixture failure");
        },
      },
    });
    await f.auxiliary.showPresence({ participants: [{ name: "Ada" }], permissionNeeded: true });
    const window = f.windows[0]!;
    const invalid = href(window, "/snooze/1").replace("/snooze/1", "/snooze/3");
    window.navigate(invalid);
    await flush();
    NodeAssert.equal(window.hidden, 0);
    window.navigate(href(window, "/snooze/1"));
    await flush();
    NodeAssert.equal(window.hidden, 0);
    NodeAssert.equal(window.shown, 1);
  },
);

NodeTest.test("content is escaped and only exact local actions navigate", async () => {
  const f = fixture();
  await f.auxiliary.showPreview({
    title: "<img src=x onerror=alert(1)>",
    body: "<script>bad()</script> & \"quoted\" 'single'",
  });
  const window = f.windows[0]!;
  const html = markup(window);
  NodeAssert.doesNotMatch(html, /<img/);
  NodeAssert.doesNotMatch(html, /<script>bad/);
  NodeAssert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  NodeAssert.match(html, /&lt;script&gt;bad\(\)&lt;\/script&gt;/);
  NodeAssert.match(html, /&amp;/);
  NodeAssert.match(html, /&quot;/);
  NodeAssert.match(html, /&#39;/);
  NodeAssert.match(html, /default-src 'none'/);
  for (const url of [
    "https://evil.example/",
    "javascript:alert(1)",
    "data:text/html,<script>1</script>",
    "file:///etc/passwd",
    "aux-action://preview/dismiss",
    "aux-action://preview/1/dismiss",
    "aux-action://permissions/1/open/microphone",
    "aux-action://status/1/dismiss",
    "aux-action://preview/1/dismiss/extra",
    "aux-action://preview/1/dismiss?x=1",
    "aux-action://constructor/1/x",
    "aux-action://preview/1//",
    "aux-action://user@preview/1/dismiss",
  ]) {
    window.navigate(url);
  }
  NodeAssert.deepEqual(f.calls, []);
  NodeAssert.equal(window.hidden, 0);
});

NodeTest.test("bounds clamp into a negative work area", async () => {
  const f = fixture();
  f.setWorkArea({ x: -1920, y: -1080, width: 1920, height: 1080 });
  await f.auxiliary.showAccessibility({
    title: "Access",
    body: "Body",
    bounds: { x: 0, y: 0, width: 558, height: 124 },
  });
  const placed = f.windows[0]!.bounds.at(-1)!;
  NodeAssert.equal(placed.width, 558);
  NodeAssert.equal(placed.height, 124);
  NodeAssert.ok(placed.x >= -1920 && placed.x + placed.width <= 0);
  NodeAssert.ok(placed.y >= -1080 && placed.y + placed.height <= 0);
  await f.auxiliary.showPermissions(denied);
  const guide = f.windows[1]!.bounds.at(-1)!;
  NodeAssert.ok(guide.x >= -1920 && guide.x + guide.width <= 0);
  NodeAssert.ok(guide.y >= -1080 && guide.y + guide.height <= 0);
  await f.auxiliary.showPresence({ participants: [{ name: "Ada" }, { name: "Grace" }] });
  const rail = f.windows[2]!.bounds.at(-1)!;
  NodeAssert.equal(rail.width, 52);
  NodeAssert.equal(rail.height, 52 + 8 + 48);
  await f.auxiliary.showAccessibility({
    title: "Access",
    body: "Body",
    bounds: { x: 500, y: 500, width: 9000, height: 9000 },
  });
  const oversized = f.windows[0]!.bounds.at(-1)!;
  NodeAssert.ok(oversized.width <= 1920 && oversized.height <= 1080);
  NodeAssert.ok(oversized.x >= -1920 && oversized.x + oversized.width <= 0);
  NodeAssert.ok(oversized.y >= -1080 && oversized.y + oversized.height <= 0);
});

NodeTest.test("presence rail expands, collapses, and dismisses as distinct actions", async () => {
  const f = fixture();
  await f.auxiliary.showPresence({
    participants: [{ name: "Ada Lovelace" }, { name: "Grace Hopper" }],
  });
  const window = f.windows[0]!;
  NodeAssert.match(markup(window), /class="rail"/);
  NodeAssert.doesNotMatch(markup(window), /class="card"/);
  NodeAssert.match(markup(window), />AL</);
  NodeAssert.match(markup(window), />GH</);
  NodeAssert.equal(
    hrefs(window).some((value) => value.includes("/request-notes")),
    false,
  );
  window.navigate(href(window, "/expand"));
  await flush();
  const expanded = markup(window);
  NodeAssert.match(expanded, /class="card"/);
  NodeAssert.match(expanded, /Ada Lovelace/);
  NodeAssert.match(expanded, /Grace Hopper/);
  window.navigate(href(window, "/collapse"));
  await flush();
  NodeAssert.match(markup(window), /class="rail"/);
  window.navigate(href(window, "/expand"));
  await flush();
  window.navigate(href(window, "/dismiss"));
  await flush();
  NodeAssert.equal(window.hidden, 1);
});

NodeTest.test("expanded state overrides the default rail choice", async () => {
  const f = fixture();
  await f.auxiliary.showPresence({ participants: [{ name: "Ada" }], expanded: true });
  NodeAssert.match(markup(f.windows[0]!), /class="card"/);
  await f.auxiliary.showPresence({
    participants: [{ name: "Ada" }],
    allowRequestNotes: true,
    expanded: false,
  });
  NodeAssert.match(markup(f.windows[0]!), /class="rail"/);
});

NodeTest.test("privacy protection is requested honestly and only when supported", async () => {
  const f = fixture({ actions: {} });
  await f.auxiliary.showPrivacy({
    screenSharing: true,
    captureProtected: true,
    message: "Fixture note.",
  });
  const window = f.windows[0]!;
  NodeAssert.deepEqual(window.protections, [true]);
  NodeAssert.deepEqual(window.mouseEvents, [true]);
  const html = markup(window);
  NodeAssert.match(html, /Capture protection requested\./);
  NodeAssert.doesNotMatch(html, /excluded|guarantee/i);

  const bare = fixture({ capabilities: false, actions: {} });
  await bare.auxiliary.showPrivacy({ screenSharing: true, captureProtected: true });
  const bareWindow = bare.windows[0]!;
  NodeAssert.deepEqual(bareWindow.protections, []);
  NodeAssert.deepEqual(bareWindow.mouseEvents, []);
  NodeAssert.match(markup(bareWindow), /Capture protection unavailable\./);

  const dismissCalls: string[] = [];
  const interactive = fixture({
    actions: {
      dismissPrivacy: () => {
        dismissCalls.push("dismiss-privacy");
      },
    },
  });
  await interactive.auxiliary.showPrivacy({ screenSharing: true, captureProtected: true });
  const dismissable = interactive.windows[0]!;
  NodeAssert.deepEqual(dismissable.mouseEvents, [false]);
  dismissable.navigate(href(dismissable, "/dismiss"));
  await flush();
  NodeAssert.deepEqual(dismissCalls, ["dismiss-privacy"]);
  NodeAssert.equal(dismissable.hidden, 1);
});

NodeTest.test("there is no listening banner: the capsule already carries the state", async () => {
  // Retired 11/10 with Steve's P0: the "Meeting audio is being captured." banner was ours, not
  // the reference's (its only "Listening" is the nub's own aria-label, nub-mzdBUjNK.js:6315),
  // and the capsule bars already show the state.
  const f = fixture();
  await f.auxiliary.showStatus({ title: "Note <ready>", body: "Body & more" });
  const html = markup(f.windows[0]!);
  NodeAssert.match(html, /Note &lt;ready&gt;/);
  NodeAssert.match(html, /Body &amp; more/);
  NodeAssert.doesNotMatch(html, /Note <ready>/);
  NodeAssert.equal(f.windows.length, 1);
});

NodeTest.test("permission guide dismissal releases its host watcher", async () => {
  const windows: FakeWindow[] = [];
  const hidden: string[] = [];
  const surface = bootMeetingAuxiliary({
    createWindow: () => {
      const window = new FakeWindow();
      windows.push(window);
      return window;
    },
    workArea: { x: 0, y: 0, width: 900, height: 700 },
    isOwnerCurrent: () => true,
    actions: { openPermissionSettings() {} },
    onHide: (kind: string) => hidden.push(kind),
  });
  try {
    await surface.showPermissions({
      microphone: "denied",
      "system-audio": "unknown",
      accessibility: "granted",
      calendar: "unknown",
    });
    windows[0]!.navigate(href(windows[0]!, "/dismiss"));
    NodeAssert.deepEqual(hidden, ["permissions"]);
  } finally {
    surface.dispose();
  }
});

NodeTest.test(
  "setup stays open for calendar and notification steps after capture access is granted",
  async () => {
    const f = fixture();
    await f.auxiliary.showPermissions(
      {
        microphone: "granted",
        "system-audio": "granted",
        accessibility: "granted",
        calendar: "unknown",
      },
      undefined,
      { calendar: "unavailable", notifications: "unknown" },
    );
    const window = f.windows[0]!;
    NodeAssert.match(markup(window), /Set up Meeting Notes/);
    NodeAssert.match(markup(window), /Calendar connection/);
    NodeAssert.match(markup(window), /Unavailable/);
    NodeAssert.match(markup(window), /Notifications/);
    NodeAssert.doesNotMatch(markup(window), /Ready to take notes/);
  },
);

NodeTest.test("microphone-only setup is ready without screen recording access", async () => {
  const f = fixture();
  const statuses = {
    microphone: "granted",
    "system-audio": "denied",
    accessibility: "granted",
    calendar: "granted",
  } as const;
  const setup = { calendar: "connected", notifications: "granted" } as const;
  try {
    await f.auxiliary.showPermissions(statuses, undefined, setup, "status", { systemAudio: false });
    const window = f.windows[0]!;
    NodeAssert.match(markup(window), /Ready to take notes/);
    NodeAssert.doesNotMatch(markup(window), /System audio/);
    await f.auxiliary.showPermissions(statuses, undefined, setup, "status", { systemAudio: true });
    NodeAssert.doesNotMatch(markup(window), /Ready to take notes/);
    NodeAssert.match(markup(window), /Open System audio settings/);
  } finally {
    f.auxiliary.dispose();
  }
});

NodeTest.test(
  "setup actions recover from rejection, coalesce clicks and cannot reopen after dismissal",
  async () => {
    let count = 0;
    let release!: () => void;
    const f = fixture({
      actions: {
        enableNotifications() {
          count++;
          if (count === 1) return Promise.reject(new Error("private OS detail"));
          return new Promise<void>((done) => {
            release = done;
          });
        },
      },
    });
    await f.auxiliary.showPermissions(
      {
        microphone: "granted",
        "system-audio": "granted",
        accessibility: "granted",
        calendar: "granted",
      },
      undefined,
      { calendar: "connected", notifications: "unknown" },
    );
    const window = f.windows[0]!;
    window.navigate(href(window, "/enable-notifications"));
    await flush();
    NodeAssert.equal(count, 1);
    NodeAssert.match(markup(window), /Could not update setup. Try again/);
    NodeAssert.doesNotMatch(markup(window), /private OS detail/);
    const retry = href(window, "/enable-notifications");
    window.navigate(retry);
    window.navigate(retry);
    await flush();
    NodeAssert.equal(count, 2);
    NodeAssert.match(markup(window), /Checking access/);
    window.navigate(href(window, "/dismiss"));
    const shows = window.shown;
    release();
    await flush();
    NodeAssert.equal(window.shown, shows);
    f.auxiliary.dispose();
  },
);

NodeTest.test(
  "meeting settings show confirmed values, preserve failed edits and allow one retry",
  async () => {
    let calls = 0;
    const f = fixture({
      actions: {
        async updateMeetingPreferences(input) {
          calls++;
          if (calls === 1) throw new Error("private storage detail");
          return input;
        },
      },
    });
    await f.auxiliary.showSettings(defaultMeetingPreferences());
    const window = f.windows[0]!;
    const click = href(window, "/audio");
    window.navigate(click);
    window.navigate(click);
    await flush();
    NodeAssert.equal(calls, 1);
    NodeAssert.match(markup(window), /Could not save settings/);
    NodeAssert.match(markup(window), /Microphone \+ system/);
    NodeAssert.doesNotMatch(markup(window), /private storage detail/);
    window.navigate(href(window, "/audio"));
    await flush();
    NodeAssert.equal(calls, 2);
    NodeAssert.match(markup(window), /Microphone only/);
    f.auxiliary.dispose();
  },
);

NodeTest.test("changes the detected switch without changing scheduled notifications", async () => {
  let snapshot: NotificationPreferencesSnapshot = {
    version: 2,
    scheduledNotifications: true,
    detectedNotifications: true,
    autoStartDetectedMeetings: false,
    silencedAppIds: ["us.zoom.xos"],
    revision: "first",
  };
  const writes: NotificationPreferencesUpdate[] = [];
  const f = fixture({
    actions: {
      notificationSettings: {
        read: async () => ({ status: "ok", snapshot }),
        async update(input, current) {
          NodeAssert.equal(current(), true);
          writes.push(input);
          const { expectedRevision, ...patch } = input;
          if (expectedRevision !== snapshot.revision) return { status: "stale_revision" };
          snapshot = { ...snapshot, ...patch, revision: `write-${writes.length}` };
          return { status: "ok", snapshot };
        },
      },
    },
  });
  try {
    await f.auxiliary.showSettings(defaultMeetingPreferences(), snapshot);
    const window = f.windows[0]!;
    window.navigate(href(window, "/detected"));
    await flush();
    NodeAssert.deepEqual(writes, [{ expectedRevision: "first", detectedNotifications: false }]);
    NodeAssert.match(markup(window), /aria-label="Scheduled meetings" aria-checked="true"/);
    NodeAssert.match(markup(window), /aria-label="Auto-detected meetings" aria-checked="false"/);
    snapshot = { ...snapshot, revision: "external", scheduledNotifications: false };
    window.navigate(href(window, "/detected"));
    await flush();
    NodeAssert.match(markup(window), /aria-label="Scheduled meetings" aria-checked="false"/);
    window.navigate(href(window, "/detected"));
    await flush();
    const zoom = listNotificationApplications().findIndex(({ id }) => id === "us.zoom.xos");
    NodeAssert.match(markup(window), /aria-label="Remove Zoom"/);
    window.navigate(href(window, `/app/${zoom}`));
    await flush();
    NodeAssert.deepEqual(writes.slice(1), [
      { expectedRevision: "write-1", detectedNotifications: true },
      { expectedRevision: "external", detectedNotifications: true },
      { expectedRevision: "write-3", silencedAppIds: [] },
    ]);
    NodeAssert.doesNotMatch(markup(window), /aria-label="Remove Zoom"/);
    NodeAssert.match(
      markup(window),
      /aria-label="Auto-start detected meetings" aria-checked="false"/,
    );
    window.navigate(href(window, "/auto-start"));
    await flush();
    NodeAssert.deepEqual(writes.at(-1), {
      expectedRevision: "write-4",
      autoStartDetectedMeetings: true,
    });
    NodeAssert.match(
      markup(window),
      /aria-label="Auto-start detected meetings" aria-checked="true"/,
    );
  } finally {
    f.auxiliary.dispose();
  }
});

NodeTest.test("the scheduled switch describes the selected reminder timing", async () => {
  const f = fixture({
    actions: { updateMeetingPreferences: async (preferences) => preferences },
  });
  try {
    await f.auxiliary.showSettings(defaultMeetingPreferences(), {
      version: 2,
      scheduledNotifications: true,
      detectedNotifications: true,
      autoStartDetectedMeetings: false,
      silencedAppIds: [],
      revision: "current",
    });
    const window = f.windows[0]!;
    NodeAssert.match(
      markup(window),
      /Show notifications 1 minute before meetings start based on your Calendar/,
    );
    for (const [seconds, description] of [
      [300, "5 minutes before meetings start"],
      [600, "10 minutes before meetings start"],
      [0, "when meetings start"],
    ] as const) {
      window.navigate(href(window, `/timing/${seconds}`));
      await flush();
      NodeAssert.ok(
        markup(window).includes(`Show notifications ${description} based on your Calendar`),
      );
    }
  } finally {
    f.auxiliary.dispose();
  }
});
