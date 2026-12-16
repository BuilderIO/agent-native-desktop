// @effect-diagnostics nodeBuiltinImport:off -- Exercises the real inherited pipe with a synthetic child.
import * as NodeEvents from "node:events";
import { expect, it } from "vite-plus/test";
import { createGitDesktopTab, tabCommand } from "./GitDesktopTab.ts";

it("only accepts bounded tab commands and strips extra fields", () => {
  expect(tabCommand({ type: "size", width: 1200, height: 800, extra: true })).toEqual({
    type: "size",
    width: 1200,
    height: 800,
  });
  expect(
    tabCommand({ type: "mouseDown", x: 25, y: 70, button: "right", modifiers: ["alt", "other"] }),
  ).toEqual({
    type: "mouseDown",
    x: 25,
    y: 70,
    button: "right",
    clickCount: 1,
    modifiers: ["alt"],
  });
  expect(tabCommand({ type: "keyDown", keyCode: "Enter" })).toEqual({
    type: "keyDown",
    keyCode: "Enter",
    modifiers: [],
  });
  for (const input of [
    { type: "size", width: 120000, height: 1 },
    { type: "keyDown", keyCode: "" },
    { type: "edit", key: "other" },
    { type: "ack" },
    { type: "mouseMove", x: Infinity, y: 1 },
  ]) {
    expect(() => tabCommand(input)).toThrow();
  }
});

it("never offers frames or input without an attached desktop owner", () => {
  const tab = createGitDesktopTab();
  for (const type of ["frame", "close", "hide"])
    expect(() => tab.exchange(undefined, { type })).toThrow();
  tab.dispose();
});

it("delivers frames only to their owner, acknowledges once, and closes on navigation", async () => {
  const emitter = new NodeEvents.EventEmitter();
  const owner = emitter as unknown as Electron.WebContents;
  owner.isDestroyed = () => false;
  const tab = createGitDesktopTab();
  const script = `
    const pipe = new (require('node:net').Socket)({fd:3, readable:true, writable:true});
    pipe.write('first\\n');
    require('node:readline').createInterface({input:pipe}).on('line', line=>{
      if(JSON.parse(line).type==='ack') pipe.write('next\\n');
    });
  `;
  const child = tab.spawnFor(owner)(process.execPath, ["-e", script], {});
  const exit = new Promise<void>((resolve) => {
    (child as unknown as NodeEvents.EventEmitter).once("exit", () => resolve());
  });
  try {
    expect(tab.attached(owner)).toBe(true);
    expect(() => tab.exchange({} as Electron.WebContents, { type: "frame" })).toThrow();
    const read = () => tab.exchange(owner, { type: "frame" }).frame;
    await expect.poll(read).toBe("first");
    await expect.poll(read).toBe("next");
    emitter.emit("did-navigate");
    expect(tab.attached(owner)).toBe(false);
    expect(() => tab.exchange(owner, { type: "frame" })).toThrow();
  } finally {
    tab.dispose();
    await exit;
  }
});
