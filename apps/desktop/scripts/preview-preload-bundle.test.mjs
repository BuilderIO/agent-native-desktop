import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeVM from "node:vm";
import { JSDOM } from "jsdom";
import { build } from "vite-plus/pack";
import { assert, it } from "vite-plus/test";

import desktopConfig from "../vite.config.ts";

it("gives the page's world a function that runs without the preload's scope", async () => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-preview-preload-"));
  try {
    assert.ok(Array.isArray(desktopConfig.pack));
    const packConfig = desktopConfig.pack.find(
      (config) =>
        Array.isArray(config.entry) && config.entry.includes("src/preview-pick-preload.ts"),
    );
    assert.ok(packConfig);
    await build({
      ...packConfig,
      config: false,
      cwd: NodePath.join(import.meta.dirname, ".."),
      outDir: directory,
      sourcemap: false,
      logLevel: "silent",
    });
    const source = await NodeFSP.readFile(
      NodePath.join(directory, "preview-pick-preload.cjs"),
      "utf8",
    );

    const executions = [];
    const electron = {
      contextBridge: {
        executeInMainWorld: (execution) => {
          executions.push(execution);
          return { elementContext: async () => null };
        },
      },
      ipcRenderer: { on: () => {}, off: () => {}, send: () => {}, sendToHost: () => {} },
    };
    const preload = new JSDOM("<!doctype html>", { runScripts: "outside-only" });
    NodeVM.runInContext(
      source,
      Object.assign(preload.getInternalVMContext(), {
        process: { argv: [] },
        require: (specifier) => {
          assert.equal(specifier, "electron");
          return electron;
        },
      }),
    );
    assert.equal(executions.length, 1);

    // Electron compiles the function's source text in the page, where nothing of the preload exists.
    const page = new JSDOM('<!doctype html><button id="target">Pay</button>', {
      runScripts: "outside-only",
      // React Grab binds requestAnimationFrame while it loads.
      pretendToBeVisual: true,
    });
    const install = NodeVM.runInContext(`(${executions[0].func})`, page.getInternalVMContext());
    const context = await install(...executions[0].args).elementContext(
      page.window.document.getElementById("target"),
    );
    assert.equal(context.selector, "#target");
  } finally {
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
});

