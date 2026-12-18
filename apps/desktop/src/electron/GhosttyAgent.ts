// @effect-diagnostics nodeBuiltinImport:off -- Isolated Ghostty profile sync and local draft handoff run inside Electron main.
// @effect-diagnostics globalDate:off -- Local single-use draft handoff TTL uses wall-clock timestamps.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  GHOSTTY_CSI_FIX_ERROR,
  GHOSTTY_CSI_NATURAL_LANGUAGE,
  GHOSTTY_DRAFT_TTL_MS,
  GHOSTTY_KEYBIND_FIX_ERROR,
  GHOSTTY_KEYBIND_NATURAL_LANGUAGE,
  MAX_GHOSTTY_DRAFT_FILE_BYTES,
  MAX_GHOSTTY_PENDING_DRAFTS,
  MAX_GHOSTTY_REQUEST_CHARS,
  MAX_GHOSTTY_SELECTED_ERROR_CHARS,
  formatGhosttyDraftPrompt,
  hasEnabledGhosttyAgentMod,
  isAllowedGhosttyDesktopScheme,
  isValidGhosttyDraftId,
  normalizeGhosttyExitCode,
  parseAndValidateGhosttyDraftRecord,
  parseGhosttyDraftDeepLink,
  redactSensitiveTerminalText,
  sanitizeGhosttyCwd,
  type ConsumedGhosttyDraft,
  type GhosttyAgentModId,
  type GhosttyDraftConsumeResult,
  type GhosttyDraftRecord,
} from "./GhosttyAgentProtocol.ts";

export {
  GHOSTTY_AGENT_MOD_IDS,
  GHOSTTY_AGENT_MOD_SPECS,
  GHOSTTY_CSI_FIX_ERROR,
  GHOSTTY_CSI_NATURAL_LANGUAGE,
  GHOSTTY_DRAFT_TTL_MS,
  MAX_GHOSTTY_DRAFT_PROMPT_CHARS,
  MAX_GHOSTTY_PENDING_DRAFTS,
  buildGhosttyDraftDeepLink,
  formatGhosttyDraftPrompt,
  parseGhosttyDraftDeepLink,
  redactSensitiveTerminalText,
} from "./GhosttyAgentProtocol.ts";

export interface GhosttyAgentLaunchEnvOptions {
  readonly desktopScheme?: string | undefined;
}

export interface WriteGhosttyDraftInput {
  readonly mode: GhosttyAgentModId;
  readonly cwd: string;
  readonly request: string;
  readonly selectedError?: string | null | undefined;
  readonly exitCode?: number | null | undefined;
  readonly reviewed: true;
  readonly nowMs?: number | undefined;
  readonly draftId?: string | undefined;
}

function assertSafeConfigPath(profileDir: string): void {
  if (/[\r\n\0]/.test(profileDir)) {
    throw new Error("Ghostty profile path cannot contain control or newline characters.");
  }
}

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function ghosttyAgentHelperPath(profileDir: string): string {
  return NodePath.join(profileDir, "bin", "an-ghostty-agent.sh");
}

export function ghosttyAgentRuntimePath(profileDir: string): string {
  return NodePath.join(profileDir, "bin", "an-ghostty-agent.cjs");
}

export function ghosttyAgentShellDir(profileDir: string): string {
  return NodePath.join(profileDir, "shell");
}

export function ghosttyAgentDraftsDir(profileDir: string): string {
  return NodePath.join(profileDir, "drafts");
}

export function resolveGhosttyDesktopScheme(
  baseEnv: NodeJS.ProcessEnv = process.env,
  overrideScheme?: string,
): string {
  const candidates = [overrideScheme, baseEnv.AGENT_NATIVE_DESKTOP_SCHEME];
  for (const candidate of candidates) {
    const normalized = candidate?.trim().toLowerCase();
    if (normalized && isAllowedGhosttyDesktopScheme(normalized)) {
      return normalized;
    }
  }
  if (baseEnv.AGENT_NATIVE_PROOF_MODE === "1") return "agent-native-proof";
  if (baseEnv.VITE_DEV_SERVER_URL) return "t3code-dev";
  return "t3code";
}

export function ghosttyAgentModLines(
  profileDir: string,
  modId: string,
): readonly string[] | undefined {
  if (modId !== "natural-language-terminal" && modId !== "fix-this-error") {
    return undefined;
  }
  assertSafeConfigPath(profileDir);
  const helperPath = ghosttyAgentHelperPath(profileDir);

  if (modId === "natural-language-terminal") {
    return [
      "# Suggest commands (Agent Native mod)",
      `keybind = ${GHOSTTY_KEYBIND_NATURAL_LANGUAGE}=csi:${GHOSTTY_CSI_NATURAL_LANGUAGE}`,
      `command-palette-entry = title:"Agent Native: Suggest commands",description:"Ask for a shell command in plain language",action:csi:${GHOSTTY_CSI_NATURAL_LANGUAGE}`,
      "env = AGENT_NATIVE_GHOSTTY_NL=1",
      `env = AGENT_NATIVE_GHOSTTY_AGENT_HELPER=${helperPath}`,
    ];
  }

  return [
    "# Fix errors (Agent Native mod)",
    "# Chains write_selection_file:paste for opt-in selected text only (no-op without selection).",
    `keybind = ${GHOSTTY_KEYBIND_FIX_ERROR}=csi:${GHOSTTY_CSI_FIX_ERROR}`,
    "keybind = chain=write_selection_file:paste",
    `command-palette-entry = title:"Agent Native: Fix errors",description:"Describe a terminal error to get help",action:csi:${GHOSTTY_CSI_FIX_ERROR}`,
    "env = AGENT_NATIVE_GHOSTTY_FIX_ERROR=1",
    `env = AGENT_NATIVE_GHOSTTY_AGENT_HELPER=${helperPath}`,
  ];
}

