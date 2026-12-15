// Skyline is an unofficial Telegram client built from Telegram Web A (GPL-3.0). The pinned revision,
// patches and build recipe live in agent-native/mods/telegram.
export const skylineSource = {
  id: "skyline",
  name: "Skyline",
  upstream: "https://github.com/Ajaxy/telegram-tt",
  version: "13.0.6",
  revision: "37a8b9bbb9e62ca712076eb5a40799ebfd5405e9",
  license: "GPL-3.0",
  patches: [
    {
      name: "001-private-agents.patch",
      sha256: "302830e76d6fd48ebf7bd03dc0518f9c97ff1d3aaf7b77cec9e8a9a59859792e",
    },
    {
      name: "002-branding.patch",
      sha256: "4b0ce67f074a3d8fec21dff32c020f44e3d75934f02cd27adcd52d07e126c9e6",
    },
  ],
  // The only hosts the packaged client may reach, beyond its own origin. Telegram's web transport.
  network: ["wss://*.web.telegram.org", "https://*.web.telegram.org"],
} as const;

// Files in the upstream tree whose names mark sponsored content. Telegram's API terms require the
// ads they serve to stay visible, so no patch may touch them.
export const skylineProtectedPaths =
  /(^|\/)(Sponsored|BotAdPane|ReportAd|AboutAds|NewsFeedAd)|sponsored/i;
