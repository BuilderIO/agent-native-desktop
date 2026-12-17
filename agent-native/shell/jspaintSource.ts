// JS Paint (MIT) runs as plain static files. Release CI packs the pinned upstream commit into
// a web zip; the Store pins that published archive exactly and installs it like any package.
export const jspaintSource = {
  id: "jspaint",
  upstream: "https://github.com/1j01/jspaint",
  version: "1.1.0",
  revision: "bd7ae78e33405b1b0632a9c6e6aeb5afc96575fa",
  // The files the page loads. Tests, tooling and the desktop wrapper stay out of the package.
  files: [
    "index.html",
    "about.html",
    "privacy.html",
    "favicon.ico",
    "manifest.webmanifest",
    "LICENSE.txt",
    "audio",
    "help",
    "images",
    "lib",
    "localization",
    "src",
    "styles",
  ],
} as const;

export interface JspaintRelease {
  readonly version: string;
  readonly url: string;
  readonly sha256: string;
}

// Unset until release CI's archive is published. Until then JS Paint opens its website.
export const jspaintRelease: JspaintRelease | undefined = undefined;
