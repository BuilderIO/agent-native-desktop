import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { CaptureHelperHost } from "./host.ts";
import { MeetingChunkRecording, meetingRecordingUrl } from "./meeting-chunk-recording.ts";
import { MeetingIdentityRevokedError } from "./identity.ts";
import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import { createMeetingFlow } from "./flow.ts";

const origin = "http://fixture.invalid";
const identity = () => Response.json({ email: "a@example.invalid", userId: "a", orgId: "org" });

NodeTest.test(
  "new note uses the bound session and does not consult the selected note",
  async () => {
    let creates = 0;
    let created = "";
    const session = {
      async fetch(url: string, init?: RequestInit) {
        if (new URL(url).pathname === "/_agent-native/auth/session") return identity();
        creates++;
        NodeAssert.equal(new URL(url).pathname, "/_agent-native/actions/create-meeting-note");
        NodeAssert.equal(init?.method, "POST");
        NodeAssert.equal(init?.credentials, "include");
        NodeAssert.equal(init?.redirect, "error");
        NodeAssert.equal(new Headers(init?.headers).get("X-Agent-Native-CSRF"), "1");
        NodeAssert.deepEqual(JSON.parse(init!.body as string), { title: "Test" });
        return Response.json({ note: { id: "new-note" } });
      },
    };
    const flow = createMeetingFlow({
      executable: "",
      stateDir: "",
      origin,
      session: () => session,
      selectedNoteId: () => {
        throw new Error("no selected note");
      },
      onState: () => {},
      onNoteCreated: (id) => {
        created = id;
      },
      createHost: () => {
        throw new Error("host reached");
      },
    });
    await NodeAssert.rejects(flow.startNew("Test"), /host reached/);
    NodeAssert.equal(created, "new-note");
    NodeAssert.equal(creates, 1);
  },
);

NodeTest.test(
  "revocation during note creation prevents helper start and never retries",
  async () => {
    let release!: () => void;
    let entered!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let creates = 0,
      hosts = 0;
    const session = {
      async fetch(url: string) {
        if (new URL(url).pathname === "/_agent-native/auth/session") return identity();
        creates++;
        entered();
        await pending;
        return Response.json({ note: { id: "new-note" } });
      },
    };
    const flow = createMeetingFlow({
      executable: "",
      stateDir: "",
      origin,
      session: () => session,
      selectedNoteId: () => null,
      onState: () => {},
      createHost: () => {
        hosts++;
        throw new Error("unexpected host");
      },
    });
    const attempt = flow.startNew();
    await started;
    await flow.cancel();
    release();
    await NodeAssert.rejects(attempt, /session changed/);
    NodeAssert.equal(creates, 1);
    NodeAssert.equal(hosts, 0);
  },
);

NodeTest.test("failed note creation does not start a helper or retry", async () => {
  let creates = 0,
    hosts = 0;
  const session = {
    async fetch(url: string) {
      if (new URL(url).pathname === "/_agent-native/auth/session") return identity();
      creates++;
      return new Response("failed", { status: 500 });
    },
  };
  const flow = createMeetingFlow({
    executable: "",
    stateDir: "",
    origin,
    session: () => session,
    selectedNoteId: () => null,
    onState: () => {},
    createHost: () => {
      hosts++;
      throw new Error("unexpected host");
    },
  });
  await NodeAssert.rejects(flow.startNew(), /Could not create/);
  NodeAssert.equal(creates, 1);
  NodeAssert.equal(hosts, 0);
});

NodeTest.test(
  "account switch during creation rejects and concurrent start cannot duplicate",
  async () => {
    let release!: () => void, entered!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let account = "a",
      creates = 0,
      hosts = 0;
    const session = {
      async fetch(url: string) {
        if (new URL(url).pathname === "/_agent-native/auth/session")
          return Response.json({ email: "a@example.invalid", userId: account, orgId: "org" });
        creates++;
        entered();
        await pending;
        return Response.json({ note: { id: "new-note" } });
      },
    };
    const flow = createMeetingFlow({
      executable: "",
      stateDir: "",
      origin,
      session: () => session,
      selectedNoteId: () => null,
      onState: () => {},
      createHost: () => {
        hosts++;
        throw new Error("unexpected host");
      },
    });
    const attempt = flow.startNew();
    await started;
    await NodeAssert.rejects(flow.startNew(), /busy/);
    account = "b";
    release();
    await NodeAssert.rejects(attempt, /session changed/);
    NodeAssert.equal(creates, 1);
    NodeAssert.equal(hosts, 0);
  },
);

