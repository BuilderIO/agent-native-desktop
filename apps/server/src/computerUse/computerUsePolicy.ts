/**
 * What an agent may do through `computer_run`, decided before anything reaches the desktop.
 * Pure so the rules can be tested without a Mac: the service supplies the argv and what earlier
 * snapshots told it about each ref.
 */

export interface RefInfo {
  readonly role?: string | undefined;
  readonly name?: string | undefined;
}

export type ComputerUseVerdict =
  | { readonly action: "deny"; readonly reason: string }
  | {
      readonly action: "allow";
      /** Commands that read the screen or an app need the thread to be armed too. */
      readonly needsArm: boolean;
      readonly mutates: boolean;
      /** One line for the activity strip; never contains typed text. */
      readonly label: string;
      readonly app: string | null;
      /**
       * A question the user must answer first. `key` lets one answer cover a class of steps for
       * the rest of the arming, such as physical input.
       */
      readonly confirm?: { readonly key: string; readonly summary: string } | undefined;
    };

const VALUE_FLAGS = new Set([
  "--session",
  "--agent-id",
  "--trace",
  "--screenshot",
  "--wait-for",
  "-w",
  "--wait-for-gone",
  "--wait-timeout",
]);

/** The server owns session, tracing and file output; an agent choosing them would escape its lane. */
const SERVER_OWNED_FLAGS = ["--session", "--agent-id", "--trace", "--trace-strict", "--screenshot"];

const NEEDS_NO_ARM = new Set([
  "status",
  "permissions",
  "version",
  "skills",
  "list-displays",
  "help",
]);

const OBSERVE = new Set([
  "snapshot",
  "find",
  "get",
  "is",
  "screenshot",
  "wait",
  "list-windows",
  "list-displays",
  "list-apps",
  "list-surfaces",
  "list-notifications",
  "status",
  "permissions",
  "version",
  "skills",
  "help",
]);

const ACT = new Set([
  "click",
  "right-click",
  "type",
  "set-value",
  "clear",
  "focus",
  "select",
  "toggle",
  "check",
  "uncheck",
  "expand",
  "collapse",
  "scroll",
  "scroll-to",
  "press",
  "launch",
  "focus-window",
  "resize-window",
  "move-window",
  "minimize",
  "maximize",
  "restore",
  "open-system-surface",
  "clipboard-set",
  "dismiss-notification",
  "notification-action",
]);

/** These move the real pointer or hold keys, so they can land on whatever is under it. */
const PHYSICAL = new Set([
  "double-click",
  "triple-click",
  "hover",
  "drag",
  "mouse-move",
  "mouse-click",
  "mouse-down",
  "mouse-up",
  "mouse-wheel",
  "key-down",
  "key-up",
]);

const DENIED_COMMANDS: Readonly<Record<string, string>> = {
  sandbox: "Sandboxes are not available from this tool.",
  mcp: "The agent-desktop MCP server is not available; use computer_run.",
  session: "Sessions are managed by the app.",
  trace: "Tracing is managed by the app.",
  batch: "Run one command per computer_run call so each step can be checked.",
  "clipboard-get":
    "Reading the clipboard can expose something the user copied, such as a password.",
  "clipboard-clear": "Clearing the clipboard can destroy something the user copied.",
  "cursor-overlay": "The cursor overlay is managed by the app.",
  "dismiss-all-notifications": "Dismissing every notification is not available; dismiss one.",
};

/** Apps that hold credentials. Reading or driving them could leak secrets into a transcript. */
const CREDENTIAL_APP =
  /(1password|bitwarden|lastpass|dashlane|keepass|enpass|keychain access|^passwords$|proton pass|nordpass|authy|authenticator)/i;

const MESSAGING_APP =
  /(messages|mail|slack|discord|telegram|whatsapp|signal|teams|outlook|spark|superhuman|zoom|facetime|skype|messenger|imessage|gmail|notion mail|linear)/i;

const SECRET_FIELD_NAME =
  /(password|passcode|passphrase|2fa|one-time|verification code|security code|cvv|cvc|card number|credit card|secret|api key|token)/i;

