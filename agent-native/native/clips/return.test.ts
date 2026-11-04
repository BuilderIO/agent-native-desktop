import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import { createCompanionReturn, type ReturnedClip } from "./return.ts";
import type { CallerContext } from "../../runtime/core.ts";

const context: CallerContext = {
  connection: {
    authority: "https://beta.clips.agent-native.com",
    workspaceId: "workspace",
    kind: "hosted",
  },
  identity: {
    authority: "https://beta.clips.agent-native.com",
    workspaceId: "workspace",
    principalId: "person",
    epoch: "1",
    revocation: "1",
  },
  environmentId: "env",
  sessionId: "session",
  threadId: "thread",
  runId: "run",
  target: "desktop",
  generation: "1",
};
NodeTest.test(
  "private child returns one validated item and rejects forged or stale returns",
  async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "clips-return-"));
    const file = NodePath.join(dir, "child.cjs");
    await NodeFSP.writeFile(
      file,
      `const net=require('net'), readline=require('readline'); const s=new net.Socket({fd:3,readable:true,writable:true}); readline.createInterface({input:s}).on('line',line=>{const m=JSON.parse(line); if(m.kind!=='request')return; process.stdout.write('ready'); if(process.argv[2]==='wait')return; const v=m.args; if(process.argv[2]==='nonce')v.nonce='wrong'; if(process.argv[2]==='workspace')v.context.identity.workspaceId='other'; if(process.argv[2]==='origin')v.clipOrigin='https://other.test'; const clip={id:'abc',url:(v.clipOrigin||'https://beta.clips.agent-native.com')+'/r/abc',title:'Clip'}; const out=JSON.stringify({kind:'result',id:m.id,value:{nonce:v.nonce,context:v.context,clip}})+'\\n'; s.write(out+out);});`,
    );
    try {
      for (const mode of [
        "ok",
        "nonce",
        "workspace",
        "origin",
        "expiry",
        "epoch",
        "cancel",
      ] as const) {
        const inserted: ReturnedClip[] = [];
        const order: string[] = [];
        let clock = 100;
        let checks = 0;
        let ready!: () => void;
        const started = new Promise<void>((r) => {
          ready = r;
        });
        let exited!: Promise<void>;
        const action = createCompanionReturn({
          executable: process.execPath,
          ttlMs: 1000,
          now: () => clock,
          verifyExecutable: async () => {
            order.push("verify");
            return true;
          },
          start: async (executable) => {
            order.push("start");
            const child = NodeChildProcess.spawn(
              executable,
              [file, mode === "cancel" ? "wait" : mode],
              { stdio: ["ignore", "pipe", "ignore", "pipe"] },
            );
            exited = new Promise<void>((r) => child.once("exit", () => r()));
            child.stdout.once("data", ready);
            const channel = child.stdio[3];
            if (!(channel instanceof NodeStream.Duplex)) throw new Error("No private fd");
            return {
              channel,
              stop: () => {
                if (child.exitCode === null && child.signalCode === null) child.kill();
              },
            };
          },
          isCurrent: async () => {
            checks++;
            if (checks >= 4 && mode === "expiry") clock = 1100;
            return !(checks >= 4 && mode === "epoch");
          },
          insert: async (_context, clip) => {
            inserted.push(clip);
          },
        });
        const abort = new AbortController();
        const result = action(context, abort.signal);
        if (mode === "cancel") {
          await started;
          abort.abort();
        }
        if (mode === "ok")
          NodeAssert.deepEqual(await result, {
            id: "abc",
            url: "https://beta.clips.agent-native.com/r/abc",
            title: "Clip",
          });
        else await NodeAssert.rejects(result);
        await exited;
        NodeAssert.deepEqual(order, ["verify", "start"]);
        NodeAssert.equal(inserted.length, mode === "ok" ? 1 : 0);
      }
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  },
);
NodeTest.test("verification precedes and can prevent spawn", async () => {
  let spawned = false;
  const action = createCompanionReturn({
    executable: process.execPath,
    verifyExecutable: async () => false,
    start: async () => {
      spawned = true;
      throw new Error();
    },
    isCurrent: async () => true,
    insert: async () => {},
  });
  await NodeAssert.rejects(action(context, new AbortController().signal));
  NodeAssert.equal(spawned, false);
});
NodeTest.test("production authority is rejected before verification or spawn", async () => {
  let accessed = false;
  const action = createCompanionReturn({
    executable: process.execPath,
    verifyExecutable: async () => {
      accessed = true;
      return true;
    },
    start: async () => {
      throw new Error();
    },
    isCurrent: async () => true,
    insert: async () => {},
  });
  const production: CallerContext = {
    ...context,
    connection: { ...context.connection, authority: "https://clips.agent-native.com" },
    identity: { ...context.identity, authority: "https://clips.agent-native.com" },
  };
  await NodeAssert.rejects(action(production, new AbortController().signal));
  NodeAssert.equal(accessed, false);
});

NodeTest.test(
  "accepts the shared Labs authority and requires the app-prefixed clip URL",
  async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "clips-return-labs-"));
    const file = NodePath.join(dir, "child.cjs");
    const urls: Record<string, string> = {
      ok: "https://labs.agent-native.com/clips/r/abc",
      wrongPath: "https://labs.agent-native.com/r/abc",
      otherOrigin: "https://other.test/clips/r/abc",
    };
    await NodeFSP.writeFile(
      file,
      `const net=require('net'), readline=require('readline'); const s=new net.Socket({fd:3,readable:true,writable:true}); readline.createInterface({input:s}).on('line',line=>{const m=JSON.parse(line); if(m.kind!=='request')return; process.stdout.write('ready'); const v=m.args; const clip={id:'abc',url:process.argv[2],title:'Clip'}; const out=JSON.stringify({kind:'result',id:m.id,value:{nonce:v.nonce,context:v.context,clip}})+'\\n'; s.write(out+out);});`,
    );
    const labs: CallerContext = {
      ...context,
      connection: { ...context.connection, authority: "https://labs.agent-native.com" },
      identity: { ...context.identity, authority: "https://labs.agent-native.com" },
    };
    try {
      for (const [name, url] of Object.entries(urls)) {
        const inserted: ReturnedClip[] = [];
        let exited!: Promise<void>;
        const action = createCompanionReturn({
          executable: process.execPath,
          verifyExecutable: async () => true,
          start: async (executable) => {
            const child = NodeChildProcess.spawn(executable, [file, url], {
              stdio: ["ignore", "pipe", "ignore", "pipe"],
            });
            exited = new Promise<void>((r) => child.once("exit", () => r()));
            const channel = child.stdio[3];
            if (!(channel instanceof NodeStream.Duplex)) throw new Error("No private fd");
            return {
              channel,
              stop: () => {
                if (child.exitCode === null && child.signalCode === null) child.kill();
              },
            };
          },
          isCurrent: async () => true,
          insert: async (_context, clip) => {
            inserted.push(clip);
          },
        });
        const result = action(labs, new AbortController().signal);
        if (name === "ok") {
          NodeAssert.deepEqual(await result, {
            id: "abc",
            url: "https://labs.agent-native.com/clips/r/abc",
            title: "Clip",
          });
          NodeAssert.equal(inserted.length, 1);
        } else {
          await NodeAssert.rejects(result);
          NodeAssert.equal(inserted.length, 0);
        }
        await exited;
      }
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  },
);
