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