export function ghosttyAgentLaunchEnv(
  profileDir: string,
  baseEnv: NodeJS.ProcessEnv,
  enabledMods?: Iterable<string>,
  options?: GhosttyAgentLaunchEnvOptions,
): NodeJS.ProcessEnv {
  if (!hasEnabledGhosttyAgentMod(enabledMods)) return {};
  assertSafeConfigPath(profileDir);

  const zshDir = NodePath.join(ghosttyAgentShellDir(profileDir), "zsh");
  const fishDataDir = NodePath.join(ghosttyAgentShellDir(profileDir), "fish");
  const existingDataDirs = baseEnv.XDG_DATA_DIRS?.trim() || "/usr/local/share:/usr/share";
  const alreadyWrappedZdotdir = baseEnv.ZDOTDIR === zshDir;
  const hadOrigZdotdir = alreadyWrappedZdotdir
    ? baseEnv.AGENT_NATIVE_HAD_ORIG_ZDOTDIR === "1"
    : typeof baseEnv.ZDOTDIR === "string" && baseEnv.ZDOTDIR.length > 0;
  const origZdotdir = alreadyWrappedZdotdir
    ? (baseEnv.AGENT_NATIVE_ORIG_ZDOTDIR ?? "")
    : hadOrigZdotdir
      ? (baseEnv.ZDOTDIR ?? "")
      : "";
  const dataDirsList = existingDataDirs.split(":").filter(Boolean);
  const nextDataDirs = dataDirsList.includes(fishDataDir)
    ? existingDataDirs
    : `${fishDataDir}:${existingDataDirs}`;

  return {
    ZDOTDIR: zshDir,
    AGENT_NATIVE_HAD_ORIG_ZDOTDIR: hadOrigZdotdir ? "1" : "0",
    AGENT_NATIVE_ORIG_ZDOTDIR: origZdotdir,
    XDG_DATA_DIRS: nextDataDirs,
    AGENT_NATIVE_GHOSTTY_PROFILE: profileDir,
    AGENT_NATIVE_GHOSTTY_AGENT_HELPER: ghosttyAgentHelperPath(profileDir),
    AGENT_NATIVE_DESKTOP_SCHEME: resolveGhosttyDesktopScheme(baseEnv, options?.desktopScheme),
  };
}

function buildAgentWrapperScript(): string {
  const pinnedRuntime = shellSingleQuote(process.execPath);
  return [
    "#!/bin/sh",
    "set -eu",
    "resolve_runtime() {",
    "  for candidate in \\",
    '    "${AGENT_NATIVE_NODE_BIN:-}" \\',
    `    ${pinnedRuntime} \\`,
    '    "$(command -v node 2>/dev/null || true)" \\',
    '    "/opt/homebrew/bin/node" \\',
    '    "/usr/local/bin/node" \\',
    '    "/Applications/Agent Native.app/Contents/MacOS/Agent Native"',
    "  do",
    '    if [ -n "$candidate" ] && [ -f "$candidate" ] && [ -x "$candidate" ]; then',
    '      printf "%s\\n" "$candidate"',
    "      return 0",
    "    fi",
    "  done",
    "  return 1",
    "}",
    "runtime=$(resolve_runtime) || {",
    '  printf "%s\\n" "Agent Native Ghostty helper could not find a Node or Electron runtime." >&2',
    "  exit 1",
    "}",
    'script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)',
    "export ELECTRON_RUN_AS_NODE=1",
    'exec "$runtime" "$script_dir/an-ghostty-agent.cjs" "$@"',
    "",
  ].join("\n");
}

