import { fallbackAppIconKey } from "./appIconKeys";
// Original miniatures drawn on a 44-point grid. Catalog keys select local artwork,
// never a URL or markup supplied by a connected workspace.
const colors = {
  ocean: ["78eaff", "2381ee", "27359e", "96ffed"],
  mint: ["80f6ce", "0db298", "07566b", "d0ff86"],
  plum: ["e4acff", "985af1", "462287", "ffd2fb"],
  coral: ["ffaf87", "ff5266", "9d174b", "fff090"],
  dusk: ["acbaff", "5961cb", "26244e", "a9f9ff"],
  sun: ["ffe580", "ff9a21", "d34626", "fff7ad"],
  berry: ["ffb0e2", "e939a4", "812590", "ffdca8"],
  pine: ["c6f988", "59be48", "057565", "fff7a2"],
  lagoon: ["90f3ff", "15b5d7", "164aa5", "fff496"],
  ink: ["869ec5", "354e7e", "151d41", "6cffdd"],
} as const;

const designs = new Map<string, readonly [keyof typeof colors, string]>([
  [
    "radar",
    [
      "mint",
      '<circle cx="22" cy="22" r="13" fill="none" stroke="white" stroke-width="2.5"/><path fill="url(#pop)" d="M22 22 22 9A13 13 0 0 1 35 22Z"/><path d="M22 22 32 12" stroke="white" stroke-linecap="round" stroke-width="3"/><circle cx="22" cy="22" r="4"/><circle cx="14" cy="26" r="2.3" fill="url(#pop)"/>',
    ],
  ],
  [
    "world",
    [
      "ocean",
      '<circle cx="22" cy="22" r="14"/><path fill="url(#deep)" d="m12 14 6-4 8 1-1 4-5 1-1 4-4 1-3-3zm4 9 5-2 7 4-4 6-4 3-1-6zm12-6 5-1 2 7-5-1z"/><path d="M6 26Q1 39 27 26T35 10" fill="none" stroke="url(#pop)" stroke-width="2.4"/>',
    ],
  ],
  [
    "map",
    [
      "pine",
      '<path d="M8 14 17 10 27 14 36 10V30L27 34 17 30 8 34Z"/><path fill="url(#pop)" d="M17 10 27 14V34L17 30Z"/><path fill="#ff5762" fill-rule="evenodd" d="M23 27Q16 19 16 15A7 7 0 1 1 30 15Q30 19 23 27 M20 15a3 3 0 1 0 6 0 3 3 0 1 0-6 0"/>',
    ],
  ],
  [
    "school",
    [
      "plum",
      '<path fill="url(#pop)" d="M13 22v7q9 7 18 0v-7l-9 4z"/><path d="m5 17 17-8 17 8-17 7z"/><path d="M36 18v10" stroke="white" stroke-width="2.5"/><circle cx="36" cy="29" r="2.3"/>',
    ],
  ],
  [
    "gauge",
    [
      "sun",
      '<path d="M9 30a14 14 0 1 1 26 0" fill="none" stroke="white" stroke-width="4" stroke-linecap="round"/><path d="m19 23 12-7-6 12a4 4 0 1 1-6-5" fill="#92352b"/>',
    ],
  ],
  [
    "send",
    [
      "lagoon",
      '<path d="M6 21 37 7 29 36 20 27 15 32 14 25Z"/><path fill="url(#deep)" d="M14 25 33 11 19 27 15 32Z"/>',
    ],
  ],
  [
    "article",
    [
      "dusk",
      '<rect x="10" y="8" width="24" height="28" rx="4"/><path fill="url(#deep)" d="M14 13h16v3H14zm0 6h7v7h-7zm10 0h6v2h-6zm0 5h6v2h-6zm-10 5h16v2H14z"/>',
    ],
  ],
  [
    "filter",
    [
      "berry",
      '<path d="M7 10h30l-7 9H14Z"/><path fill="url(#pop)" d="M15 22h14l-5 6v5l-5 3v-8Z"/>',
    ],
  ],
  [
    "activity",
    [
      "coral",
      '<path d="M6 23h8l4-12 7 22 4-12h8" fill="none" stroke="white" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"/>',
    ],
  ],
  [
    "history",
    [
      "ocean",
      '<path d="M11 16a13 13 0 1 1 0 13" stroke="white" stroke-width="3.5" fill="none"/><path d="M6 9 17 18H6Z"/><path d="M23 14v9l6 4" fill="none" stroke="url(#pop)" stroke-width="3.5" stroke-linecap="round"/>',
    ],
  ],
  [
    "git-pull-request",
    [
      "plum",
      '<path d="M13 13v17m10-17h4q5 0 5 5v12" stroke="white" fill="none" stroke-width="3.5"/><path d="m19 13 7-6v12z"/><circle cx="13" cy="13" r="4"/><circle cx="13" cy="31" r="4"/><circle cx="32" cy="31" r="4" fill="url(#pop)"/>',
    ],
  ],
  [
    "receipt",
    [
      "mint",
      '<path d="M11 7 15 10 19 7 23 10 27 7 30 10 33 7v30l-4-3-4 3-4-3-4 3-3-3-3 3z"/><path stroke="#08876c" stroke-width="2.6" d="M15 16h14m-14 6h9m2 0h3m-14 6h14"/>',
    ],
  ],
  [
    "heartbeat",
    [
      "coral",
      '<path d="M22 36C-10 15 16 1 22 14 29 1 54 15 22 36Z"/><path d="M8 22h9l3-5 4 10 3-5h9" stroke="url(#deep)" stroke-width="2.6" fill="none"/>',
    ],
  ],
  [
    "signature",
    [
      "berry",
      '<path d="M8 30q11-22 9-9t6 4q-2 8 12 4" fill="none" stroke="white" stroke-width="3" stroke-linecap="round"/><path fill="url(#pop)" d="m22 21 2-6 9-9 5 5-10 9z"/>',
    ],
  ],
  [
    "trophy",
    [
      "sun",
      '<path d="M15 14H8q0 11 11 10m10-10h7q0 11-11 10" fill="none" stroke="white" stroke-width="3"/><path d="M13 9h18q0 16-7 18v4l6 2v2H14v-2l6-2v-4q-7-2-7-18Z"/><path fill="#f59321" d="m22 12 2 4 4 1-3 3 .5 4-3.5-2-4 2 1-4-3-3 4-1z"/>',
    ],
  ],
  [
    "flame",
    [
      "coral",
      '<path d="M21 6Q38 17 33 29C27 43 3 34 12 18q1 6 4 4Q23 15 21 6"/><path d="M23 21Q34 32 22 36Q13 33 23 21" fill="#ffb423"/>',
    ],
  ],
  [
    "phone-call",
    [
      "pine",
      '<path d="M8 11 14 8 19 16 15 20Q17 26 24 29L28 25 36 30 33 36Q11 34 8 11"/><path d="M23 9q11 1 12 12m-12-6q5 1 6 6" stroke="white" stroke-width="3" fill="none" stroke-linecap="round"/>',
    ],
  ],
  [
    "target-arrow",
    [
      "coral",
      '<circle cx="20" cy="24" r="13"/><circle cx="20" cy="24" r="8" fill="url(#deep)"/><circle cx="20" cy="24" r="4"/><path fill="url(#pop)" d="M19 25 29 12V8l6-4v6h5l-5 6h-4z"/>',
    ],
  ],
  [
    "compass",
    [
      "dusk",
      '<circle cx="22" cy="22" r="14"/><path fill="#fb506a" d="m31 11-5 14-8-6z"/><path fill="url(#deep)" d="m13 33 5-14 8 6z"/><circle cx="22" cy="22" r="2"/>',
    ],
  ],
  [
    "checklist",
    [
      "mint",
      '<rect x="10" y="10" width="24" height="26" rx="4"/><rect x="16" y="7" width="12" height="6" rx="3" fill="url(#pop)"/><path d="m15 23 5 5 9-10" fill="none" stroke="#c65620" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>',
    ],
  ],
  [
    "git-merge",
    [
      "plum",
      '<path d="M13 12v20m0-17q2 13 17 13" stroke="white" stroke-width="3.5" fill="none"/><circle cx="13" cy="12" r="5"/><circle cx="13" cy="32" r="4"/><circle cx="31" cy="28" r="5" fill="url(#pop)"/>',
    ],
  ],
  [
    "qrcode",
    [
      "ink",
      '<path fill-rule="evenodd" d="M9 9h11v11H9zm3 3v5h5v-5zm12-3h11v11H24zm3 3v5h5v-5zM9 24h11v11H9zm3 3v5h5v-5z"/><path fill="url(#pop)" d="M24 24h5v5h-5zm7 0h4v11h-6v-4h2zm-7 7h3v4h-3z"/>',
    ],
  ],
  [
    "arrows-exchange",
    [
      "lagoon",
      '<path d="M8 14h18V8l11 9-11 8v-5H8Z"/><path fill="url(#pop)" d="M36 30H18v6L7 27l8-6h6l-3 3h18Z"/>',
    ],
  ],
  [
    "refresh",
    [
      "ocean",
      '<path d="M8 20a14 14 0 0 1 24-8l4-4v12H24l5-5A10 10 0 0 0 12 20Z"/><path fill="url(#pop)" d="M36 24a14 14 0 0 1-24 8l-4 4V24h12l-5 5a10 10 0 0 0 17-5Z"/>',
    ],
  ],
  [
    "briefcase",
    [
      "sun",
      '<rect x="14" y="8" width="16" height="12" rx="3" fill="none" stroke="white" stroke-width="3"/><rect x="7" y="14" width="30" height="21" rx="4"/><path stroke="#dd8827" stroke-width="2" d="M7 23h30"/><rect x="19" y="20" width="6" height="7" rx="1" fill="url(#deep)"/>',
    ],
  ],
  [
    "wand",
    [
      "plum",
      '<path d="m7 33 16-16 5 5-16 16Z"/><path fill="url(#pop)" d="M30 4q1 8 9 9-8 1-9 9-1-8-9-9 8-1 9-9M13 7l2 5 5 2-5 2-2 5-2-5-5-2 5-2zm18 18 2 5 5 2-5 2-2 5-2-5-5-2 5-2z"/>',
    ],
  ],
  [
    "sitemap",
    [
      "dusk",
      '<path d="M22 13v16M9 29v-7h26v7" stroke="white" stroke-width="2.6" fill="none"/><rect x="15" y="7" width="14" height="10" rx="3"/><path fill="url(#pop)" d="M5 27h9v9H5zm13 0h8v9h-8zm12 0h9v9h-9z"/>',
    ],
  ],
  ["bolt", ["dusk", '<path d="M10 26 25 5h4l-4 13h10L18 39h-3l5-13Z" fill="url(#pop)"/>']],
  [
    "apps",
    [
      "ink",
      '<rect x="8" y="9" width="13" height="12" rx="4"/><rect x="23" y="23" width="13" height="12" rx="4"/><rect x="8" y="23" width="13" height="12" rx="4" fill="url(#pop)"/><path d="M29 9v11m-5-5h11" stroke="white" stroke-width="3" stroke-linecap="round"/>',
    ],
  ],
  [
    "trending-up",
    [
      "pine",
      '<path d="m7 31 11-12 6 5 11-12" fill="none" stroke="white" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/><path d="M23 9h14v14z"/>',
    ],
  ],
  [
    "rocket",
    [
      "dusk",
      '<path d="M13 22Q21 6 36 8q1 15-14 23zm-4 0 6-8 4 1-5 8zm12 8 7-5 2 4-8 6z"/><circle cx="27" cy="17" r="4" fill="url(#deep)"/><path fill="#ffce53" d="m12 25 7 7-12 5z"/>',
    ],
  ],
  [
    "book",
    [
      "ocean",
      '<path d="M7 11q8-2 14 3v21q-6-5-14-3Z M37 11q-8-2-14 3v21q6-5 14-3Z"/><path fill="#ff9c45" d="M27 9h6v14l-3-3-3 3Z"/>',
    ],
  ],
  [
    "lifebuoy",
    [
      "coral",
      '<circle cx="22" cy="22" r="11" stroke="white" stroke-width="8" fill="none"/><path d="m12 12 5 5m10 10 5 5m0-20-5 5M12 32l5-5" stroke="url(#deep)" stroke-width="6"/>',
    ],
  ],
  [
    "alert-triangle",
    [
      "sun",
      '<path d="M19 9q3-5 6 0l13 22q1 4-4 4H10q-5 0-4-4z"/><path stroke="url(#deep)" stroke-width="4" stroke-linecap="round" d="M22 16v7m0 6v.1"/>',
    ],
  ],
  [
    "layout-grid",
    [
      "berry",
      '<rect x="8" y="8" width="11" height="17" rx="3"/><rect x="22" y="19" width="14" height="17" rx="3"/><path fill="url(#pop)" d="M22 8h14v8H22zM8 28h11v8H8z"/>',
    ],
  ],
  [
    "chart-bar",
    [
      "ocean",
      '<rect x="8" y="23" width="7" height="12" rx="2" fill="url(#pop)"/><rect x="19" y="16" width="7" height="19" rx="2"/><rect x="30" y="8" width="7" height="27" rx="2" fill="#ffdc7f"/>',
    ],
  ],
  [
    "presentation",
    [
      "plum",
      '<rect x="8" y="10" width="28" height="21" rx="4" transform="rotate(-10 22 22)"/><path fill="url(#deep)" d="m11 27 6-10 7 5 4-5 6 6Z"/><circle cx="24" cy="15" r="3" fill="#ffaf42"/>',
    ],
  ],
]);