NodeTest.test(
  "new note records and finishes with the synthetic helper",
  { skip: !process.env.MEETING_FAKE_HELPER },
  async () => {
    const executable = process.env.MEETING_FAKE_HELPER!;
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-new-note-"));
    const tracks = new Set<string>();
    let finished = false;
    const session = {
      async fetch(url: string, init?: RequestInit) {
        const route = new URL(url).pathname;
        if (route === "/_agent-native/auth/session") return identity();
        if (route === "/_agent-native/actions/create-meeting-note")
          return Response.json({ note: { id: "new-note" } });
        if (route === "/api/meeting-recording") {
          const form = init!.body as FormData;
          NodeAssert.equal(form.get("documentId"), "new-note");
          tracks.add(String(form.get("track")));
          return Response.json({ ok: true });
        }
        NodeAssert.equal(route, "/_agent-native/actions/finish-meeting-recording");
        NodeAssert.equal(JSON.parse(init!.body as string).documentId, "new-note");
        finished = true;
        return Response.json({ status: "completed" });
      },
    };
    const flow = createMeetingFlow({
      executable,
      stateDir: directory,
      origin,
      session: () => session,
      selectedNoteId: () => null,
      onState: () => {},
      createHost: (exe, stateDir) =>
        new CaptureHelperHost(exe, stateDir, {
          spawn: (socket, token) =>
            NodeChildProcess.spawn(exe, ["--socket", socket, "--fake-capture"], {
              env: { ...process.env, CAPTURE_HELPER_TOKEN: token },
              stdio: "ignore",
            }),
        }),
    });
    try {
      await flow.startNew();
      await flow.stop();
      NodeAssert.deepEqual(tracks, new Set(["microphone", "system"]));
      NodeAssert.equal(finished, true);
    } finally {
      await flow.dispose();
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "failed finish retries the same finalized recording without duplicate chunks",
  { skip: !process.env.MEETING_FAKE_HELPER },
  async () => {
    const executable = process.env.MEETING_FAKE_HELPER!;
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-retry-"));
    const chunks = new Set<string>();
    const recordingIds = new Set<string>();
    let finishes = 0;
    const session = {
      async fetch(url: string, init?: RequestInit) {
        const route = new URL(url).pathname;
        if (route === "/_agent-native/auth/session") return identity();
        if (route === "/_agent-native/actions/create-meeting-note")
          return Response.json({ note: { id: "note" } });
        if (route === "/api/meeting-recording") {
          const form = init!.body as FormData;
          NodeAssert.equal(form.get("documentId"), "note");
          const key = `${form.get("track")}:${form.get("seq")}`;
          NodeAssert.equal(chunks.has(key), false);
          chunks.add(key);
          recordingIds.add(String(form.get("clientRecordingId")));
          return Response.json({ ok: true });
        }
        NodeAssert.equal(route, "/_agent-native/actions/finish-meeting-recording");
        const body = JSON.parse(init!.body as string);
        NodeAssert.equal(body.documentId, "note");
        recordingIds.add(body.clientRecordingId);
        finishes++;
        return finishes === 1
          ? new Response("failure", { status: 500 })
          : Response.json({ status: "completed" });
      },
    };
    const flow = createMeetingFlow({
      executable,
      stateDir: directory,
      origin,
      session: () => session,
      selectedNoteId: () => null,
      onState: () => {},
      createHost: (exe, stateDir) =>
        new CaptureHelperHost(exe, stateDir, {
          spawn: (socket, token) =>
            NodeChildProcess.spawn(exe, ["--socket", socket, "--fake-capture"], {
              env: { ...process.env, CAPTURE_HELPER_TOKEN: token },
              stdio: "ignore",
            }),
        }),
    });
    try {
      await flow.startNew();
      await NodeAssert.rejects(flow.stop());
      await flow.stop();
      NodeAssert.equal(finishes, 2);
      NodeAssert.equal(chunks.size, 6);
      NodeAssert.equal(recordingIds.size, 1);
      NodeAssert.equal(
        (await NodeFSP.readdir(directory, { recursive: true })).some((name) =>
          /\.(wav|part)$/.test(name),
        ),
        false,
      );
    } finally {
      await flow.dispose();
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "disposing an authorized active recording finishes it",
  { skip: !process.env.MEETING_FAKE_HELPER },
  async () => {
    const executable = process.env.MEETING_FAKE_HELPER!;
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-dispose-"));
    let finishes = 0;
    const session = {
      async fetch(url: string) {
        const route = new URL(url).pathname;
        if (route === "/_agent-native/auth/session") return identity();
        if (route === "/_agent-native/actions/create-meeting-note")
          return Response.json({ note: { id: "note" } });
        if (route === "/_agent-native/actions/finish-meeting-recording") finishes++;
        return Response.json({ status: "completed" });
      },
    };
    const flow = createMeetingFlow({
      executable,
      stateDir: directory,
      origin,
      session: () => session,
      selectedNoteId: () => null,
      onState: () => {},
      createHost: (exe, stateDir) =>
        new CaptureHelperHost(exe, stateDir, {
          spawn: (socket, token) =>
            NodeChildProcess.spawn(exe, ["--socket", socket, "--fake-capture"], {
              env: { ...process.env, CAPTURE_HELPER_TOKEN: token },
              stdio: "ignore",
            }),
        }),
    });
    try {
      await flow.startNew();
      await flow.dispose();
      NodeAssert.equal(finishes, 1);
    } finally {
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "failed disposal preserves journal for same account recovery",
  { skip: !process.env.MEETING_FAKE_HELPER },
  async () => {
    const executable = process.env.MEETING_FAKE_HELPER!;
    const directory = await NodeFSP.mkdtemp(
      NodePath.join(NodeOS.tmpdir(), "meeting-dispose-retry-"),
    );
    let finishes = 0,
      fail = true;
    const session = {
      async fetch(url: string) {
        const route = new URL(url).pathname;
        if (route === "/_agent-native/auth/session") return identity();
        if (route === "/_agent-native/actions/create-meeting-note")
          return Response.json({ note: { id: "note" } });
        if (route === "/_agent-native/actions/finish-meeting-recording") {
          finishes++;
          if (fail) return new Response("failure", { status: 500 });
        }
        return Response.json({ status: "completed" });
      },
    };
    const options = {
      executable,
      stateDir: directory,
      origin,
      session: () => session,
      selectedNoteId: () => null,
      onState: () => {},
      createHost: (exe: string, stateDir: string) =>
        new CaptureHelperHost(exe, stateDir, {
          spawn: (socket, token) =>
            NodeChildProcess.spawn(exe, ["--socket", socket, "--fake-capture"], {
              env: { ...process.env, CAPTURE_HELPER_TOKEN: token },
              stdio: "ignore",
            }),
        }),
    };
    const first = createMeetingFlow(options);
    try {
      await first.startNew();
      await first.dispose();
      NodeAssert.ok(
        (await NodeFSP.readdir(directory, { recursive: true })).some((name) =>
          name.endsWith(".json"),
        ),
      );
      fail = false;
      const second = createMeetingFlow(options);
      try {
        await second.startNew();
        NodeAssert.ok(finishes >= 2);
        await second.stop();
      } finally {
        await second.dispose();
      }
    } finally {
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "account change before disposal discards audio without finishing",
  { skip: !process.env.MEETING_FAKE_HELPER },
  async () => {
    const executable = process.env.MEETING_FAKE_HELPER!;
    const directory = await NodeFSP.mkdtemp(
      NodePath.join(NodeOS.tmpdir(), "meeting-dispose-switch-"),
    );
    let account = "a",
      finishes = 0;
    const session = {
      async fetch(url: string) {
        const route = new URL(url).pathname;
        if (route === "/_agent-native/auth/session")
          return Response.json({ email: "a@example.invalid", userId: account, orgId: "org" });
        if (route === "/_agent-native/actions/create-meeting-note")
          return Response.json({ note: { id: "note" } });
        if (route === "/_agent-native/actions/finish-meeting-recording") finishes++;
        return Response.json({ status: "completed" });
      },
    };
    const flow = createMeetingFlow({
      executable,
      stateDir: directory,
      origin,
      session: () => session,
      selectedNoteId: () => null,
      onState: () => {},
      createHost: (exe, stateDir) =>
        new CaptureHelperHost(exe, stateDir, {
          spawn: (socket, token) =>
            NodeChildProcess.spawn(exe, ["--socket", socket, "--fake-capture"], {
              env: { ...process.env, CAPTURE_HELPER_TOKEN: token },
              stdio: "ignore",
            }),
        }),
    });
    try {
      await flow.startNew();
      account = "b";
      await flow.dispose();
      NodeAssert.equal(finishes, 0);
      NodeAssert.equal(
        (await NodeFSP.readdir(directory, { recursive: true })).some((name) =>
          /\.(wav|part|json)$/.test(name),
        ),
        false,
      );
    } finally {
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "suspension aborts an in-flight recovery and leaves no retry",
  { skip: !process.env.MEETING_FAKE_HELPER },
  async () => {
    const executable = process.env.MEETING_FAKE_HELPER!;
    const directory = await NodeFSP.mkdtemp(
      NodePath.join(NodeOS.tmpdir(), "meeting-recovery-abort-"),
    );
    const session = {
      async fetch(url: string) {
        const route = new URL(url).pathname;
        if (route === "/_agent-native/auth/session") return identity();
        if (route === "/_agent-native/actions/create-meeting-note")
          return Response.json({ note: { id: "note" } });
        if (route === "/_agent-native/actions/finish-meeting-recording")
          return new Response("failed", { status: 500 });
        return Response.json({ status: "completed" });
      },
    };
    const flow = createMeetingFlow({
      executable,
      stateDir: directory,
      origin,
      session: () => session,
      selectedNoteId: () => null,
      onState: () => {},
      createHost: (exe, stateDir) =>
        new CaptureHelperHost(exe, stateDir, {
          spawn: (socket, token) =>
            NodeChildProcess.spawn(exe, ["--socket", socket, "--fake-capture"], {
              env: { ...process.env, CAPTURE_HELPER_TOKEN: token },
              stdio: "ignore",
            }),
        }),
    });
    try {
      await flow.startNew();
      await flow.dispose();
      const parent = new AbortController();
      let entered!: () => void;
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      let calls = 0,
        reports = 0;
      const bound = {
        get valid() {
          return !parent.signal.aborted;
        },
        assertValid() {
          parent.signal.throwIfAborted();
        },
        fetch: async (_url: string, init: RequestInit) => {
          calls++;
          entered();
          return new Promise<Response>((_resolve, reject) => {
            init.signal!.addEventListener("abort", () => reject(new Error("aborted")), {
              once: true,
            });
          });
        },
      };
      const context = {
        app: { id: "meeting-notes-2" },
        scope: JSON.stringify(["a", "org"]),
        baseUrl: origin,
      };
      const recording = new MeetingChunkRecording(
        { call: async () => ({ status: "ok" }) },
        () => context,
        bound.fetch,
        directory,
        () => {
          reports++;
        },
        async () => {},
        async () => bound,
      );
      const recovery = recording.recover();
      const rejected = NodeAssert.rejects(recovery);
      await started;
      parent.abort();
      await recording.suspend();
      await rejected;
      NodeAssert.equal(calls, 1);
      NodeAssert.equal(reports, 0);
    } finally {
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "post-start account change stops the helper without retrying uploads",
  { skip: !process.env.MEETING_FAKE_HELPER },
  async () => {
    const executable = process.env.MEETING_FAKE_HELPER!;
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-post-start-"));
    let account = "a",
      uploads = 0,
      errors = 0;
    let child: NodeChildProcess.ChildProcess | undefined;
    const session = {
      async fetch(url: string) {
        const route = new URL(url).pathname;
        if (route === "/_agent-native/auth/session")
          return Response.json({ email: "a@example.invalid", userId: account, orgId: "org" });
        if (route === "/_agent-native/actions/create-meeting-note")
          return Response.json({ note: { id: "note" } });
        uploads++;
        return Response.json({ status: "completed" });
      },
    };
    const flow = createMeetingFlow({
      executable,
      stateDir: directory,
      origin,
      session: () => session,
      selectedNoteId: () => null,
      onState: (state) => {
        if (state === "error") errors++;
      },
      createHost: (exe, stateDir) => {
        const host = new CaptureHelperHost(exe, stateDir, {
          spawn: (socket, token) => {
            child = NodeChildProcess.spawn(exe, ["--socket", socket, "--fake-capture"], {
              env: { ...process.env, CAPTURE_HELPER_TOKEN: token },
              stdio: "ignore",
            });
            return child;
          },
        });
        const request = host.request.bind(host);
        host.request = async (method, params, revalidate) => {
          const result = await request(method, params, revalidate);
          if (method === "capture.audio.start") account = "b";
          return result;
        };
        return host;
      },
    });
    try {
      await NodeAssert.rejects(flow.startNew(), MeetingIdentityRevokedError);
      NodeAssert.ok(child && (child.exitCode !== null || child.signalCode !== null));
      NodeAssert.equal(uploads, 0);
      NodeAssert.equal(errors, 1);
      await flow.dispose();
      NodeAssert.equal(uploads, 0);
    } finally {
      await flow.dispose();
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "offline disposal preserves audio for same-account recovery",
  { skip: !process.env.MEETING_FAKE_HELPER },
  async () => {
    const executable = process.env.MEETING_FAKE_HELPER!;
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-offline-"));
    let offline = false,
      finishes = 0;
    let child: NodeChildProcess.ChildProcess | undefined;
    const session = {
      async fetch(url: string) {
        const route = new URL(url).pathname;
        if (route === "/_agent-native/auth/session") {
          if (offline) throw new TypeError("offline");
          return identity();
        }
        if (route === "/_agent-native/actions/create-meeting-note")
          return Response.json({ note: { id: "note" } });
        if (route === "/_agent-native/actions/finish-meeting-recording") finishes++;
        return Response.json({ status: "completed" });
      },
    };
    const options = {
      executable,
      stateDir: directory,
      origin,
      session: () => session,
      selectedNoteId: () => null,
      onState: () => {},
      createHost: (exe: string, stateDir: string) =>
        new CaptureHelperHost(exe, stateDir, {
          spawn: (socket, token) => {
            child = NodeChildProcess.spawn(exe, ["--socket", socket, "--fake-capture"], {
              env: { ...process.env, CAPTURE_HELPER_TOKEN: token },
              stdio: "ignore",
            });
            return child;
          },
        }),
    };
    const first = createMeetingFlow(options);
    try {
      await first.startNew();
      offline = true;
      await first.dispose();
      NodeAssert.ok(child && (child.exitCode !== null || child.signalCode !== null));
      const files = await NodeFSP.readdir(directory, { recursive: true });
      NodeAssert.ok(files.some((name) => name.endsWith(".wav")));
      NodeAssert.ok(files.some((name) => name.endsWith(".json")));
      NodeAssert.equal(finishes, 0);
      offline = false;
      const second = createMeetingFlow(options);
      try {
        await second.startNew();
        NodeAssert.equal(finishes, 1);
        await second.stop();
      } finally {
        await second.dispose();
      }
    } finally {
      await first.dispose();
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "temporary auth failure pauses capture and explicit stop retries",
  { skip: !process.env.MEETING_FAKE_HELPER },
  async () => {
    const executable = process.env.MEETING_FAKE_HELPER!;
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-auth-pause-"));
    let unavailable = false,
      finishes = 0,
      recoveryNeeded = 0;
    const stopSequence: string[] = [];
    const session = {
      async fetch(url: string) {
        const route = new URL(url).pathname;
        if (route === "/_agent-native/auth/session") {
          if (unavailable) stopSequence.push("identity");
          return unavailable ? new Response("offline", { status: 503 }) : identity();
        }
        if (route === "/_agent-native/actions/create-meeting-note")
          return Response.json({ note: { id: "note" } });
        if (route === "/_agent-native/actions/finish-meeting-recording") finishes++;
        return Response.json({ status: "completed" });
      },
    };
    const flow = createMeetingFlow({
      executable,
      stateDir: directory,
      origin,
      session: () => session,
      selectedNoteId: () => null,
      onState: () => {},
      onRecoveryNeeded: () => {
        recoveryNeeded++;
      },
      createHost: (exe, stateDir) => {
        const host = new CaptureHelperHost(exe, stateDir, {
          spawn: (socket, token) =>
            NodeChildProcess.spawn(exe, ["--socket", socket, "--fake-capture"], {
              env: { ...process.env, CAPTURE_HELPER_TOKEN: token },
              stdio: "ignore",
            }),
        });
        const request = host.request.bind(host);
        host.request = (method, ...rest) => {
          if (method === "capture.audio.stop") stopSequence.push("native-stop");
          return request(method, ...rest);
        };
        return host;
      },
    });
    try {
      await flow.startNew();
      unavailable = true;
      await NodeAssert.rejects(flow.stop());
      NodeAssert.equal(stopSequence[0], "native-stop");
      NodeAssert.equal(recoveryNeeded, 1);
      NodeAssert.equal(finishes, 0);
      NodeAssert.ok(
        (await NodeFSP.readdir(directory, { recursive: true })).some((name) =>
          name.endsWith(".wav"),
        ),
      );
      unavailable = false;
      await flow.stop();
      NodeAssert.equal(finishes, 1);
    } finally {
      await flow.dispose();
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  },
);

NodeTest.test("calendar note capture verifies access without consulting an open pane", async () => {
  for (const allowed of [true, false]) {
    let hosts = 0,
      reads = 0;
    const session = {
      fetch: async (url: string, init?: RequestInit) => {
        if (new URL(url).pathname === "/_agent-native/auth/session") return identity();
        reads++;
        NodeAssert.equal(new URL(url).pathname, "/_agent-native/actions/get-meeting-note");
        NodeAssert.equal(new URL(url).searchParams.get("id"), "qa-note");
        NodeAssert.equal(init?.credentials, "include");
        return allowed
          ? Response.json({ note: { id: "qa-note" } })
          : new Response("", { status: 403 });
      },
    };
    const flow = createMeetingFlow({
      executable: "",
      stateDir: "",
      origin,
      session: () => session,
      selectedNoteId() {
        throw new Error("pane must not be read");
      },
      onState() {},
      createHost() {
        hosts++;
        throw new Error("verified host reached");
      },
    });
    await NodeAssert.rejects(
      flow.startForNote("qa-note"),
      allowed ? /verified host reached/ : /note unavailable/,
    );
    NodeAssert.equal(reads, 1);
    NodeAssert.equal(hosts, allowed ? 1 : 0);
  }
});

NodeTest.test("checks page ownership after note headers before reading the body", async () => {
  let current = true;
  let reads = 0;
  const response = new Response();
  response.json = async () => {
    reads++;
    return { note: { id: "qa-note" } };
  };
  const flow = createMeetingFlow({
    executable: "",
    stateDir: "",
    origin,
    session: () => session,
    selectedNoteId: () => null,
    onState() {},
  });
  const session = {
    fetch: async (url: string) => {
      if (new URL(url).pathname === "/_agent-native/auth/session") return identity();
      current = false;
      return response;
    },
  };
  await NodeAssert.rejects(
    flow.startForNote("qa-note", undefined, () => current),
    /session changed/,
  );
  NodeAssert.equal(reads, 0);
  await flow.dispose();
});

NodeTest.test("aborts a stalled note body when startup loses its page", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let current = true;
  let signal: AbortSignal | null | undefined;
  const reading = Promise.withResolvers<void>();
  const body = Promise.withResolvers<{ note: { id: string } }>();
  const response = new Response();
  response.json = () => {
    reading.resolve();
    return body.promise;
  };
  const session = {
    fetch: async (url: string, init?: RequestInit) => {
      if (new URL(url).pathname === "/_agent-native/auth/session") return identity();
      signal = init?.signal;
      signal?.addEventListener("abort", () => body.reject(signal?.reason), { once: true });
      return response;
    },
  };
  const flow = createMeetingFlow({
    executable: "",
    stateDir: "",
    origin,
    session: () => session,
    selectedNoteId: () => null,
    onState() {},
  });
  const start = flow.startForNote("qa-note", undefined, () => current);
  const rejected = NodeAssert.rejects(start, /session changed/);
  try {
    await reading.promise;
    current = false;
    t.mock.timers.tick(1000);
    NodeAssert.equal(signal?.aborted, true);
  } finally {
    body.resolve({ note: { id: "qa-note" } });
    await rejected;
    await flow.dispose();
  }
});

NodeTest.test(
  "controller identity is pinned across the flow handoff before a note read or write",
  async () => {
    for (const kind of ["new", "existing"]) {
      let requests = 0,
        hosts = 0;
      const session = {
        fetch: async (url: string) => {
          if (new URL(url).pathname === "/_agent-native/auth/session") return identity();
          requests++;
          return Response.json({ note: { id: "qa-note" } });
        },
      };
      const flow = createMeetingFlow({
        executable: "",
        stateDir: "",
        origin,
        session: () => session,
        selectedNoteId: () => null,
        onState() {},
        createHost() {
          hosts++;
          throw new Error("Unexpected host");
        },
      });
      const expected = JSON.stringify(["prior-account", "org"]);
      await NodeAssert.rejects(
        kind === "new"
          ? flow.startNew("QA test", expected)
          : flow.startForNote("qa-note", expected),
        MeetingIdentityRevokedError,
      );
      NodeAssert.equal(requests, 0);
      NodeAssert.equal(hosts, 0);
    }
  },
);

NodeTest.test(
  "recording publishes its exact note before the recording state without opening an existing note",
  async (t) => {
    const events: string[] = [];
    t.mock.method(MeetingChunkRecording.prototype, "recover", async () => {});
    t.mock.method(MeetingChunkRecording.prototype, "start", async () => {});
    t.mock.method(MeetingChunkRecording.prototype, "suspend", async () => {});
    const session = {
      async fetch(url: string) {
        if (url.includes("get-meeting-note"))
          return Response.json({ note: { id: "bound-note" }, role: "owner" });
        return identity();
      },
    };
    const flow = createMeetingFlow({
      executable: "unused",
      stateDir: "unused",
      origin,
      session: () => session,
      selectedNoteId: () => null,
      createHost: () => ({ stop: async () => {} }) as CaptureHelperHost,
      onNoteCreated: () => events.push("opened"),
      onRecordingNote: (id) => events.push("note:" + id),
      onState: (state) => events.push(state),
    });
    await flow.startForNote("bound-note");
    NodeAssert.deepEqual(events, ["starting", "note:bound-note", "recording"]);
    await flow.dispose();
  },
);

NodeTest.test(
  "recording session metadata callback is optional when the capture exposes no active session",
  async (t) => {
    t.mock.method(MeetingChunkRecording.prototype, "recover", async () => {});
    t.mock.method(MeetingChunkRecording.prototype, "start", async () => {});
    t.mock.method(MeetingChunkRecording.prototype, "suspend", async () => {});
    const events: string[] = [];
    const session = {
      async fetch(url: string) {
        if (url.includes("get-meeting-note"))
          return Response.json({ note: { id: "bound-note", title: "QA test" } });
        return identity();
      },
    };
    const flow = createMeetingFlow({
      executable: "unused",
      stateDir: "unused",
      origin,
      session: () => session,
      selectedNoteId: () => null,
      createHost: () => ({ stop: async () => {} }) as CaptureHelperHost,
      onRecordingNote: (id) => events.push(`note:${id}`),
      onRecordingSession: () => events.push("session"),
      onState: (state) => events.push(state),
    });
    await flow.startForNote("bound-note");
    NodeAssert.deepEqual(events, ["starting", "note:bound-note", "recording"]);
    await flow.dispose();
  },
);

NodeTest.test("recording upload keeps the app base path instead of the server root", () => {
  // The app's own route is mounted under its base path; a leading-slash request
  // resolves to the server root and 404s (native-qa 11/4 05:15).
  NodeAssert.equal(
    meetingRecordingUrl("https://labs.example.invalid/meeting-notes-2/"),
    "https://labs.example.invalid/meeting-notes-2/api/meeting-recording",
  );
  NodeAssert.equal(
    meetingRecordingUrl("https://labs.example.invalid/"),
    "https://labs.example.invalid/api/meeting-recording",
  );
});