function buildAgentRuntimeScript(): string {
  return `"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const childProcess = require("node:child_process");
const readline = require("node:readline");

const TTL_MS = ${GHOSTTY_DRAFT_TTL_MS};
const MAX_REQUEST_CHARS = ${MAX_GHOSTTY_REQUEST_CHARS};
const MAX_ERROR_CHARS = ${MAX_GHOSTTY_SELECTED_ERROR_CHARS};
const MAX_CWD_CHARS = 512;
const MAX_SELECTION_BYTES = 64 * 1024;
const MAX_PENDING_DRAFTS = ${MAX_GHOSTTY_PENDING_DRAFTS};
const ALLOWED_SCHEME = /^(?:t3code(?:-dev)?|agent-native-proof)$/;

const OSC_RE = /\\u001b\\][^\\u0007\\u001b]*(?:\\u0007|\\u001b\\\\)/g;
const CSI_RE = /\\u001b\\[[0-?]*[ -/]*[@-~]/g;
const ESC_RE = /\\u001b[@-Z\\\\-_]/g;
const HIDDEN_RE = /[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F-\\u009F\\u00AD\\u034F\\u061C\\u115F\\u1160\\u17B4\\u17B5\\u180B-\\u180F\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u206F\\u3164\\uFE00-\\uFE0D\\uFEFF\\uFFA0\\uFFF0-\\uFFFB\\u{1BCA0}-\\u{1BCA3}\\u{1D173}-\\u{1D17A}\\u{E0000}-\\u{E0FFF}]/gu;

const PRIVATE_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\\s\\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const AUTH_HEADER_RE = /(\\bAuthorization\\s*:\\s*(?:Bearer|Basic|Token)\\s+)([^\\s'"\`]+)/gi;
const COOKIE_HEADER_RE = /(\\b(?:Cookie|Set-Cookie)\\s*:\\s*)([^\\r\\n]+)/gi;
const URL_CRED_RE = /([a-z][a-z0-9+.-]*:\\/\\/[^/\\s:@]+:)([^/\\s@]+)(@)/gi;
const PROVIDER_TOKEN_RE = /\\b(?:sk-ant-[A-Za-z0-9_-]{16,}|sk-(?:proj|live|test|svcacct)-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{24,}|(?:pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|npm_[A-Za-z0-9]{20,}|pypi-[A-Za-z0-9_-]{20,}|eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,})\\b/g;
const ENV_SECRET_RE = /(\\b[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|APIKEY|PRIVATE_KEY|ACCESS_KEY|AUTH_KEY|CLIENT_SECRET|DATABASE_URL|CONNECTION_STRING|COOKIE)\\s*[=:]\\s*)(['"]?)([^\\s'"\`,;]{6,})(\\2)/gi;
const CLI_SECRET_RE = /((?:--(?:token|api-key|apikey|password|passwd|secret|auth)|-p)\\s*(?:=|\\s)\\s*)(['"]?)([^\\s'"\`]{6,})(\\2)/gi;

function redact(raw) {
  let redactedCount = 0;
  let text = String(raw || "")
    .replace(OSC_RE, "")
    .replace(CSI_RE, "")
    .replace(ESC_RE, "")
    .replace(/\\r\\n?|[\\u2028\\u2029]/g, "\\n")
    .replace(HIDDEN_RE, "");
  text = text.replace(PRIVATE_KEY_RE, () => { redactedCount += 1; return "[REDACTED PRIVATE KEY]"; });
  text = text.replace(AUTH_HEADER_RE, (_m, p) => { redactedCount += 1; return p + "[REDACTED]"; });
  text = text.replace(COOKIE_HEADER_RE, (_m, p) => { redactedCount += 1; return p + "[REDACTED]"; });
  text = text.replace(URL_CRED_RE, (_m, p, _s, at) => { redactedCount += 1; return p + "[REDACTED]" + at; });
  text = text.replace(PROVIDER_TOKEN_RE, () => { redactedCount += 1; return "[REDACTED]"; });
  text = text.replace(ENV_SECRET_RE, (full, p, q, v, cq) => {
    if (v === "[REDACTED]") return full;
    redactedCount += 1;
    return p + q + "[REDACTED]" + cq;
  });
  text = text.replace(CLI_SECRET_RE, (full, p, q, v, cq) => {
    if (v === "[REDACTED]") return full;
    redactedCount += 1;
    return p + q + "[REDACTED]" + cq;
  });
  return { text: text.trim(), redactedCount };
}

function parseArgs(argv) {
  const out = {
    mode: argv[0] || "",
    cwd: process.cwd(),
    initialRequest: "",
    selectionFile: "",
    exitCode: null,
  };
  for (let i = 1; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = argv[i + 1];
    if (flag === "--stdin") out.initialRequest = fs.readFileSync(0, "utf8");
    else if (flag === "--selection-file" && next !== undefined) { out.selectionFile = next; i += 1; }
    else if (flag === "--exit-code" && next !== undefined) {
      const parsed = Number(next);
      if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 255) out.exitCode = parsed;
      i += 1;
    }
  }
  return out;
}

function isAllowedTempFile(filePath) {
  if (!filePath || path.basename(filePath) !== "selection.txt") return false;
  try {
    const dir = path.dirname(filePath);
    return /^[a-zA-Z0-9_-]{22}$/.test(path.basename(dir)) &&
      !fs.lstatSync(dir).isSymbolicLink() &&
      fs.realpathSync(path.dirname(dir)) === fs.realpathSync(os.tmpdir());
  } catch {
    return false;
  }
}

function readOptInSelectionFile(filePath) {
  if (!isAllowedTempFile(filePath)) return null;
  let fd;
  try {
    const stat = fs.lstatSync(filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) return null;
    if (typeof process.getuid === "function" && stat.uid !== process.getuid()) return null;
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
    fd = fs.openSync(filePath, flags);
    const fdStat = fs.fstatSync(fd);
    if (!fdStat.isFile() || fdStat.uid !== process.getuid() || fdStat.nlink !== 1) return null;
    const toRead = Math.min(fdStat.size, MAX_SELECTION_BYTES);
    const buf = Buffer.alloc(toRead);
    const bytesRead = toRead > 0 ? fs.readSync(fd, buf, 0, toRead, 0) : 0;
    return buf.toString("utf8", 0, bytesRead);
  } catch {
    return null;
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
    if (fd !== undefined) {
      try { fs.unlinkSync(filePath); fs.rmdirSync(path.dirname(filePath)); } catch {}
    }
  }
}

function openTtyStreams() {
  if (process.env.AGENT_NATIVE_GHOSTTY_TEST_STDIO === "1") {
    return { input: process.stdin, output: process.stdout, close: () => {} };
  }
  const input = new (require("node:tty").ReadStream)(fs.openSync("/dev/tty", "r"));
  return { input, output: process.stdout, close: () => input.destroy() };
}

function writeDraft(profileDir, payload) {
  const draftsDir = path.join(profileDir, "drafts");
  fs.mkdirSync(draftsDir, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(draftsDir).isDirectory()) throw new Error("Invalid draft folder.");
  const now = Date.now();
  try {
    const entries = fs.readdirSync(draftsDir)
      .filter((name) => name.endsWith(".json"))
      .map((name) => {
        const full = path.join(draftsDir, name);
        try {
          const st = fs.lstatSync(full);
          if (st.isSymbolicLink() || !st.isFile()) return null;
          if (now - st.mtimeMs > TTL_MS) {
            fs.rmSync(full, { force: true });
            return null;
          }
          return { full, mtimeMs: st.mtimeMs };
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => a.mtimeMs - b.mtimeMs);
    while (entries.length >= MAX_PENDING_DRAFTS) {
      const oldest = entries.shift();
      if (oldest) { try { fs.rmSync(oldest.full, { force: true }); } catch {} }
    }
  } catch {}

  const draftId = crypto.randomBytes(16).toString("hex");
  const record = {
    version: 1,
    draftId,
    mode: payload.mode,
    reviewed: true,
    autoSend: false,
    autoRun: false,
    createdAt: now,
    expiresAt: now + TTL_MS,
    cwd: payload.cwd,
    request: payload.request,
    selectedError: payload.selectedError,
    exitCode: payload.exitCode,
    redactedCount: payload.redactedCount,
  };
  const target = path.join(draftsDir, draftId + ".json");
  const temp = path.join(draftsDir, "." + draftId + "." + process.pid + ".tmp");
  fs.writeFileSync(temp, JSON.stringify(record) + "\\n", { mode: 0o600 });
  fs.renameSync(temp, target);
  return draftId;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.mode !== "fix-this-error" && args.mode !== "natural-language-terminal") {
    process.stderr.write("Unsupported Ghostty agent mode.\\n");
    process.exit(1);
  }
  const profileDir = path.dirname(path.dirname(fs.realpathSync(__filename)));
  const tty = openTtyStreams();
  process.exitCode = 2;
  const rl = readline.createInterface({ input: tty.input, output: tty.output, terminal: false });
  const lineQueue = [];
  let closed = false;
  let waiter = null;
  rl.on("line", (line) => {
    if (waiter) {
      const resolve = waiter;
      waiter = null;
      resolve(line);
    } else {
      lineQueue.push(line);
    }
  });
  rl.on("close", () => {
    closed = true;
    if (waiter) {
      const resolve = waiter;
      waiter = null;
      resolve(null);
    }
  });
  const ask = (prompt) => {
    tty.output.write(prompt);
    if (lineQueue.length > 0) return Promise.resolve(lineQueue.shift());
    if (closed) return Promise.resolve(null);
    return new Promise((resolve) => {
      waiter = resolve;
    });
  };

  try {
    const home = fs.realpathSync(os.homedir());
    const cleanCwd = redact(args.cwd.startsWith(home + path.sep) ? "~" + args.cwd.slice(home.length) : args.cwd);
    const cwd = cleanCwd.text.replace(/\\s+/g, " ").trim().slice(0, MAX_CWD_CHARS);
    let redactedCount = cleanCwd.redactedCount;
    let request = "";
    let selectedError = null;
    const exitCode = args.exitCode;

    const command = args.mode === "natural-language-terminal";
    const out = (line) => tty.output.write("  " + line + "\\n");
    const accent = command ? "36" : "33";
    const label = command ? "Suggest commands" : "Fix errors";
    const context = cwd + (exitCode ? "  ·  Exit " + exitCode : "");
    tty.output.write("\\n");
    out("\\x1b[1;" + accent + "m" + label + "\\x1b[0m  " + context);
    if (command) {
      const initial = redact(args.initialRequest);
      const entered = initial.text ? initial : redact(await ask("  What would you like to do? "));
      request = entered.text.slice(0, MAX_REQUEST_CHARS);
      redactedCount += entered.redactedCount;
      if (!request) { out("Cancelled."); return; }
      out("");
      if (initial.redactedCount || initial.text.length > MAX_REQUEST_CHARS) out(request);
      out("\\x1b[36m│\\x1b[0m Ask for a macOS command and an explanation of its flags.");
    } else {
      const raw = readOptInSelectionFile(args.selectionFile);
      const clean = redact(raw);
      if (clean.text) {
        selectedError = clean.text.slice(0, MAX_ERROR_CHARS);
        redactedCount += clean.redactedCount;
        out("");
        for (const line of selectedError.split("\\n")) out("\\x1b[33m│\\x1b[0m " + line);
      } else {
        const note = redact(await ask("  Which error do you want to fix? "));
        request = note.text.slice(0, MAX_REQUEST_CHARS);
        redactedCount += note.redactedCount;
        if (!request) { out("Cancelled."); return; }
        out(request);
      }
    }
    if (redactedCount) out("Sensitive values hidden: " + redactedCount);
    out("");
    out("Nothing will be sent or run automatically.");
    const confirm = await ask("  \\x1b[1mOpen in Agent Native to review?\\x1b[0m [y/N] ");
    if (!confirm || !/^y(?:es)?$/i.test(confirm.trim())) {
      tty.output.write("Cancelled.\\n");
      return;
    }

    const draftId = writeDraft(profileDir, {
      mode: args.mode,
      cwd,
      request,
      selectedError,
      exitCode,
      redactedCount,
    });
    const rawScheme = (process.env.AGENT_NATIVE_DESKTOP_SCHEME || "t3code").trim().toLowerCase();
    const scheme = ALLOWED_SCHEME.test(rawScheme) ? rawScheme : "t3code";
    const deepLink = scheme + "://ghostty-draft?id=" + draftId;

    if (process.env.AGENT_NATIVE_GHOSTTY_SKIP_OPEN === "1") {
      if (process.env.AGENT_NATIVE_GHOSTTY_TEST_URL_OUT) {
        fs.writeFileSync(process.env.AGENT_NATIVE_GHOSTTY_TEST_URL_OUT, deepLink + "\\n", { mode: 0o600 });
      }
    } else {
      childProcess.execFileSync("/usr/bin/open", [deepLink], { stdio: "ignore", timeout: 10000 });
    }
    process.exitCode = 0;
    out("Review your message in Agent Native.");
  } finally {
    rl.close();
    tty.close();
  }
}

main().catch((err) => {
  process.stderr.write((err && err.message ? err.message : String(err)) + "\\n");
  process.exit(1);
});
`;
}