it("gives the guest preview page world a standalone function without preload scope", async () => {
  const directory = await NodeFSP.mkdtemp(
    NodePath.join(NodeOS.tmpdir(), "t3-guest-preview-preload-"),
  );
  try {
    assert.ok(Array.isArray(desktopConfig.pack));
    const packConfig = desktopConfig.pack.find(
      (config) =>
        Array.isArray(config.entry) && config.entry.includes("src/t3-guest-preview-preload.ts"),
    );
    assert.ok(packConfig);
    await build({
      ...packConfig,
      config: false,
      cwd: NodePath.join(import.meta.dirname, ".."),
      outDir: directory,
      sourcemap: false,
      logLevel: "silent",
    });
    const source = await NodeFSP.readFile(
      NodePath.join(directory, "t3-guest-preview-preload.cjs"),
      "utf8",
    );

    const executions = [];
    const electron = {
      contextBridge: {
        executeInMainWorld: (execution) => {
          executions.push(execution);
          return { elementContext: async () => null };
        },
      },
      ipcRenderer: { on: () => {}, off: () => {}, send: () => {}, sendToHost: () => {} },
    };
    const preload = new JSDOM("<!doctype html>", { runScripts: "outside-only" });
    NodeVM.runInContext(
      source,
      Object.assign(preload.getInternalVMContext(), {
        process: { argv: [] },
        require: (specifier) => {
          assert.equal(specifier, "electron");
          return electron;
        },
      }),
    );
    assert.equal(executions.length, 1);

    const page = new JSDOM('<!doctype html><button id="guest-target">Inspect</button>', {
      runScripts: "outside-only",
      pretendToBeVisual: true,
    });
    const install = NodeVM.runInContext(`(${executions[0].func})`, page.getInternalVMContext());
    const context = await install(...executions[0].args).elementContext(
      page.window.document.getElementById("guest-target"),
    );
    assert.equal(context.selector, "#guest-target");
  } finally {
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
});

it("keeps the export format across Open, Save and Save As in the built preload", async () => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "local-save-preload-"));
  try {
    assert.ok(Array.isArray(desktopConfig.pack));
    const packConfig = desktopConfig.pack.find(
      (config) => Array.isArray(config.entry) && config.entry.includes("src/local-save-preload.ts"),
    );
    assert.ok(packConfig);
    await build({
      ...packConfig,
      config: false,
      cwd: NodePath.join(import.meta.dirname, ".."),
      outDir: directory,
      sourcemap: false,
      logLevel: "silent",
    });
    const source = await NodeFSP.readFile(
      NodePath.join(directory, "local-save-preload.cjs"),
      "utf8",
    );
    function launch(args) {
      const window = {};
      const names = [];
      let finish;
      const document = {
        createElement(tag) {
          if (tag === "input") {
            return {
              files: [new File(["<svg/>"], "document.txt")],
              click() {
                this.onchange();
              },
            };
          }
          return {
            click() {
              names.push(this.download);
              finish({}, this.href, "drawing");
            },
          };
        },
      };
      const page = NodeVM.createContext({ window, document, Blob, File, URL, WritableStream });
      NodeVM.runInNewContext(source, {
        process: { isMainFrame: true, argv: args },
        require(specifier) {
          assert.equal(specifier, "electron");
          return {
            contextBridge: {
              executeInMainWorld(script) {
                return NodeVM.runInContext(`(${script.func})`, page)(...script.args);
              },
            },
            ipcRenderer: {
              on(channel, listener) {
                assert.equal(channel, "local-save-result");
                finish = listener;
              },
            },
          };
        },
      });
      return { window, names };
    }
    const svg = launch(["--local-save-extension=.svg"]);
    const save = async (handle) =>
      new Blob(["<svg/>"]).stream().pipeTo(await handle.createWritable());
    const first = await svg.window.showSaveFilePicker({ suggestedName: "untitled.svg" });
    await save(first);
    assert.equal(first.name, "drawing");
    await save(first);
    await save(await svg.window.showSaveFilePicker({ suggestedName: first.name }));
    const [opened] = await svg.window.showOpenFilePicker();
    await save(opened);
    assert.deepEqual(svg.names, ["untitled.svg", "drawing.svg", "drawing.svg", "document.txt.svg"]);

    const daw = launch([]);
    for (const options of [
      { suggestedName: "project.od" },
      { types: [{ accept: { "application/octet-stream": [".dawproject"] } }] },
    ]) {
      const stream = await (await daw.window.showSaveFilePicker(options)).createWritable();
      await stream.truncate(0);
      await stream.write(new Uint8Array([1, 2, 3]));
      await stream.close();
    }
    assert.deepEqual(daw.names, ["project.od", "download.dawproject"]);
  } finally {
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
});

it("records page edits in the VS Code preload without sending file or clipboard data", async () => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "editor-input-"));
  try {
    const config = desktopConfig.pack.find((item) =>
      item.entry.includes("src/code-server-preload.ts"),
    );
    assert.ok(config);
    await build({
      ...config,
      config: false,
      cwd: NodePath.join(import.meta.dirname, ".."),
      outDir: directory,
      sourcemap: false,
      logLevel: "silent",
    });
    const source = await NodeFSP.readFile(
      NodePath.join(directory, "code-server-preload.cjs"),
      "utf8",
    );
    const { window } = new JSDOM("<button>Replace All</button>");
    const messages = [];
    NodeVM.runInNewContext(source, {
      window,
      process: { isMainFrame: true },
      require(name) {
        assert.equal(name, "electron");
        return { ipcRenderer: { send: (...args) => messages.push(args) } };
      },
    });
    for (const event of [
      new window.Event("paste"),
      new window.Event("cut"),
      new window.Event("drop"),
      new window.InputEvent("beforeinput", { inputType: "historyUndo" }),
      new window.InputEvent("beforeinput", { inputType: "insertText", data: "abc" }),
      new window.InputEvent("input", { inputType: "insertText", data: "abc" }),
      new window.CompositionEvent("compositionend", { data: "abc" }),
      new window.KeyboardEvent("keydown", { key: "a" }),
      new window.MouseEvent("pointerdown"),
    ]) {
      window.document.querySelector("button").dispatchEvent(event);
      assert.deepEqual(messages.splice(0), [["desktop:code-server-edit"]]);
    }
    window.close();
  } finally {
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
});
