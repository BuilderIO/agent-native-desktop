// oxlint-disable effecttsgo/node-builtin-import -- This integration test invokes the real JDK and build script in a temporary directory.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import JSZip from "jszip";
import { expect, it } from "vite-plus/test";

const mods = NodePath.resolve(import.meta.dirname, "../agent-native/upstream/mods/dbeaver");
const buildScript = NodePath.resolve(import.meta.dirname, "../native/dbeaver-assistant/build.ts");

async function inspectAssistantJar(bytes: Buffer) {
  const zip = await JSZip.loadAsync(bytes);
  const payload = zip.file("com/agentnative/dbeaver/assistant/Payload.class");
  if (!payload) throw new Error("Missing Payload.class");
  return { entries: Object.keys(zip.files).sort(), payload: await payload.async("nodebuffer") };
}

function findLocalJdk(): string | null {
  const candidates = [
    // The reviewed JAR was built with JDK 25. The Linux runner defaults to 17.
    process.env.JAVA_HOME_25_X64,
    process.env.JAVA_HOME_21_X64,
    process.env.JAVA_HOME,
    "/opt/homebrew/opt/openjdk",
    "/opt/homebrew/opt/openjdk@21",
    "/usr/local/opt/openjdk",
  ].filter((dir): dir is string => Boolean(dir));
  for (const home of candidates) {
    const javac = NodePath.join(home, "bin", "javac");
    const jar = NodePath.join(home, "bin", "jar");
    if (!NodeFS.existsSync(javac) || !NodeFS.existsSync(jar)) continue;
    const probe = NodeChildProcess.spawnSync(javac, ["-version"], { encoding: "utf8" });
    if (probe.status === 0 && Number(/^javac (\d+)/.exec(probe.stdout)?.[1]) >= 21) return home;
  }
  return null;
}