function buildZshEnvShim(): string {
  return [
    "# Managed by Agent Native Ghostty agent mods. Restores user ZDOTDIR immediately.",
    'typeset -g _an_ghostty_zsh_dir="${${(%):-%x}:A:h}"',
    'if [[ "${AGENT_NATIVE_HAD_ORIG_ZDOTDIR:-0}" == "1" && -n "${AGENT_NATIVE_ORIG_ZDOTDIR:-}" ]]; then',
    '  builtin export ZDOTDIR="$AGENT_NATIVE_ORIG_ZDOTDIR"',
    "else",
    "  builtin unset ZDOTDIR",
    "fi",
    "builtin unset AGENT_NATIVE_HAD_ORIG_ZDOTDIR AGENT_NATIVE_ORIG_ZDOTDIR",
    "",
    'typeset _an_user_zshenv="${ZDOTDIR:-$HOME}/.zshenv"',
    'if [[ -r "$_an_user_zshenv" && "${_an_user_zshenv:A}" != "${_an_ghostty_zsh_dir}/.zshenv" ]]; then',
    '  builtin source "$_an_user_zshenv"',
    "fi",
    "builtin unset _an_user_zshenv",
    "",
    'if [[ -o interactive && -r "${_an_ghostty_zsh_dir}/agent-native-ghostty.zsh" ]]; then',
    "  _an_ghostty_agent_bootstrap() {",
    "    precmd_functions=(${precmd_functions:#_an_ghostty_agent_bootstrap})",
    '    builtin source "${_an_ghostty_zsh_dir}/agent-native-ghostty.zsh"',
    "    builtin unfunction _an_ghostty_agent_bootstrap 2>/dev/null || true",
    "  }",
    "  precmd_functions+=(_an_ghostty_agent_bootstrap)",
    "fi",
    "",
  ].join("\n");
}

