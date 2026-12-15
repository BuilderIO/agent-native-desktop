// Also serialized into the standalone launcher. Keep this function self-contained.
export function macProviders(
  { homedir, username, shell }: { homedir: string; username: string; shell: string | null },
  options?: { path: string; hasAgy: boolean; hasCodexHome: boolean },
) {
  const environment = [
    { name: "HOME", value: homedir },
    { name: "USER", value: username },
    { name: "LOGNAME", value: username },
    { name: "SHELL", value: shell || "/bin/zsh" },
    ...(options ? [{ name: "PATH", value: options.path }] : []),
  ];
  return {
    codex: {
      driver: "codex",
      enabled: true,
      environment,
      config: options?.hasCodexHome === false ? {} : { homePath: homedir + "/.codex" },
    },
    claudeAgent: { driver: "claudeAgent", enabled: true, environment },
    ...(options?.hasAgy
      ? { antigravity: { driver: "antigravity", enabled: true, environment } }
      : {}),
  };
}
