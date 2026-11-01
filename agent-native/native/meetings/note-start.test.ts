import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { CaptureHelperHost } from "./host.ts";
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