function buildZshWidgetsScript(nlEnabled: boolean, fixEnabled: boolean): string {
  const lines: string[] = ["# Managed by Agent Native Ghostty agent mods."];

  if (nlEnabled) {
    lines.push(
      "",
      "_an_ghostty_nl_widget() {",
      '  local helper="${AGENT_NATIVE_GHOSTTY_AGENT_HELPER:-}"',
      '  [[ -n "$helper" && -x "$helper" ]] || return 0',
      "  zle -I",
      '  if builtin printf "%s" "$BUFFER" | "$helper" natural-language-terminal --stdin > /dev/tty 2>&1; then',
      '    BUFFER=""',
      "    CURSOR=0",
      "  fi",
      "  zle reset-prompt",
      "}",
      "zle -N _an_ghostty_nl_widget",
      `bindkey -M emacs $'\\e[${GHOSTTY_CSI_NATURAL_LANGUAGE}' _an_ghostty_nl_widget`,
      `bindkey -M viins $'\\e[${GHOSTTY_CSI_NATURAL_LANGUAGE}' _an_ghostty_nl_widget`,
      `bindkey -M vicmd $'\\e[${GHOSTTY_CSI_NATURAL_LANGUAGE}' _an_ghostty_nl_widget`,
    );
  }

  if (fixEnabled) {
    lines.push(
      "",
      "_an_ghostty_fix_error_widget() {",
      "  local last_status=$?",
      '  local helper="${AGENT_NATIVE_GHOSTTY_AGENT_HELPER:-}"',
      '  [[ -n "$helper" && -x "$helper" ]] || return 0',
      '  local pasted="" ch=""',
      "  while read -r -k 1 -t 0.12 ch; do",
      '    pasted+="$ch"',
      "    [[ \"$pasted\" == *$'\\e[201~' ]] && break",
      "    (( ${#pasted} >= 1024 )) && break",
      "  done",
      "  pasted=\"${pasted#$'\\e[200~'}\"",
      "  pasted=\"${pasted%$'\\e[201~'}\"",
      '  pasted="${pasted#"${pasted%%[![:space:]]*}"}"',
      '  pasted="${pasted%"${pasted##*[![:space:]]}"}"',
      '  if (( ${#pasted} >= 2 )) && { [[ "$pasted" == \\\'*\\\' ]] || [[ "$pasted" == \\"*\\" ]]; }; then',
      '    pasted="${pasted:1:-1}"',
      "  fi",
      "  local -a extra_args=()",
      '  if [[ -n "$pasted" && -f "$pasted" && ! -L "$pasted" ]]; then',
      '    extra_args+=(--selection-file "$pasted")',
      "  fi",
      "  if (( last_status > 0 && last_status <= 255 )); then",
      '    extra_args+=(--exit-code "$last_status")',
      "  fi",
      "  zle -I",
      '  "$helper" fix-this-error "${extra_args[@]}" < /dev/tty > /dev/tty 2>&1',
      "  zle reset-prompt",
      "}",
      "zle -N _an_ghostty_fix_error_widget",
      `bindkey -M emacs $'\\e[${GHOSTTY_CSI_FIX_ERROR}' _an_ghostty_fix_error_widget`,
      `bindkey -M viins $'\\e[${GHOSTTY_CSI_FIX_ERROR}' _an_ghostty_fix_error_widget`,
      `bindkey -M vicmd $'\\e[${GHOSTTY_CSI_FIX_ERROR}' _an_ghostty_fix_error_widget`,
    );
  }

  lines.push("");
  return lines.join("\n");
}

