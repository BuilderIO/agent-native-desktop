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
      sha256: "01891e852b5662cfa417f69bd22fdf44bc29e72e3bd6d2f2b6a99ed5dfb0c6d0",
    },
    {
      name: "002-branding.patch",
      sha256: "df9d069becf45e7a4eb9b6d79bc69fb41371034ece7b0ae09cd734784aaa172c",
    },
  ],
  // The only hosts the packaged client may reach, beyond its own origin. Telegram's web transport.
  network: ["wss://*.web.telegram.org", "https://*.web.telegram.org"],
} as const;

// Files in the upstream tree whose names mark sponsored content. Telegram's API terms require the
// ads they serve to stay visible, so no patch may touch them.
export const skylineProtectedPaths =
  /(^|\/)(Sponsored|BotAdPane|ReportAd|AboutAds|NewsFeedAd)|sponsored/i;