const RISKY_LABEL =
  /\b(send|reply all|reply|forward|post|publish|submit|buy|purchase|pay|checkout|place order|order now|subscribe|delete|remove|erase|empty trash|discard|transfer|donate|sign out|log out|uninstall|reset|confirm|share|invite)\b/i;

const RISKY_PRESS = /^(cmd|command|ctrl|control|meta)\+(q|delete|backspace|return|enter)$/i;
const RISKY_PRESS_SHIFT = /^(cmd|command)\+shift\+(delete|backspace|q)$/i;

interface Parsed {
  readonly command: string | undefined;
  readonly positionals: ReadonlyArray<string>;
  readonly flags: ReadonlyMap<string, string | true>;
}

/** Flags that take a value; every other flag is a switch. */
const VALUE_FLAG_NAMES = new Set([
  ...VALUE_FLAGS,
  "--app",
  "--window-id",
  "--screen",
  "--root",
  "--surface",
  "--role",
  "--name",
  "--value",
  "--text",
  "--direction",
  "--amount",
  "--timeout",
  "--timeout-ms",
  "--element",
  "--predicate",
  "--event",
  "--property",
  "--xy",
  "--from",
  "--to",
  "--width",
  "--height",
  "--x",
  "--y",
  "--max-depth",
  "--depth",
  "--expected-app",
  "--expected-title",
  "--title",
  "--bundle-id",
  "--cdp",
]);

function parse(args: ReadonlyArray<string>): Parsed {
  const flags = new Map<string, string | true>();
  const positionals: string[] = [];
  let command: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]!;
    if (token.startsWith("-") && token.length > 1 && !/^-\d/.test(token)) {
      const eq = token.indexOf("=");
      if (eq > 0) {
        flags.set(token.slice(0, eq), token.slice(eq + 1));
      } else if (VALUE_FLAG_NAMES.has(token) && index + 1 < args.length) {
        flags.set(token, args[index + 1]!);
        index += 1;
      } else flags.set(token, true);
      continue;
    }
    if (command === undefined) command = token;
    else positionals.push(token);
  }
  return { command, positionals, flags };
}

function flagString(flags: ReadonlyMap<string, string | true>, name: string): string | undefined {
  const value = flags.get(name);
  return typeof value === "string" ? value : undefined;
}