function buildFishVendorConfScript(nlEnabled: boolean, fixEnabled: boolean): string {
  const lines: string[] = [
    "# Managed by Agent Native Ghostty agent mods.",
    "if status is-interactive",
  ];

  if (nlEnabled) {
    lines.push(
      "  function _an_ghostty_nl_widget",
      '    set -l helper "$AGENT_NATIVE_GHOSTTY_AGENT_HELPER"',
      '    test -n "$helper"; and test -x "$helper"; or return',
      '    commandline | "$helper" natural-language-terminal --stdin > /dev/tty 2>&1',
      '    and commandline -r ""',
      "    commandline -f repaint",
      "  end",
      `  bind \\e\\[${GHOSTTY_CSI_NATURAL_LANGUAGE} _an_ghostty_nl_widget`,
      `  bind -M insert \\e\\[${GHOSTTY_CSI_NATURAL_LANGUAGE} _an_ghostty_nl_widget 2>/dev/null; or true`,
    );
  }

  if (fixEnabled) {
    lines.push(
      "  function _an_ghostty_fix_error_widget",
      "    set -l last_status $status",
      '    set -l helper "$AGENT_NATIVE_GHOSTTY_AGENT_HELPER"',
      '    test -n "$helper"; and test -x "$helper"; or return',
      "    set -l extra_args",
      "    if test $last_status -gt 0; and test $last_status -le 255",
      "      set extra_args $extra_args --exit-code $last_status",
      "    end",
      '    "$helper" fix-this-error $extra_args < /dev/tty > /dev/tty 2>&1',
      "    commandline -f repaint",
      "  end",
      `  bind \\e\\[${GHOSTTY_CSI_FIX_ERROR} _an_ghostty_fix_error_widget`,
      `  bind -M insert \\e\\[${GHOSTTY_CSI_FIX_ERROR} _an_ghostty_fix_error_widget 2>/dev/null; or true`,
    );
  }

  lines.push("end", "");
  return lines.join("\n");
}

function buildBashHookScript(nlEnabled: boolean, fixEnabled: boolean): string {
  const lines: string[] = [
    "# Managed by Agent Native Ghostty agent mods (source from ~/.bashrc if using Bash).",
  ];

  if (nlEnabled) {
    lines.push(
      "_an_ghostty_nl_bash() {",
      '  [ -n "${AGENT_NATIVE_GHOSTTY_AGENT_HELPER:-}" ] && [ -x "$AGENT_NATIVE_GHOSTTY_AGENT_HELPER" ] || return 0',
      '  builtin printf "%s" "$READLINE_LINE" | "$AGENT_NATIVE_GHOSTTY_AGENT_HELPER" natural-language-terminal --stdin > /dev/tty 2>&1 && READLINE_LINE=""',
      "}",
      `bind -x '"\\e[${GHOSTTY_CSI_NATURAL_LANGUAGE}":_an_ghostty_nl_bash' 2>/dev/null || true`,
    );
  }

  if (fixEnabled) {
    lines.push(
      "_an_ghostty_fix_bash() {",
      '  [ -n "${AGENT_NATIVE_GHOSTTY_AGENT_HELPER:-}" ] && [ -x "$AGENT_NATIVE_GHOSTTY_AGENT_HELPER" ] || return 0',
      '  "$AGENT_NATIVE_GHOSTTY_AGENT_HELPER" fix-this-error < /dev/tty > /dev/tty 2>&1',
      "}",
      `bind -x '"\\e[${GHOSTTY_CSI_FIX_ERROR}":_an_ghostty_fix_bash' 2>/dev/null || true`,
    );
  }

  lines.push("");
  return lines.join("\n");
}

