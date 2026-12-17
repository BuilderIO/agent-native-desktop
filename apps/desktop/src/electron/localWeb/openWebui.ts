// @effect-diagnostics nodeBuiltinImport:off -- The manifest joins paths inside the app's private profile.
import * as NodePath from "node:path";
import { pythonRuntimeEnv } from "../LocalWebPython.ts";
import type { LocalWebManifest } from "../LocalWebManifest.ts";

const version = "0.14.0";
const commit = "f8e9e6cef585b4bb83029d717ac4bef47ddb2a28";
const python = "https://github.com/astral-sh/python-build-standalone/releases/download/20261215";
const interpreter = "cpython-3.12.16%2B20261215";

// Open WebUI's own `serve` command only listens on TCP, so this starts the same ASGI app on the
// private socket. `serve` also keeps a signing key in the working directory (the profile) so
// sign-ins last across launches, and sets FROM_INIT_PY so the app finds the frontend inside its
// wheel. This keeps those two behaviours and nothing more.
export const bootstrap = `import os, pathlib, secrets, sys
key = pathlib.Path(".webui_secret_key")
if not key.exists():
    fd = os.open(key, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    os.write(fd, secrets.token_urlsafe(32).encode())
    os.close(fd)
os.environ["WEBUI_SECRET_KEY"] = key.read_text().strip()
os.environ["FROM_INIT_PY"] = "true"
import uvicorn
uvicorn.run("open_webui.main:app", uds=sys.argv[1], log_level="error", access_log=False, server_header=False)
`;

// Both starter mods add one row of buttons to the composer. A button only adds words to the end of
// the draft, on the same line, so nothing is replaced and nothing is ever sent: no Enter, no
// submit. The page's own elements and branding are left as they are.
function composerRow(row: string, edge: "beforebegin" | "afterend", choices: string) {
  return `(() => {
  const row = ${JSON.stringify(row)};
  const add = (editor, words) => {
    const draft = editor.textContent;
    if (draft.includes(words.trim())) return editor.focus();
    editor.focus();
    const range = document.createRange();
    range.selectNodeContents(editor.lastElementChild || editor);
    range.collapse(false);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    document.execCommand("insertText", false, draft && !/\\s$/.test(draft) ? " " + words : words);
  };
  const mount = () => {
    for (const box of document.querySelectorAll("#message-input-container")) {
      const near = ${edge === "beforebegin" ? "box.previousElementSibling" : "box.nextElementSibling"};
      if (near && near.getAttribute("data-local-web-row") === row) continue;
      const bar = document.createElement("div");
      bar.setAttribute("data-local-web-row", row);
      bar.setAttribute("role", "group");
      bar.setAttribute("aria-label", row);
      bar.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;padding:0 6px";
      for (const [label, words] of ${choices}) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = label;
        button.style.cssText = "font:inherit;font-size:12px;line-height:16px;padding:4px 10px;border-radius:999px;border:1px solid rgba(127,127,127,.3);background:transparent;color:inherit;opacity:.8;cursor:pointer";
        button.addEventListener("click", (event) => {
          event.preventDefault();
          const editor = box.querySelector('[contenteditable="true"]');
          if (editor) add(editor, words);
        });
        bar.appendChild(button);
      }
      box.insertAdjacentElement(${JSON.stringify(edge)}, bar);
    }
  };
  new MutationObserver(mount).observe(document.documentElement, { childList: true, subtree: true });
  mount();
})();
`;
}

const promptStarters = composerRow(
  "Prompt starters",
  "beforebegin",
  JSON.stringify([
    ["Summarize", "Summarize this in five short points: "],
    ["Rewrite", "Rewrite this so it is clear and friendly: "],
    ["Plan", "Make a step-by-step plan for: "],
  ]),
);

const answerStyle = composerRow(
  "Answer style",
  "afterend",
  JSON.stringify([
    ["Shorter", "Keep the answer short."],
    ["Show steps", "Show your reasoning step by step."],
    ["Ask first", "Ask me any questions before you answer."],
  ]),
);

// Pinned from the open-webui/open-webui v0.14.0 tag. Open WebUI's license keeps its name and logo
// in place wherever it is distributed, so no mod here touches branding. The runtime is upstream's
// own slim install: every dependency is hash-locked, nothing needs torch, and no model is bundled.
export const openWebui: LocalWebManifest = {
  id: "open-webui",
  name: "Open WebUI",
  version,
  repo: "https://github.com/open-webui/open-webui",
  license: "Open WebUI License",
  release: {
    arm64: {
      url: `${python}/${interpreter}-aarch64-apple-darwin-install_only_stripped.tar.gz`,
      bytes: 22_754_654,
      sha256: "608715a9847420a9928bdf8d2fb8138b85fdd688880a5f957c25513160597255",
      extract: ["python"],
      entry: "python/bin/python3.12",
      entrySha256: "2ad0907eef28bbbd3644a81cb95122e8f75ed7c33b2a8abc953f9480b3d1ef95",
    },
    x64: {
      url: `${python}/${interpreter}-x86_64-apple-darwin-install_only_stripped.tar.gz`,
      bytes: 22_298_272,
      sha256: "c6383b7e07bfda82bde259e716b1a66b57e794601bc883c4a60a14d5685fa995",
      extract: ["python"],
      entry: "python/bin/python3.12",
      entrySha256: "761a512d3991ff23036b96ad79c2ca383db88725e843d7ee36b0b2d9e671e6f2",
    },
  },
  python: {
    lock: {
      url: `https://raw.githubusercontent.com/open-webui/open-webui/${commit}/backend/requirements-slim.lock`,
      bytes: 395_944,
      sha256: "b90afdfb3433f2f229338f45cc1f8d511bffada45a00682e0251bc1a55a82b96",
    },
    wheel: {
      url: `https://files.pythonhosted.org/packages/1c/21/6cbb5c494c6248b6f3b34c5cd293495e1a72252f109742acb5ef65e6137f/open_webui-${version}-py3-none-any.whl`,
      bytes: 112_703_202,
      sha256: "0d00b4a6b5225f84743d2a45f98876fbb882aacdb1e1d51034373e250b53beab",
    },
  },
  run: {
    args: ({ socket }) => ["-c", bootstrap, socket],
    // Open WebUI keeps its own sign-in. These only set the first-run defaults: a model connection
    // is added in its settings, and nothing talks to a provider, update server or analytics until then.
    env: ({ profile, runtime }) => ({
      ...pythonRuntimeEnv(runtime),
      USE_SLIM_DOCKER: "true",
      DATA_DIR: NodePath.join(profile, "data"),
      ENABLE_OLLAMA_API: "false",
      ENABLE_OPENAI_API: "false",
      OFFLINE_MODE: "true",
      ENABLE_VERSION_UPDATE_CHECK: "false",
      ENABLE_COMMUNITY_SHARING: "false",
      SCARF_NO_ANALYTICS: "true",
      DO_NOT_TRACK: "true",
      ANONYMIZED_TELEMETRY: "false",
    }),
    folders: ["data"],
    ready: "/health",
    websockets: true,
  },
  mods: [
    {
      id: "prompt-starters",
      name: "Prompt starters",
      description: "Buttons above the message box that start a summary, rewrite or plan.",
      script: promptStarters,
    },
    {
      id: "answer-style",
      name: "Answer style",
      description: "Buttons under the message box that ask for a shorter or step-by-step answer.",
      script: answerStyle,
    },
  ],
};
