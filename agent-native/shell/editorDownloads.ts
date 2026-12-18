// Local builds use the upstream pins. The team release job binds both URLs and digests
// to this Desktop version's patched artifacts before compiling the host.
export const editorDownloads = {
  figcraft: {
    url: "https://github.com/storytold/figcraft/releases/download/v0.20.0/figcraft-web-0.20.0.zip",
    sha256: "cc35a8151ceaf5ebd8651069c8d02279d88e1f6d577175eddf48afd4b77577d8",
  },
  photocraft: {
    url: "https://github.com/storytold/photocraft/releases/download/v0.24.6/photocraft-web-0.24.6.zip",
    sha256: "70021a1f6c209a2aed6f408faa65baafe6c84981c2ad9200513ebeefaa9348d8",
  },
};