const tiles = new Map<string, string>();
function workspaceTile(key: string): string | undefined {
  const design = designs.get(key);
  if (!design) return undefined;
  const cached = tiles.get(key);
  if (cached) return cached;
  const [palette, symbol] = design;
  const [top, middle, bottom, accent] = colors[palette];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="132" height="132" viewBox="0 0 44 44">
    <defs>
      <linearGradient id="deep" x1=".25" x2=".72" y2="1"><stop stop-color="#${top}"/><stop offset=".48" stop-color="#${middle}"/><stop offset="1" stop-color="#${bottom}"/></linearGradient>
      <linearGradient id="pop" x2=".3" y2="1"><stop stop-color="white"/><stop offset="1" stop-color="#${accent}"/></linearGradient>
      <linearGradient id="rim" x2="0" y2="1"><stop stop-color="white" stop-opacity=".65"/><stop offset="1" stop-opacity=".14"/></linearGradient>
      <g id="art">${symbol}</g>
    </defs>
    <rect x=".5" y=".5" width="43" height="43" rx="11" fill="url(#deep)" stroke="url(#rim)"/>
    <use href="#art" y="1.6" fill="#${bottom}" opacity=".4"/>
    <use href="#art" fill="white"/>
  </svg>`;
  const uri = "data:image/svg+xml," + encodeURIComponent(svg);
  tiles.set(key, uri);
  return uri;
}

// Older catalogs may only have a placeholder glyph. Match individual words so
// any workspace can use these defaults without bundling its app directory.
const keywords = new Map([
  ["actions", "checklist"],
  ["adoption", "rocket"],
  ["atlas", "world"],
  ["cartographer", "map"],
  ["changelog", "history"],
  ["coach", "school"],
  ["community", "git-pull-request"],
  ["content", "article"],
  ["copilot", "target-arrow"],
  ["cpq", "receipt"],
  ["decks", "presentation"],
  ["dispatch", "apps"],
  ["docs", "book"],
  ["expansion", "trending-up"],
  ["fleet", "radar"],
  ["footprint", "sitemap"],
  ["frustration", "flame"],
  ["funnel", "filter"],
  ["gong", "phone-call"],
  ["health", "heartbeat"],
  ["leaderboard", "trophy"],
  ["onboarding", "compass"],
  ["overages", "alert-triangle"],
  ["projects", "layout-grid"],
  ["prospect", "bolt"],
  ["pulse", "activity"],
  ["qr", "qrcode"],
  ["relay", "arrows-exchange"],
  ["reminders", "git-merge"],
  ["reporting", "chart-bar"],
  ["retrospectives", "refresh"],
  ["sales", "briefcase"],
  ["scaffold", "wand"],
  ["scoring", "gauge"],
  ["sequencer", "bolt"],
  ["sequences", "send"],
  ["signature", "signature"],
  ["ticket", "lifebuoy"],
]);

export function connectedAppArtwork(icon: string | undefined, id: string) {
  if (icon && icon !== fallbackAppIconKey(id)) return workspaceTile(icon);
  for (const word of id.toLowerCase().split(/[-_.]+/)) {
    const key = word.endsWith("space") ? "layout-grid" : keywords.get(word);
    if (key) return workspaceTile(key);
  }
  return undefined;
}