async function writeFileIfChanged(filePath: string, content: string, mode = 0o600): Promise<void> {
  await NodeFSP.mkdir(NodePath.dirname(filePath), { recursive: true, mode: 0o700 });
  const existing = await NodeFSP.readFile(filePath, "utf8").catch(() => null);
  if (existing === content) {
    await NodeFSP.chmod(filePath, mode).catch(() => {});
    return;
  }
  const tempPath = `${filePath}.${NodeCrypto.randomBytes(6).toString("hex")}.tmp`;
  await NodeFSP.writeFile(tempPath, content, { mode });
  try {
    await NodeFSP.rename(tempPath, filePath);
  } catch (error) {
    await NodeFSP.rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

async function ensureRealDirectory(dirPath: string): Promise<"dir" | "missing"> {
  try {
    const stat = await NodeFSP.lstat(dirPath);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error(`Expected real directory at ${dirPath}.`);
    }
    return "dir";
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") return "missing";
    throw error;
  }
}

export async function sweepExpiredGhosttyDrafts(
  profileDir: string,
  nowMs: number = Date.now(),
): Promise<number> {
  const draftsDir = ghosttyAgentDraftsDir(profileDir);
  let state: "dir" | "missing";
  try {
    state = await ensureRealDirectory(draftsDir);
  } catch {
    return 0;
  }
  if (state === "missing") return 0;

  let removed = 0;
  const names = await NodeFSP.readdir(draftsDir).catch(() => [] as string[]);
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const fullPath = NodePath.join(draftsDir, name);
    try {
      const stat = await NodeFSP.lstat(fullPath);
      if (stat.isSymbolicLink() || !stat.isFile()) continue;
      let shouldRemove = stat.size > MAX_GHOSTTY_DRAFT_FILE_BYTES;
      if (!shouldRemove) {
        const raw = await NodeFSP.readFile(fullPath, "utf8");
        const parsed = JSON.parse(raw) as { expiresAt?: unknown; createdAt?: unknown };
        if (
          typeof parsed.expiresAt !== "number" ||
          typeof parsed.createdAt !== "number" ||
          nowMs > parsed.expiresAt ||
          nowMs - parsed.createdAt > GHOSTTY_DRAFT_TTL_MS ||
          parsed.createdAt > nowMs + 60_000
        ) {
          shouldRemove = true;
        }
      }
      if (shouldRemove) {
        await NodeFSP.rm(fullPath, { force: true });
        removed += 1;
      }
    } catch {
      await NodeFSP.rm(fullPath, { force: true }).catch(() => {});
      removed += 1;
    }
  }
  return removed;
}

export async function syncGhosttyAgentMods(
  profileDir: string,
  enabledMods: ReadonlySet<string>,
): Promise<void> {
  const nlEnabled = enabledMods.has("natural-language-terminal");
  const fixEnabled = enabledMods.has("fix-this-error");
  if (!nlEnabled && !fixEnabled) {
    await cleanupGhosttyAgentMods(profileDir);
    return;
  }
  assertSafeConfigPath(profileDir);

  const shellDir = ghosttyAgentShellDir(profileDir);
  await Promise.all([
    NodeFSP.mkdir(ghosttyAgentDraftsDir(profileDir), { recursive: true, mode: 0o700 }),
    writeFileIfChanged(ghosttyAgentHelperPath(profileDir), buildAgentWrapperScript(), 0o700),
    writeFileIfChanged(ghosttyAgentRuntimePath(profileDir), buildAgentRuntimeScript(), 0o600),
    writeFileIfChanged(NodePath.join(shellDir, "zsh", ".zshenv"), buildZshEnvShim(), 0o600),
    writeFileIfChanged(
      NodePath.join(shellDir, "zsh", "agent-native-ghostty.zsh"),
      buildZshWidgetsScript(nlEnabled, fixEnabled),
      0o600,
    ),
    writeFileIfChanged(
      NodePath.join(shellDir, "fish", "fish", "vendor_conf.d", "agent-native-ghostty.fish"),
      buildFishVendorConfScript(nlEnabled, fixEnabled),
      0o600,
    ),
    writeFileIfChanged(
      NodePath.join(shellDir, "bash", "agent-native-ghostty.bash"),
      buildBashHookScript(nlEnabled, fixEnabled),
      0o600,
    ),
  ]);
  await sweepExpiredGhosttyDrafts(profileDir);
}

export async function cleanupGhosttyAgentMods(profileDir: string): Promise<void> {
  await Promise.all([
    NodeFSP.rm(ghosttyAgentHelperPath(profileDir), { force: true }).catch(() => {}),
    NodeFSP.rm(ghosttyAgentRuntimePath(profileDir), { force: true }).catch(() => {}),
    NodeFSP.rm(ghosttyAgentShellDir(profileDir), { recursive: true, force: true }).catch(() => {}),
    NodeFSP.rm(ghosttyAgentDraftsDir(profileDir), { recursive: true, force: true }).catch(() => {}),
  ]);
}

