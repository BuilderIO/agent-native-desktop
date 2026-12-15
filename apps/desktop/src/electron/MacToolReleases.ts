import * as HostProcess from "@t3tools/shared/HostProcess";

export function isIntelMac() {
  return (
    HostProcess.Platform.defaultValue() === "darwin" &&
    HostProcess.Architecture.defaultValue() === "x64"
  );
}
export const intelMac = isIntelMac();

export const gitRelease = {
  title: "Git",
  entries: ["./bin/git", "./libexec/git-core/git-remote-http"],
  ...(intelMac
    ? {
        url: "https://github.com/desktop/dugite-native/releases/download/v2.56.1/dugite-native-v2.56.1-238326e-macOS-x64.tar.gz",
        bytes: 67_474_588,
        hash: "3fdb0c2f102fe0273d64b5d5fb77315c19f2b4648a154593723cb9ed98f2bc7d",
        executable: "9b6aaad173a3679ce187ff387aba596208bf2d2575b5ad3c9bbc8576dde2a43d",
        helperHash: "6a891b7dd5a09888aae3056189a82dd3eb4b53976e9b2e8e37df99ecce0b2837",
      }
    : {
        url: "https://github.com/desktop/dugite-native/releases/download/v2.56.1/dugite-native-v2.56.1-238326e-macOS-arm64.tar.gz",
        bytes: 63_505_330,
        hash: "a882ec6882416b57d212a22bac845ae27944f96cf73453a864f6a12c17863a79",
        executable: "af6e97b53f239d948114493c8585788dd2a1e32ddcf4191c55962b3c7e66f11f",
        helperHash: "3e9d306234422f98592c3ebde7e4e934f519b72e913c5220c1d920596508e0f3",
      }),
};