const localJdk = findLocalJdk();
it.skipIf(!localJdk && process.env.RUNNER_OS !== "Linux")(
  "builds the DBeaver assistant twice from changes.patch and matches the reviewed JAR entries and Payload.class",
  async () => {
    if (!localJdk) throw new Error("DBeaver package verification requires JDK 21 or newer.");
    const jdk = localJdk;
    await using tmp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "dbeaver-build-"),
    );
    const root = tmp.path;
    const stubSrc = NodePath.join(root, "stubs-src");
    const stubCls = NodePath.join(root, "stubs-cls");
    const fakeEclipse = NodePath.join(root, "Eclipse");
    const pluginsDir = NodePath.join(fakeEclipse, "plugins");
    await NodeFSP.mkdir(stubCls, { recursive: true });
    await NodeFSP.mkdir(pluginsDir, { recursive: true });

    const stubs: Record<string, string> = {
      "org/eclipse/core/runtime/Platform.java": `
          package org.eclipse.core.runtime;
          public class Platform {
            public interface Bundle { Object getVersion(); }
            public interface Product { Bundle getDefiningBundle(); }
            public static Product getProduct() { return null; }
          }
        `,
      "org/eclipse/ui/IStartup.java": `
          package org.eclipse.ui;
          public interface IStartup { void earlyStartup(); }
        `,
      "org/eclipse/core/commands/ExecutionEvent.java": `
          package org.eclipse.core.commands;
          public class ExecutionEvent {}
        `,
      "org/eclipse/core/commands/AbstractHandler.java": `
          package org.eclipse.core.commands;
          public abstract class AbstractHandler {
            protected void setBaseEnabled(boolean b) {}
            public boolean isEnabled() { return true; }
            public abstract Object execute(ExecutionEvent e);
          }
        `,
      "org/eclipse/swt/SWT.java": `
          package org.eclipse.swt;
          public class SWT {
            public static final int BORDER = 1, READ_ONLY = 2, MULTI = 4, V_SCROLL = 8, H_SCROLL = 16, DROP_DOWN = 32, SINGLE = 64, WRAP = 128;
          }
        `,
      "org/eclipse/swt/widgets/Display.java": `
          package org.eclipse.swt.widgets;
          public class Display {
            public static Display getDefault() { return null; }
            public boolean isDisposed() { return false; }
            public void asyncExec(Runnable r) {}
            public void timerExec(int ms, Runnable r) {}
          }
        `,
      "org/eclipse/swt/widgets/Control.java": `
          package org.eclipse.swt.widgets;
          public class Control {
            public boolean isDisposed() { return false; }
            public Display getDisplay() { return null; }
            public void setLayoutData(Object d) {}
            public void setEnabled(boolean b) {}
          }
        `,
      "org/eclipse/swt/widgets/Composite.java": `
          package org.eclipse.swt.widgets;
          public class Composite extends Control {}
        `,
      "org/eclipse/swt/widgets/Shell.java": `
          package org.eclipse.swt.widgets;
          public class Shell extends Composite {}
        `,
      "org/eclipse/swt/widgets/Button.java": `
          package org.eclipse.swt.widgets;
          public class Button extends Control {}
        `,
      "org/eclipse/swt/widgets/Combo.java": `
          package org.eclipse.swt.widgets;
          public class Combo extends Control {
            public Combo(Composite p, int s) {}
            public void add(String s) {}
            public void select(int i) {}
            public int getSelectionIndex() { return 0; }
          }
        `,
      "org/eclipse/swt/widgets/Text.java": `
          package org.eclipse.swt.widgets;
          public class Text extends Control {
            public Text(Composite p, int s) {}
            public void setText(String s) {}
            public String getText() { return ""; }
            public void setTextLimit(int n) {}
          }
        `,
      "org/eclipse/swt/layout/GridData.java": `
          package org.eclipse.swt.layout;
          public class GridData {
            public static final int FILL_BOTH = 1, FILL_HORIZONTAL = 2;
            public int heightHint, widthHint;
            public GridData(int s) {}
          }
        `,
      "org/eclipse/swt/dnd/Transfer.java": `
          package org.eclipse.swt.dnd;
          public abstract class Transfer {}
        `,
      "org/eclipse/swt/dnd/TextTransfer.java": `
          package org.eclipse.swt.dnd;
          public class TextTransfer extends Transfer {
            public static TextTransfer getInstance() { return new TextTransfer(); }
          }
        `,
      "org/eclipse/swt/dnd/Clipboard.java": `
          package org.eclipse.swt.dnd;
          import org.eclipse.swt.widgets.Display;
          public class Clipboard {
            public Clipboard(Display d) {}
            public void setContents(Object[] data, Transfer[] transfers) {}
            public void dispose() {}
          }
        `,
      "org/eclipse/jface/dialogs/IDialogConstants.java": `
          package org.eclipse.jface.dialogs;
          public interface IDialogConstants { int CLIENT_ID = 1024; int CLOSE_ID = 12; }
        `,
      "org/eclipse/jface/dialogs/MessageDialog.java": `
          package org.eclipse.jface.dialogs;
          import org.eclipse.swt.widgets.Shell;
          public class MessageDialog {
            public static void openInformation(Shell s, String t, String m) {}
          }
        `,
      "org/eclipse/jface/viewers/ISelection.java": `
          package org.eclipse.jface.viewers;
          public interface ISelection {}
        `,
      "org/eclipse/jface/viewers/ISelectionProvider.java": `
          package org.eclipse.jface.viewers;
          public interface ISelectionProvider { ISelection getSelection(); }
        `,
      "org/eclipse/jface/text/ITextSelection.java": `
          package org.eclipse.jface.text;
          import org.eclipse.jface.viewers.ISelection;
          public interface ITextSelection extends ISelection { String getText(); int getOffset(); int getLength(); }
        `,
      "org/eclipse/jface/text/BadLocationException.java": `
          package org.eclipse.jface.text;
          public class BadLocationException extends Exception { private static final long serialVersionUID = 1L; }
        `,
      "org/eclipse/jface/text/IDocument.java": `
          package org.eclipse.jface.text;
          public interface IDocument { int getLength(); void replace(int o, int l, String t) throws BadLocationException; }
        `,
      "org/eclipse/ui/IEditorPart.java": `
          package org.eclipse.ui;
          public interface IEditorPart { Object getEditorInput(); }
        `,
      "org/eclipse/ui/texteditor/IDocumentProvider.java": `
          package org.eclipse.ui.texteditor;
          import org.eclipse.jface.text.IDocument;
          public interface IDocumentProvider { IDocument getDocument(Object element); }
        `,
      "org/eclipse/ui/texteditor/ITextEditor.java": `
          package org.eclipse.ui.texteditor;
          import org.eclipse.jface.viewers.ISelectionProvider;
          import org.eclipse.ui.IEditorPart;
          public interface ITextEditor extends IEditorPart {
            ISelectionProvider getSelectionProvider();
            IDocumentProvider getDocumentProvider();
          }
        `,
      "org/eclipse/ui/handlers/HandlerUtil.java": `
          package org.eclipse.ui.handlers;
          import org.eclipse.core.commands.ExecutionEvent;
          import org.eclipse.swt.widgets.Shell;
          import org.eclipse.ui.IEditorPart;
          public class HandlerUtil {
            public static Shell getActiveShell(ExecutionEvent e) { return null; }
            public static IEditorPart getActiveEditor(ExecutionEvent e) { return null; }
          }
        `,
      "org/jkiss/dbeaver/ui/UIUtils.java": `
          package org.jkiss.dbeaver.ui;
          import org.eclipse.swt.widgets.Composite;
          public class UIUtils {
            public static Composite createPlaceholder(Composite p, int c) { return p; }
            public static void createControlLabel(Composite p, String l) {}
            public static void createInfoLabel(Composite p, String l) {}
          }
        `,
      "org/jkiss/dbeaver/ui/dialogs/BaseDialog.java": `
          package org.jkiss.dbeaver.ui.dialogs;
          import org.eclipse.swt.widgets.Button;
          import org.eclipse.swt.widgets.Composite;
          import org.eclipse.swt.widgets.Shell;
          public abstract class BaseDialog {
            protected BaseDialog(Shell s, String t, Object i) {}
            protected boolean isResizable() { return false; }
            protected Composite createDialogArea(Composite p) { return p; }
            protected void createButtonsForButtonBar(Composite p) {}
            protected Button createButton(Composite p, int id, String l, boolean d) { return new Button(); }
            protected Button getButton(int id) { return new Button(); }
            protected Shell getShell() { return null; }
            protected void buttonPressed(int id) {}
            public boolean close() { return true; }
            public int open() { return 0; }
          }
        `,
      "org/jkiss/dbeaver/ui/editors/sql/SQLEditorBase.java": `
          package org.jkiss.dbeaver.ui.editors.sql;
          import org.eclipse.ui.texteditor.ITextEditor;
          public abstract class SQLEditorBase implements ITextEditor {
            public interface Dialect { String getDialectId(); }
            public Dialect getSQLDialect() { return null; }
          }
        `,
      "com/google/gson/JsonParseException.java": `
          package com.google.gson;
          public class JsonParseException extends RuntimeException { private static final long serialVersionUID = 1L; }
        `,
      "com/google/gson/JsonElement.java": `
          package com.google.gson;
          public abstract class JsonElement {
            public boolean isJsonObject() { return false; }
            public JsonObject getAsJsonObject() { return null; }
            public boolean isJsonArray() { return false; }
            public JsonArray getAsJsonArray() { return null; }
            public boolean isJsonPrimitive() { return false; }
            public JsonPrimitive getAsJsonPrimitive() { return null; }
            public boolean getAsBoolean() { return false; }
            public String getAsString() { return ""; }
          }
        `,
      "com/google/gson/JsonPrimitive.java": `
          package com.google.gson;
          public class JsonPrimitive extends JsonElement {
            public boolean isBoolean() { return false; }
            public boolean getAsBoolean() { return false; }
            public boolean isString() { return false; }
            public String getAsString() { return ""; }
          }
        `,
      "com/google/gson/JsonArray.java": `
          package com.google.gson;
          import java.util.ArrayList;
          import java.util.Iterator;
          import java.util.List;
          public class JsonArray extends JsonElement implements Iterable<JsonElement> {
            private final List<JsonElement> items = new ArrayList<>();
            public void add(JsonElement e) { items.add(e); }
            public Iterator<JsonElement> iterator() { return items.iterator(); }
          }
        `,
      "com/google/gson/JsonObject.java": `
          package com.google.gson;
          public class JsonObject extends JsonElement {
            public void addProperty(String k, String v) {}
            public void addProperty(String k, Number v) {}
            public void addProperty(String k, Boolean v) {}
            public void add(String k, JsonElement v) {}
            public JsonElement get(String k) { return null; }
            public boolean has(String k) { return false; }
          }
        `,
      "com/google/gson/Gson.java": `
          package com.google.gson;
          public class Gson {
            public String toJson(JsonElement e) { return "{}"; }
            public <T> T fromJson(String s, Class<T> c) { return null; }
          }
        `,
    };

    const stubFiles: string[] = [];
    for (const [rel, code] of Object.entries(stubs)) {
      const abs = NodePath.join(stubSrc, rel);
      await NodeFSP.mkdir(NodePath.dirname(abs), { recursive: true });
      await NodeFSP.writeFile(abs, code);
      stubFiles.push(abs);
    }
    const javac = NodePath.join(jdk, "bin", "javac");
    const jarBin = NodePath.join(jdk, "bin", "jar");
    NodeChildProcess.execFileSync(javac, ["--release", "21", "-d", stubCls, ...stubFiles]);
    NodeChildProcess.execFileSync(jarBin, [
      "--create",
      "--file",
      NodePath.join(pluginsDir, "stubs.jar"),
      "-C",
      stubCls,
      ".",
    ]);

    const out1 = NodePath.join(root, "built-1.jar");
    const out2 = NodePath.join(root, "built-2.jar");
    for (const out of [out1, out2]) {
      NodeChildProcess.execFileSync(process.execPath, [
        buildScript,
        "--jdk",
        jdk,
        "--dbeaver",
        fakeEclipse,
        "--package",
        NodePath.join(mods, "dbeaver-assistant"),
        "--skip-tests",
        "--out",
        out,
      ]);
    }

    const [first, second, reviewed] = await Promise.all([
      NodeFSP.readFile(out1),
      NodeFSP.readFile(out2),
      NodeFSP.readFile(NodePath.join(mods, "assistant.jar")),
    ]);
    expect(first.equals(second)).toBe(true);
    expect(await inspectAssistantJar(first)).toEqual(await inspectAssistantJar(reviewed));
  },
);

