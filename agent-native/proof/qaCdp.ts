import * as NodePath from "node:path";

export interface QaCdpCommandLine {
  appendSwitch(name: string, value?: string): void;
  hasSwitch(name: string): boolean;
  getSwitchValue(name: string): string;
  removeSwitch(name: string): void;
}

export interface QaCdpInput {
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly isolated: boolean;
  readonly platform: string;
  readonly execPath: string;
  readonly realpathSync: (path: string) => string;
  readonly desktopSmoke?: boolean;
  readonly commandLine: QaCdpCommandLine;
}

const QA_CDP_FLAG = "--agent-native-qa-cdp";
const QA_CDP_ENV = "AGENT_NATIVE_QA_CDP";
const DEBUG_SWITCHES = [
  "remote-debugging-port",
  "remote-debugging-address",
  "remote-debugging-pipe",
  "remote-allow-origins",
] as const;
const QA_CDP_PORT = "9419";

function isApplicationsInstall(path: string): boolean {
  return path === "/Applications" || path.startsWith("/Applications/");
}

/** Scrubs caller-supplied Chromium debugging flags on every launch before optionally enabling QA CDP. */
export function configureQaCdp(input: QaCdpInput): { readonly enabled: boolean } {
  if (input.desktopSmoke) {
    const portArguments = input.argv.filter((argument) =>
      argument.startsWith("--remote-debugging-port"),
    );
    const unsupportedArguments = input.argv.filter((argument) =>
      ["--remote-debugging-address", "--remote-debugging-pipe", "--remote-allow-origins"].some(
        (name) => argument === name || argument.startsWith(`${name}=`),
      ),
    );
    if (
      !input.isolated ||
      input.argv.includes(QA_CDP_FLAG) ||
      input.env[QA_CDP_ENV] === "1" ||
      unsupportedArguments.length !== 0 ||
      portArguments.length !== 1 ||
      portArguments[0] !== "--remote-debugging-port=0" ||
      input.commandLine.getSwitchValue("remote-debugging-port") !== "0" ||
      !input.commandLine.hasSwitch("remote-debugging-port")
    )
      throw new Error("Invalid isolated desktop smoke debugging options");
    for (const name of [
      "remote-debugging-address",
      "remote-debugging-pipe",
      "remote-allow-origins",
    ] as const) {
      input.commandLine.removeSwitch(name);
      if (input.commandLine.hasSwitch(name))
        throw new Error("Could not disable caller-supplied Chromium debugging");
    }
    input.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
    return { enabled: true };
  }

  for (const name of DEBUG_SWITCHES) {
    input.commandLine.removeSwitch(name);
    if (input.commandLine.hasSwitch(name))
      throw new Error("Could not disable caller-supplied Chromium debugging");
  }

  const flagCount = input.argv.filter((argument) => argument === QA_CDP_FLAG).length;
  if (flagCount > 1 || input.argv.some((argument) => argument.startsWith(`${QA_CDP_FLAG}=`)))
    throw new Error("Invalid QA CDP opt-in");

  if (flagCount === 0 && input.env[QA_CDP_ENV] !== "1") return { enabled: false };
  if (input.isolated) throw new Error("QA CDP cannot be used with an isolated proof profile");
  if (input.platform !== "darwin") throw new Error("QA CDP is only available on macOS");

  const rawExecutable = NodePath.normalize(input.execPath);
  if (!NodePath.isAbsolute(rawExecutable) || isApplicationsInstall(rawExecutable))
    throw new Error("QA CDP is unavailable for the Applications install");

  let executable: string;
  try {
    executable = input.realpathSync(input.execPath);
  } catch {
    throw new Error("QA CDP cannot verify the application install path");
  }
  if (!executable.startsWith("/") || isApplicationsInstall(executable))
    throw new Error("QA CDP is unavailable for the Applications install");

  input.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
  input.commandLine.appendSwitch("remote-debugging-port", QA_CDP_PORT);
  return { enabled: true };
}
