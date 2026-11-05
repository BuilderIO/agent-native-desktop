// QA-only: validate a canonical profile and cache-only config before updater calls.
// Normal launches do no QA I/O; feeds, signatures and downgrade policy stay unchanged.
// Suppress automatic relaunch so a QA update cannot open the daily profile.
type QaUpdaterFs = {
  readFileSync(path: string, encoding: "utf8"): string;
  realpathSync(path: string): string;
};

type QaUpdaterTarget = {
  updateConfigPath: unknown;
  autoRunAppAfterInstall: unknown;
};

type QaUpdaterInput = {
  readonly argv: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly execPath: string;
  readonly userHome: string;
  readonly fs: QaUpdaterFs;
  readonly updater: QaUpdaterTarget;
  readonly isPackaged: boolean;
  readonly userDataPath: string | undefined;
  readonly qaConfigPath: string;
  readonly originalConfigPath: string;
};

export type QaUpdaterResult = { readonly applied: boolean };

const QA_FLAG = "--agent-native-proof-update";
const PROFILE_PREFIX = "--agent-native-proof-profile=";
const ROOT_PREFIX = "--agent-native-proof-root=";
const PROFILE_PATTERN = /^[a-z0-9-]{1,48}$/;

// Every rejection uses the same generic message so a malformed request cannot
// probe which precondition failed.
function refuse(): never {
  throw new Error("QA configuration is not valid for this launch");
}

function canonical(fs: QaUpdaterFs, target: string): void {
  try {
    if (fs.realpathSync(target) !== target) refuse();
  } catch {
    refuse();
  }
}

function parseSingle(argv: ReadonlyArray<string>, prefix: string): string {
  const matches = argv.filter((argument) => argument.startsWith(prefix));
  if (matches.length !== 1) refuse();
  const value = matches[0]!.slice(prefix.length);
  if (value.length === 0) refuse();
  return value;
}

export function configureQaUpdater(input: QaUpdaterInput): QaUpdaterResult {
  // Normal launches never read QA files or touch updater properties, even when
  // QA environment variables are present but the flag is absent.
  if (!input.argv.includes(QA_FLAG)) return { applied: false };

  const { env, argv, execPath, fs, updater } = input;

  const profile = parseSingle(argv, PROFILE_PREFIX);
  const argvRoot = parseSingle(argv, ROOT_PREFIX);
  if (argv.filter((argument) => argument === QA_FLAG).length !== 1) refuse();
  if (!PROFILE_PATTERN.test(profile)) refuse();

  // The boot loader must have validated isolation and published the profile.
  if (env.AGENT_NATIVE_ISOLATED !== "1") refuse();
  if (env.AGENT_NATIVE_QA_UPDATE_PROFILE !== profile) refuse();

  // Compare the canonical macOS QA layout without normalizing caller input.
  if (!input.userHome.startsWith("/") || input.userHome.endsWith("/")) refuse();
  const qaParent = `${input.userHome}/Applications/QA/update-${profile}`;
  if (argvRoot !== qaParent) refuse();

  const profileRoot = `${qaParent}/.agent-native-desktop-proof/${profile}`;
  if (env.AGENT_NATIVE_PROFILE_ROOT !== profileRoot) refuse();
  if (env.T3CODE_HOME !== `${profileRoot}/.t3-proof`) refuse();

  // The isolated QA app must actually run from the dedicated QA bundle and be a
  // packaged app whose userData directory is the isolated profile.
  const expectedBinary = `${qaParent}/Agent-Native.app/Contents/MacOS/Agent-Native`;
  if (execPath !== expectedBinary) refuse();
  canonical(fs, expectedBinary);
  if (input.isPackaged !== true) refuse();
  const expectedUserData = `${profileRoot}/Library/Application Support/agent-native-desktop`;
  if (input.userDataPath !== expectedUserData) refuse();
  canonical(fs, profileRoot);
  canonical(fs, expectedUserData);

  for (const required of [
    "--agent-native-background-proof",
    "--agent-native-proof-no-shortcut",
    "--use-mock-keychain",
  ])
    if (!argv.includes(required)) refuse();

  // An explicit operator opt-out must never be overridden by the QA path; both names count, ours first.
  const operatorSetting = env.AGENT_NATIVE_DISABLE_AUTO_UPDATE ?? env.T3CODE_DISABLE_AUTO_UPDATE;
  if (operatorSetting !== undefined && operatorSetting !== "0" && operatorSetting !== "false")
    refuse();

  // The QA config copy must be byte-for-byte the packaged original with exactly
  // one line changed: the isolated updater cache directory name.
  const qaConfigPath = input.qaConfigPath;
  if (qaConfigPath !== `${profileRoot}/app-update-qa.yml`) refuse();
  canonical(fs, qaConfigPath);
  const originalConfigPath = input.originalConfigPath;
  if (originalConfigPath !== `${qaParent}/Agent-Native.app/Contents/Resources/app-update.yml`)
    refuse();
  canonical(fs, originalConfigPath);

  let original: string;
  let copy: string;
  try {
    original = fs.readFileSync(originalConfigPath, "utf8");
    copy = fs.readFileSync(qaConfigPath, "utf8");
  } catch {
    refuse();
  }

  const linePattern = /^updaterCacheDirName: ([A-Za-z0-9._-]+)$/m;
  const match = original.match(linePattern);
  if (match === null || (original.match(/^updaterCacheDirName:.*$/gm)?.length ?? 0) !== 1) refuse();
  const originalLine = match[0];
  const expectedCopy = original.replace(
    originalLine,
    `updaterCacheDirName: agent-native-update-qa-${profile}`,
  );
  if (copy !== expectedCopy) refuse();

  try {
    updater.autoRunAppAfterInstall = false;
    if (updater.autoRunAppAfterInstall !== false) refuse();
    // The pinned updater exposes a setter only; reading it cannot confirm the path.
    updater.updateConfigPath = qaConfigPath;
  } catch {
    refuse();
  }

  return { applied: true };
}
