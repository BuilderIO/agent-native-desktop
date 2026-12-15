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
      sha256: "7ce0364d2ef6f7006b170c3b23511232598d933ef05b5e48e647632cec870b38",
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

// Telegram requires each client to carry its own API identity. A build reads it only from these
// environment variables, so it never appears in arguments, files, logs or receipts.
export const skylineIdentityEnv = { id: "TELEGRAM_API_ID", hash: "TELEGRAM_API_HASH" } as const;

export function readSkylineIdentity(env: Readonly<Record<string, string | undefined>>) {
  const id = env[skylineIdentityEnv.id];
  const hash = env[skylineIdentityEnv.hash];
  return id && hash && /^[1-9][0-9]{0,9}$/.test(id) && /^[0-9a-f]{32}$/.test(hash)
    ? { id, hash }
    : undefined;
}

// The pinned download of the built client, from the release the publisher makes with its own API
// identity. It stays undefined until that release exists. While it is, Skyline is only a listing:
// there is nothing to install, open, edit or roll back to. It never joins `artcraftCatalog`, whose
// entries must be built from a repository named like the app. Skyline's upstream is not.
export interface SkylineRelease {
  readonly version: string;
  readonly url: string;
  readonly sha256: string;
}
export const skylineRelease: SkylineRelease | undefined = undefined;

// Any changed line that mentions these is refused, so a mod cannot hide or restyle the ads.
export const skylineProtectedText = /sponsored|BotAdPane|ReportAd|AboutAds|NewsFeedAd/i;

// The built client ships thousands of emoji images, more than the 10,000 files other packages may hold.
export const skylineMaxEntries = 20_000;

// Where the publisher uploads the built client. The Store pins its URL exactly, like the ArtCraft
// catalog does for its own repositories, but against this publisher instead of the upstream source.
export const skylinePublisher = "https://github.com/BuilderIO/agent-native-desktop";

export function skylineReleaseUrl(version: string) {
  return `${skylinePublisher}/releases/download/skyline-v${version}/skyline-web-${version}.zip`;
}

export function validSkylineRelease(release: SkylineRelease | undefined) {
  return (
    !!release &&
    release.version === skylineSource.version &&
    /^[0-9a-f]{64}$/.test(release.sha256) &&
    release.url === skylineReleaseUrl(release.version)
  );
}
