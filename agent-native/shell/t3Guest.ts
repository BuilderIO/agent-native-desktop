// The signed bundle identifies the optional guest by its full Package URL.
// The desktop brand check reviews this exact pin separately from host URLs.
const packageUrl = "pkg:github/pingdotgg/t3code@38bf07b48706076ac2138b0cb508312acc2feb15";
const pin = /^pkg:github\/([\w.-]+\/[\w.-]+)@([0-9a-f]{40})$/.exec(packageUrl);
if (!pin?.[1] || !pin[2]) throw new Error("Invalid launcher guest source or revision.");
const [, repository, revision] = pin;
const source = `https://github.com/${repository}`;
const version = "0.1.16";

export const t3Guest = {
  source,
  revision,
  releases: `https://api.github.com/repos/${repository}/releases?per_page=10`,
  version,
  archive: `${source}/releases/download/v${version}/t3-${version}-darwin-arm64.tar.gz`,
  archiveHash: "a9cb55a39c98e7d135e966edccc222a08c7ddba23c950e6730a3e045efd714b1",
  executableHash: "0daf69d8dc05b5a4043f266efda04259ba3e323a1ae1261d335d0f8b3d99903d",
  clientHash: "3a391f2ed19a3661b8813a950f12fe1d08369dd0c2876099ef37c080f7a25f75",
} as const;

export interface T3GuestRuntimePin {
  readonly version: string;
  readonly kind: "tarball" | "mac-desktop-zip";
  readonly archive: string;
  readonly archiveHash: string;
  readonly executable: "t3" | "bin.mjs";
  readonly executableHash: string;
  readonly clientHash: string;
}

// The catalog refresher updates the Apple silicon tarball independently.
const otherVersion = "0.1.16";
const clientHash = "3a391f2ed19a3661b8813a950f12fe1d08369dd0c2876099ef37c080f7a25f75";

const runtimePins: Readonly<Record<string, T3GuestRuntimePin>> = {
  "darwin-arm64": { ...t3Guest, kind: "tarball", executable: "t3" },
  // Upstream v0.1.16 publishes no darwin-x64 standalone tarball; extract its server
  // and darwin-x64 native modules from the signed x64 desktop release zip instead.
  "darwin-x64": {
    version: otherVersion,
    kind: "mac-desktop-zip",
    archive: `${source}/releases/download/v${otherVersion}/T3-Code-${otherVersion}-x64.zip`,
    archiveHash: "89256366c6cae8ca07fd84f17a773eac8f588032f4ec536a09a6acc8423b8a96",
    executable: "bin.mjs",
    executableHash: "1cbbfb27df34000f34d58b2670b430e571af0b07fda3323737c5383732a5c37e",
    clientHash,
  },
  "linux-x64": {
    version: otherVersion,
    kind: "tarball",
    archive: `${source}/releases/download/v${otherVersion}/t3-${otherVersion}-linux-x64.tar.gz`,
    archiveHash: "f1ba7ef3a640126cfdffd328e2ddbc3d634aa251189889f10b2242a481d413ca",
    executable: "t3",
    executableHash: "2b1bf68473172390ea36885fb73cb5ef1c93e1d5f8d6afcfc380ae607a1f3957",
    clientHash,
  },
  "linux-arm64": {
    version: otherVersion,
    kind: "tarball",
    archive: `${source}/releases/download/v${otherVersion}/t3-${otherVersion}-linux-arm64.tar.gz`,
    archiveHash: "44663d582c950774ef9fb1507349d96102dd3e71f5b728a88e20acf67b447c04",
    executable: "t3",
    executableHash: "acfd7f637684f316a714cf80da760d86228b0e8d4023eb2ed1b7635c27e6df7b",
    clientHash,
  },
};

export function t3GuestRuntime(platform: string, arch: string): T3GuestRuntimePin | undefined {
  return runtimePins[`${platform}-${arch}`];
}

export function supportsT3Guest(platform: string, arch: string): boolean {
  return t3GuestRuntime(platform, arch) !== undefined;
}

// Original artwork for the unofficial guest. Upstream reserves its mark (TRADEMARK.md).
export function guestIcon(mac = false) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="${mac ? "-8 -8 80 80" : "0 0 64 64"}">
  <defs>
    <linearGradient id="body" x2="0" y2="1">
      <stop stop-color="#353844"/><stop offset=".54" stop-color="#151720"/><stop offset="1" stop-color="#08090e"/>
    </linearGradient>
    <linearGradient id="rim" x2=".5" y2="1">
      <stop stop-color="#969aa6"/><stop offset=".5" stop-color="#414350"/><stop offset="1" stop-color="#656779"/>
    </linearGradient>
    <linearGradient id="metal" x2=".25" y2="1">
      <stop stop-color="#fff"/><stop offset=".55" stop-color="#f5f7ff"/><stop offset="1" stop-color="#b0b5ce"/>
    </linearGradient>
    <linearGradient id="slash" x2="0" y2="1">
      <stop stop-color="#8de7ff"/><stop offset=".6" stop-color="#699dff"/><stop offset="1" stop-color="#a183ff"/>
    </linearGradient>
  </defs>
  <rect x=".7" y=".7" width="62.6" height="62.6" rx="15" fill="url(#body)" stroke="url(#rim)" stroke-width="1.4"/>
  <path fill="url(#metal)" d="m7 30 14-12 4 5-11 9 11 9-4 5L7 34zm50 0L43 18l-4 5 11 9-11 9 4 5 14-12z"/>
  <path fill="url(#slash)" d="M34 13h7L30 51h-7z"/>
</svg>`;
}
