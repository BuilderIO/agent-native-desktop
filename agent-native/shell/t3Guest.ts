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
