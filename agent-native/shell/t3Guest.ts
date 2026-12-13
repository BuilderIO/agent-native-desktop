// The signed bundle identifies the optional guest by its full Package URL.
// The desktop brand check reviews this exact pin separately from host URLs.
const packageUrl = "pkg:github/pingdotgg/t3code@38bf07b48706076ac2138b0cb508312acc2feb15";
const pin = /^pkg:github\/([\w.-]+\/[\w.-]+)@([0-9a-f]{40})$/.exec(packageUrl);
if (!pin?.[1] || !pin[2]) throw new Error("Invalid launcher guest source or revision.");
const [, repository, revision] = pin;
const source = `https://github.com/${repository}`;
const version = "0.1.16-nightly.20261212.6106";

export const t3Guest = {
  source,
  revision,
  releases: `https://api.github.com/repos/${repository}/releases?per_page=10`,
  version,
  archive: `${source}/releases/download/v${version}/t3-${version}-darwin-arm64.tar.gz`,
  archiveHash: "25fcafa2901be445d1c2efa59d314ba90fee2696c258000a9e534c281083dba6",
  executableHash: "c0532e6d0cde76c545d8de978a315c93594b3060a64f28bb18fc637c2642340f",
  clientHash: "4ae2c9d21585ba2420f235a572edf686e1a9be56af3cf560e98b5437947b041f",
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