export async function writeGhosttyDraftFile(
  profileDir: string,
  input: WriteGhosttyDraftInput,
): Promise<GhosttyDraftRecord> {
  if (input.reviewed !== true) {
    throw new Error("Ghostty drafts must be explicitly reviewed before staging.");
  }
  const draftId = input.draftId ?? NodeCrypto.randomBytes(16).toString("hex");
  if (!isValidGhosttyDraftId(draftId)) {
    throw new Error("Ghostty draft id must be a 32-character lowercase hex token.");
  }
  const nowMs = input.nowMs ?? Date.now();
  const cleanCwd = sanitizeGhosttyCwd(input.cwd);
  const cleanRequest = redactSensitiveTerminalText(input.request);
  const request = cleanRequest.text.slice(0, MAX_GHOSTTY_REQUEST_CHARS);
  const cleanError =
    input.selectedError === undefined || input.selectedError === null
      ? null
      : redactSensitiveTerminalText(input.selectedError);
  const selectedError =
    cleanError && cleanError.text.length > 0
      ? cleanError.text.slice(0, MAX_GHOSTTY_SELECTED_ERROR_CHARS)
      : null;
  if (!request && !selectedError) {
    throw new Error("Ghostty draft requires either a request or selected error context.");
  }

  const draftsDir = ghosttyAgentDraftsDir(profileDir);
  if ((await ensureRealDirectory(draftsDir)) === "missing") {
    await NodeFSP.mkdir(draftsDir, { recursive: true, mode: 0o700 });
  }
  await sweepExpiredGhosttyDrafts(profileDir, nowMs);

  const existing = (await NodeFSP.readdir(draftsDir).catch(() => [] as string[])).filter((name) =>
    name.endsWith(".json"),
  );
  if (existing.length >= MAX_GHOSTTY_PENDING_DRAFTS) {
    const dated = await Promise.all(
      existing.map(async (name) => {
        const full = NodePath.join(draftsDir, name);
        const stat = await NodeFSP.lstat(full).catch(() => null);
        return stat?.isFile() && !stat.isSymbolicLink() ? { full, mtimeMs: stat.mtimeMs } : null;
      }),
    );
    const ordered = dated
      .filter(
        (entry): entry is { readonly full: string; readonly mtimeMs: number } => entry !== null,
      )
      .sort((a, b) => a.mtimeMs - b.mtimeMs);
    const excess = ordered.length - MAX_GHOSTTY_PENDING_DRAFTS + 1;
    for (let i = 0; i < excess; i += 1) {
      const oldest = ordered[i];
      if (oldest) await NodeFSP.rm(oldest.full, { force: true }).catch(() => {});
    }
  }

  const record: GhosttyDraftRecord = {
    version: 1,
    draftId,
    mode: input.mode,
    reviewed: true,
    autoSend: false,
    autoRun: false,
    createdAt: nowMs,
    expiresAt: nowMs + GHOSTTY_DRAFT_TTL_MS,
    cwd: cleanCwd.text,
    request,
    selectedError,
    exitCode: normalizeGhosttyExitCode(input.exitCode),
    redactedCount:
      cleanCwd.redactedCount + cleanRequest.redactedCount + (cleanError?.redactedCount ?? 0),
  };

  const targetPath = NodePath.join(draftsDir, `${draftId}.json`);
  const tempPath = NodePath.join(
    draftsDir,
    `.${draftId}.${NodeCrypto.randomBytes(6).toString("hex")}.tmp`,
  );
  await NodeFSP.writeFile(tempPath, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  try {
    await NodeFSP.rename(tempPath, targetPath);
  } catch (error) {
    await NodeFSP.rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
  return record;
}

export async function consumeGhosttyDraft(
  profileDir: string,
  draftId: string,
  nowMs: number = Date.now(),
): Promise<GhosttyDraftConsumeResult> {
  if (!isValidGhosttyDraftId(draftId)) {
    return { ok: false, reason: "invalid-id" };
  }

  const draftsDir = ghosttyAgentDraftsDir(profileDir);
  let dirState: "dir" | "missing";
  try {
    dirState = await ensureRealDirectory(draftsDir);
  } catch {
    return { ok: false, reason: "invalid-payload" };
  }
  if (dirState === "missing") {
    return { ok: false, reason: "not-found" };
  }

  // Claim the file before reading so concurrent deliveries cannot both open a composer.
  const source = NodePath.join(draftsDir, draftId + ".json");
  const claimed = NodePath.join(draftsDir, "." + NodeCrypto.randomUUID() + ".json");
  try {
    await NodeFSP.rename(source, claimed);
  } catch (error) {
    return {
      ok: false,
      reason: (error as NodeJS.ErrnoException).code === "ENOENT" ? "not-found" : "invalid-payload",
    };
  }
  let rawText: string;
  try {
    await using handle = await NodeFSP.open(
      claimed,
      NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
    );
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MAX_GHOSTTY_DRAFT_FILE_BYTES) {
      return { ok: false, reason: "invalid-payload" };
    }
    rawText = await handle.readFile("utf8");
  } catch {
    return { ok: false, reason: "invalid-payload" };
  } finally {
    await NodeFSP.unlink(claimed).catch(() => {});
  }
  await sweepExpiredGhosttyDrafts(profileDir, nowMs).catch(() => {});

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, reason: "invalid-payload" };
  }

  const validated = parseAndValidateGhosttyDraftRecord(parsed, draftId, nowMs);
  if (!validated.ok) {
    return validated;
  }

  const { record } = validated;
  const prompt = formatGhosttyDraftPrompt({
    mode: record.mode,
    cwd: record.cwd,
    request: record.request,
    selectedError: record.selectedError,
    exitCode: record.exitCode,
    redactedCount: record.redactedCount,
  });

  const draft: ConsumedGhosttyDraft = {
    version: 1,
    draftId: record.draftId,
    mode: record.mode,
    prompt,
    cwd: record.cwd,
    request: record.request,
    selectedError: record.selectedError,
    exitCode: record.exitCode,
    redactedCount: record.redactedCount,
    createdAt: record.createdAt,
    autoSend: false,
    autoRun: false,
  };
  return { ok: true, draft };
}

export async function resolveGhosttyDraftDeepLink(
  rawUrl: string,
  profileDir: string,
  nowMs: number = Date.now(),
): Promise<GhosttyDraftConsumeResult | null> {
  const parsed = parseGhosttyDraftDeepLink(rawUrl);
  if (!parsed) return null;
  return consumeGhosttyDraft(profileDir, parsed.draftId, nowMs);
}
