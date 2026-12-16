// @effect-diagnostics nodeBuiltinImport:off -- The fork owns its Electron main process and a private inherited pipe.
import * as NodeChildProcess from "node:child_process";
import type * as NodeStream from "node:stream";
import type { GitDesktopRunner } from "./GitDesktopApp.ts";

const inputTypes = new Set([
  "mouseDown",
  "mouseUp",
  "mouseMove",
  "mouseWheel",
  "keyDown",
  "keyUp",
  "char",
]);
export function tabCommand(input: Record<string, unknown>) {
  const { type, width, height, text, key } = input;
  if (
    type === "size" &&
    typeof width === "number" &&
    typeof height === "number" &&
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width > 0 &&
    height > 0 &&
    width <= 4096 &&
    height <= 3072
  )
    return { type, width, height };
  if (type === "hide") return { type };
  if (type === "text" && typeof text === "string" && text.length <= 256) return { type, text };
  if (type === "edit" && typeof key === "string" && /^[acvxzy]$/.test(key)) return { type, key };
  if (typeof type === "string" && inputTypes.has(type)) {
    const modifiers = Array.isArray(input.modifiers)
      ? input.modifiers
          .filter(
            (m): m is string =>
              typeof m === "string" &&
              ["shift", "control", "alt", "meta", "leftButtonDown", "rightButtonDown"].includes(m),
          )
          .slice(0, 6)
      : [];
    if (type.startsWith("key") || type === "char") {
      if (
        typeof input.keyCode === "string" &&
        input.keyCode.length > 0 &&
        input.keyCode.length <= 32
      )
        return { type, modifiers, keyCode: input.keyCode };
    } else {
      const { x, y, button, clickCount, deltaX, deltaY } = input;
      if (
        typeof x === "number" &&
        typeof y === "number" &&
        Number.isInteger(x) &&
        Number.isInteger(y) &&
        Math.abs(x) <= 16384 &&
        Math.abs(y) <= 16384
      ) {
        if (type === "mouseWheel") {
          if (
            typeof deltaX === "number" &&
            typeof deltaY === "number" &&
            Number.isFinite(deltaX) &&
            Number.isFinite(deltaY)
          )
            return {
              type,
              x,
              y,
              modifiers,
              deltaX: Math.round(deltaX),
              deltaY: Math.round(deltaY),
              canScroll: true,
            };
        } else
          return {
            type,
            x,
            y,
            modifiers,
            button: button === "right" || button === "middle" ? button : "left",
            clickCount: clickCount === 2 ? 2 : 1,
          };
      }
    }
  }
  throw new Error("Unsupported GitHub Desktop input.");
}

// Frames never go through the agent bridge. Only the window which opened the tab can
// read them. The fork sends one frame at a time, coalescing changes until acknowledged.
export function createGitDesktopTab() {
  let current:
    | { owner: Electron.WebContents; pipe: NodeStream.Duplex; frame: string; close: () => void }
    | undefined;
  function spawnFor(owner: Electron.WebContents): GitDesktopRunner["spawn"] {
    return (file, args, env) => {
      if (owner.isDestroyed() || current) throw new Error("GitHub Desktop is already open.");
      const child = NodeChildProcess.spawn(file, [...args], {
        stdio: ["ignore", "ignore", "ignore", "pipe"],
        env: { ...env, AGENT_NATIVE_GIT_TAB: "1" },
      });
      const pipe = child.stdio[3] as NodeStream.Duplex;
      const close = () => {
        if (current?.pipe === pipe) current = undefined;
        owner.removeListener("destroyed", close);
        owner.removeListener("did-navigate", close);
        pipe.destroy();
      };
      const tab = { owner, pipe, frame: "", close };
      current = tab;
      owner.once("destroyed", close);
      owner.once("did-navigate", close);
      child.once("error", close);
      child.once("exit", close);
      pipe.once("error", close);
      pipe.once("close", close);
      let buffer = "";
      pipe.setEncoding("ascii");
      pipe.on("data", (chunk: string) => {
        buffer += chunk;
        if (buffer.length > 24 * 1024 * 1024) return close();
        if (!buffer.endsWith("\n")) return;
        tab.frame = buffer.slice(0, -1);
        buffer = "";
      });
      return child;
    };
  }
  function exchange(owner: Electron.WebContents | undefined, input: Record<string, unknown>) {
    const tab = current;
    if (!owner || !tab || tab.owner !== owner)
      throw new Error("GitHub Desktop is not connected to this tab.");
    if (input.type === "close") {
      tab.close();
      return {};
    }
    if (input.type !== "frame") {
      tab.pipe.write(JSON.stringify(tabCommand(input)) + "\n");
      return {};
    }
    const frame = tab.frame;
    if (frame) {
      tab.frame = "";
      tab.pipe.write('{"type":"ack"}\n');
    }
    return { frame };
  }
  return {
    spawnFor,
    exchange,
    attached: (owner: Electron.WebContents) => current?.owner === owner,
    dispose: () => current?.close(),
  };
}