it.skipIf(!localJdk && process.env.RUNNER_OS !== "Linux")(
  "runs Copy Mermaid schema cases from the package against source and the bundled classes",
  async () => {
    if (!localJdk) throw new Error("DBeaver package verification requires JDK 21 or newer.");
    await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mermaid-"));
    const cwd = tmp.path;
    const patch = NodePath.join(mods, "dbeaver-copy-mermaid", "changes.patch");
    NodeChildProcess.execFileSync("git", ["apply", patch], { cwd });
    const javac = NodePath.join(localJdk, "bin/javac");
    const java = NodePath.join(localJdk, "bin/java");
    const diagram = "com/agentnative/dbeaver/mermaid/Diagram";
    NodeChildProcess.execFileSync(
      javac,
      ["--release", "21", "-d", "classes", "src/" + diagram + ".java", "test/DiagramTest.java"],
      { cwd },
    );
    const run = (classpath: string) =>
      NodeChildProcess.execFileSync(
        java,
        ["-cp", classpath, "com.agentnative.dbeaver.mermaid.DiagramTest"],
        { cwd, encoding: "utf8" },
      );
    const expected = run("classes");
    expect(run(NodePath.join(mods, "mermaid.jar") + NodePath.delimiter + "classes")).toBe(expected);
    NodeChildProcess.execFileSync("git", ["apply", "--reverse", patch], { cwd });
  },
);
