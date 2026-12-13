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