function looksLikeCardNumber(text: string): boolean {
  const digits = text.replace(/[\s-]/g, "");
  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = Number(digits[i]);
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

const quoteName = (name: string | undefined) =>
  name === undefined || name === "" ? "an element" : `"${name.slice(0, 60)}"`;

export function classifyComputerUseCommand(input: {
  readonly args: ReadonlyArray<string>;
  readonly refs: ReadonlyMap<string, RefInfo>;
  /** The app the last observation or action concerned, when known. */
  readonly currentApp: string | null;
}): ComputerUseVerdict {
  const { command, positionals, flags } = parse(input.args);
  if (command === undefined)
    return { action: "deny", reason: "Pass an agent-desktop command, such as snapshot -i." };

  for (const flag of SERVER_OWNED_FLAGS) {
    if (flags.has(flag))
      return { action: "deny", reason: `${flag} is set by the app and cannot be passed.` };
  }
  const denied = DENIED_COMMANDS[command];
  if (denied !== undefined) return { action: "deny", reason: denied };
  if (command === "permissions" && (flags.has("--request") || flags.has("--guide")))
    return {
      action: "deny",
      reason: "Permissions are granted by the user in Agent-Native's setup, not by the agent.",
    };

  const targetApp = flagString(flags, "--app") ?? input.currentApp;
  const launchTarget = command === "launch" || command === "close-app" ? positionals[0] : undefined;
  const appForRules = launchTarget ?? targetApp;
  if (appForRules !== null && appForRules !== undefined && CREDENTIAL_APP.test(appForRules))
    return {
      action: "deny",
      reason: `${appForRules} holds passwords and other secrets, so computer use does not touch it. Ask the user to do this step themselves.`,
    };

  const headed = flags.has("--headed");
  const refTokens = [
    ...positionals,
    ...[...flags.values()].filter((v): v is string => typeof v === "string"),
  ].filter((token) => token.startsWith("@"));
  const ref = refTokens[0];
  const refInfo = ref === undefined ? undefined : input.refs.get(ref);
  const app = appForRules ?? null;

  if (OBSERVE.has(command)) {
    return {
      action: "allow",
      needsArm: !NEEDS_NO_ARM.has(command),
      mutates: false,
      label: command === "screenshot" ? "Looked at the screen" : `Read ${app ?? "the screen"}`,
      app,
      ...(headed
        ? { confirm: { key: "headed", summary: "Use your real mouse and keyboard" } }
        : {}),
    };
  }

  if (PHYSICAL.has(command)) {
    return {
      action: "allow",
      needsArm: true,
      mutates: true,
      label: `Used the mouse in ${app ?? "an app"}`,
      app,
      confirm: { key: "headed", summary: "Use your real mouse and keyboard" },
    };
  }

  if (command === "close-app") {
    return {
      action: "allow",
      needsArm: true,
      mutates: true,
      label: `Quit ${app ?? "an app"}`,
      app,
      confirm: { key: `close:${app ?? ""}`, summary: `Quit ${app ?? "an app"}` },
    };
  }

  if (!ACT.has(command))
    return {
      action: "deny",
      reason: `Unknown or unsupported command "${command.slice(0, 40)}". Run skills get desktop for the list.`,
    };

  if (command === "type" || command === "set-value") {
    if (
      refInfo !== undefined &&
      ((refInfo.role !== undefined && /secure|password/i.test(refInfo.role)) ||
        (refInfo.name !== undefined && SECRET_FIELD_NAME.test(refInfo.name)))
    )
      return {
        action: "deny",
        reason:
          "That field looks like a password or security code. Computer use never types those; ask the user to enter it.",
      };
    const typed = positionals.filter((token) => !token.startsWith("@")).join(" ");
    if (looksLikeCardNumber(typed))
      return {
        action: "deny",
        reason: "That looks like a payment card number. Computer use never types those.",
      };
  }

  let confirm: { key: string; summary: string } | undefined;
  if (headed) confirm = { key: "headed", summary: "Use your real mouse and keyboard" };

  if ((command === "click" || command === "right-click") && refInfo?.name !== undefined) {
    if (RISKY_LABEL.test(refInfo.name))
      confirm = {
        key: `click:${ref}`,
        summary: `Click ${quoteName(refInfo.name)}${app ? ` in ${app}` : ""}`,
      };
  }

  if (command === "press") {
    const combo = (positionals[0] ?? "").toLowerCase();
    const bare = combo === "return" || combo === "enter";
    if (
      RISKY_PRESS.test(combo) ||
      RISKY_PRESS_SHIFT.test(combo) ||
      (bare && app !== null && MESSAGING_APP.test(app))
    )
      confirm = {
        key: `press:${combo}:${app ?? ""}`,
        summary: `Press ${positionals[0] ?? "a key"}${app ? ` in ${app}` : ""}`,
      };
  }

  return {
    action: "allow",
    needsArm: true,
    mutates: true,
    label:
      command === "launch"
        ? `Opened ${launchTarget ?? "an app"}`
        : command === "type" || command === "set-value"
          ? `Typed into ${app ?? "an app"}`
          : command === "click" || command === "right-click"
            ? `Clicked ${quoteName(refInfo?.name)}${app ? ` in ${app}` : ""}`
            : `${command} in ${app ?? "an app"}`,
    app,
    confirm,
  };
}

/** Refs and names from a snapshot or find result, so a later `click @ref` can be judged by what it is. */
export function collectRefs(output: unknown, into: Map<string, RefInfo>): void {
  const stack: unknown[] = [output];
  let visited = 0;
  while (stack.length > 0 && visited < 20_000) {
    const node = stack.pop();
    visited += 1;
    if (Array.isArray(node)) {
      for (const child of node) stack.push(child);
      continue;
    }
    if (typeof node !== "object" || node === null) continue;
    const record = node as Record<string, unknown>;
    const refId = record.ref_id ?? record.ref;
    if (typeof refId === "string" && refId.startsWith("@")) {
      into.set(refId, {
        ...(typeof record.role === "string" ? { role: record.role } : {}),
        ...(typeof record.name === "string" ? { name: record.name } : {}),
      });
    }
    for (const value of Object.values(record)) {
      if (typeof value === "object" && value !== null) stack.push(value);
    }
  }
}
