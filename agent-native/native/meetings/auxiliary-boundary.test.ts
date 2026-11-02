import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { bootMeetingAuxiliary } from "./auxiliary.ts";
import type { AuxiliaryActions, AuxiliaryWindow } from "./auxiliary.ts";
const tick = async () => {
  for (let i = 0; i < 32; i++) await Promise.resolve();
};
function fixture(overrides: Partial<AuxiliaryActions> = {}) {
  let owner = true,
    visible = false,
    html = "";
  let destroyed = false;
  let loadGate: Promise<void> | undefined;
  let navigate!: (event: { preventDefault(): void }, url: string) => void;
  const calls: string[] = [];
  const window: AuxiliaryWindow = {
    webContents: {
      on(_event, listener) {
        navigate = listener;
      },
      setWindowOpenHandler() {},
    },
    setFocusable() {},
    setBounds() {},
    showInactive() {
      visible = true;
    },
    hide() {
      visible = false;
    },
    async loadURL(url) {
      html = decodeURIComponent(url.slice(url.indexOf(",") + 1));
      await loadGate;
    },
    isDestroyed: () => destroyed,
    destroy() {
      destroyed = true;
    },
  };
  const aux = bootMeetingAuxiliary({
    createWindow: () => window,
    workArea: { x: 0, y: 0, width: 1000, height: 800 },
    isOwnerCurrent: () => owner,
    actions: {
      openPermissionSettings: (p) => {
        calls.push(p);
      },
      requestNotes: async () => {
        calls.push("request");
        return { success: true };
      },
      ...overrides,
    },
  });
  return {
    aux,
    calls,
    setLoadGate: (gate: Promise<void>) => {
      loadGate = gate;
    },
    destroyed: () => destroyed,
    visible: () => visible,
    html: () => html,
    revokeOwner: () => {
      owner = false;
    },
    href: (action: string) => {
      const match = [...html.matchAll(/href="([^"]+)"/g)]
        .map((m) => m[1]!)
        .find((h) => h.includes(action));
      NodeAssert.ok(match);
      return match.replaceAll("&amp;", "&");
    },
    click: (href: string) => navigate({ preventDefault() {} }, href),
  };
}
NodeTest.test(
  "owner revocation between click and request microtask prevents the host write",
  async () => {
    const f = fixture();
    await f.aux.showPresence({ participants: [{ name: "QA test" }], allowRequestNotes: true });
    f.click(f.href("request-notes"));
    f.revokeOwner();
    await tick();
    NodeAssert.deepEqual(f.calls, []);
  },
);
NodeTest.test(
  "a rendered action from an older permission snapshot cannot dispatch after replacement",
  async () => {
    const f = fixture();
    const statuses = {
      microphone: "denied",
      "system-audio": "unknown",
      accessibility: "granted",
      calendar: "granted",
    } as const;
    await f.aux.showPermissions(statuses);
    const old = f.href("/microphone");
    await f.aux.showPermissions(statuses);
    f.click(old);
    await tick();
    NodeAssert.deepEqual(f.calls, []);
    f.click(f.href("/microphone"));
    await tick();
    NodeAssert.deepEqual(f.calls, ["microphone"]);
  },
);
NodeTest.test(
  "failed snooze keeps the presence card available for another explicit attempt",
  async () => {
    const f = fixture({
      snoozePresence: async () => {
        throw new Error("Fixture failure");
      },
    });
    await f.aux.showPresence({ participants: [{ name: "QA test" }], permissionNeeded: true });
    f.click(f.href("snooze/1"));
    await tick();
    NodeAssert.equal(f.visible(), true);
  },
);

NodeTest.test(
  "owner changes during successful or failed reload destroy the prior auxiliary window",
  async () => {
    for (const failed of [false, true]) {
      const f = fixture();
      await f.aux.showStatus({ title: "First", body: "QA test" });
      let resolve!: () => void, reject!: (error: Error) => void;
      f.setLoadGate(
        new Promise<void>((done, fail) => {
          resolve = done;
          reject = fail;
        }),
      );
      const reloading = f.aux.showStatus({ title: "Second", body: "QA test" });
      await tick();
      f.revokeOwner();
      if (failed) reject(new Error("Fixture load failure"));
      else resolve();
      await NodeAssert.doesNotReject(reloading);
      NodeAssert.equal(f.destroyed(), true);
      NodeAssert.equal(f.visible(), false);
    }
  },
);

NodeTest.test("closing a pending request cannot resurrect its presence card", async () => {
  let complete!: (result: { success: boolean }) => void;
  const f = fixture({
    requestNotes: () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  });
  await f.aux.showPresence({
    participants: [{ name: "QA test" }],
    allowRequestNotes: true,
    contextId: "qa-call",
  });
  f.click(f.href("request-notes"));
  await tick();
  f.click(f.href("dismiss"));
  complete({ success: true });
  await tick();
  NodeAssert.equal(f.visible(), false);
});
NodeTest.test(
  "collapse stays collapsed through pending and completed request feedback",
  async () => {
    let complete!: (result: { success: boolean }) => void;
    const f = fixture({
      requestNotes: () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    });
    await f.aux.showPresence({
      participants: [{ name: "QA test" }],
      allowRequestNotes: true,
      contextId: "qa-call",
    });
    f.click(f.href("request-notes"));
    await tick();
    f.click(f.href("collapse"));
    await tick();
    NodeAssert.match(f.html(), /class="rail"/);
    complete({ success: true });
    await tick();
    NodeAssert.match(f.html(), /class="rail"/);
  },
);
NodeTest.test(
  "same-call presence refresh preserves the pending request and blocks a second write",
  async () => {
    let complete!: (result: { success: boolean }) => void;
    let requests = 0;
    const f = fixture({
      requestNotes: () => {
        requests++;
        return new Promise((resolve) => {
          complete = resolve;
        });
      },
    });
    const state = {
      participants: [{ name: "QA test" }],
      allowRequestNotes: true,
      contextId: "qa-call",
    };
    await f.aux.showPresence(state);
    f.click(f.href("request-notes"));
    await tick();
    await f.aux.showPresence({
      ...state,
      participants: [{ name: "QA test" }, { name: "QA test other" }],
    });
    NodeAssert.match(f.html(), /Requesting notes/);
    NodeAssert.doesNotMatch(f.html(), /href="[^"]*request-notes/);
    NodeAssert.equal(requests, 1);
    complete({ success: true });
    await tick();
  },
);
NodeTest.test(
  "eligibility revoked in the request microtask gap cannot invoke the host write",
  async () => {
    const f = fixture();
    const state = {
      participants: [{ name: "QA test" }],
      allowRequestNotes: true,
      contextId: "qa-call",
    };
    await f.aux.showPresence(state);
    f.click(f.href("request-notes"));
    await f.aux.showPresence({ ...state, allowRequestNotes: false });
    await tick();
    NodeAssert.deepEqual(f.calls, []);
    NodeAssert.doesNotMatch(f.html(), /Requesting notes/);
  },
);
