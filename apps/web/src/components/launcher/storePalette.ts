function palette(family: string, start: string, end: string, color: string, angle = 125) {
  return {
    family,
    style: {
      backgroundImage: "linear-gradient(" + angle + "deg, " + start + ", " + end + ")",
      color,
      "--promo-ink": color,
    },
  };
}

export type StorePalette = ReturnType<typeof palette>;

const themes = {
  sky: palette("blue", "#dbefff", "#8fbcff", "#092858"),
  jade: palette("green", "#c6f1e6", "#79d1b8", "#103b30"),
  apricot: palette("coral", "#ffe5cb", "#ffae9b", "#581b21", 120),
  violet: palette("purple", "#e9e4ff", "#b4a3ff", "#30225b", 130),
  sunset: palette("coral", "#ffdfb5", "#ffaf94", "#4c251f", 135),
  aqua: palette("teal", "#c8efeb", "#94d9ed", "#0e3c56", 120),
  ocean: palette("blue", "#d7f4ff", "#91cbf7", "#123858", 130),
  mint: palette("green", "#baf5df", "#6cd7c7", "#073c36"),
  orchid: palette("purple", "#f7e2ff", "#d6abfb", "#452057", 130),
  leaf: palette("green", "#ccf5bd", "#89deb0", "#123a2d"),
  royal: palette("blue", "#dfedff", "#9cbaff", "#193467", 130),
  coral: palette("coral", "#ffe7cf", "#ff9886", "#561b22"),
  indigo: palette("purple", "#e3e9ff", "#b4bbfa", "#252961", 130),
  ice: palette("blue", "#d4f5ff", "#7ac5fb", "#103354"),
  lime: palette("lime", "#f5faba", "#cfdf64", "#263000"),
  peach: palette("peach", "#ffe7d9", "#ffb59f", "#542135", 130),
  honey: palette("gold", "#ffe9be", "#ffb15d", "#46250f"),
  sand: palette("coral", "#faf3dc", "#ffb299", "#55261e"),
  grape: palette("purple", "#f2e5ff", "#cdb2f6", "#392153", 130),
  slate: palette("blue", "#e3f1fb", "#b4d2ed", "#22364d", 130),
  seafoam: palette("green", "#d7f2ec", "#7ec9be", "#073834"),
  melon: palette("coral", "#ffe4d9", "#ff9d7a", "#541a0b"),
  graphite: palette("neutral", "#eef1f9", "#cdd5e6", "#263247", 130),
  purple: palette("purple", "#efe7ff", "#bfb0ff", "#35236a", 130),
  charcoal: palette("neutral", "#e5f2f5", "#c3d9e6", "#213849", 130),
  plum: palette("purple", "#f9e9fc", "#dab8e6", "#472248", 130),
  cobalt: palette("blue", "#e2edff", "#93baff", "#172b61", 130),
  berry: palette("rose", "#ffe0ed", "#ffaac3", "#591533", 130),
  midnight: palette("blue", "#e1eaff", "#a5bdff", "#162754", 130),
  dusk: palette("purple", "#edeaff", "#c0bfea", "#2e2957", 130),
  iris: palette("purple", "#eee8ff", "#b6a4ff", "#302161", 130),
  smoke: palette("neutral", "#f1f3fc", "#cdd0ea", "#252944", 130),
  lavender: palette("purple", "#dedcff", "#aca5fa", "#242052"),
  lagoon: palette("teal", "#d4f6fa", "#8cddd9", "#0d3c46", 130),
  cloud: palette("blue", "#d5efff", "#85adff", "#122d5b"),
  pool: palette("green", "#bcf6e1", "#56c9c3", "#063842"),
  eucalyptus: palette("green", "#bff4e5", "#5cc7b2", "#08393a"),
  lilac: palette("purple", "#e7dcff", "#b394ff", "#29185c"),
  amethyst: palette("purple", "#f1e1ff", "#c6a3f7", "#38205c", 130),
  amber: palette("gold", "#ffe3c4", "#ff9f5a", "#4a1f06"),
  azure: palette("blue", "#d3e6ff", "#6fa8ff", "#0f2a5c"),
  mauve: palette("purple", "#eadcff", "#c58cff", "#34135e"),
  clay: palette("coral", "#ffd9c4", "#f08a5d", "#4a1a08"),
};

const artwork: Readonly<Record<string, StorePalette | undefined>> = {
  "mail-2": themes.sky,
  "content-2": themes.jade,
  "calendar-2": themes.apricot,
  "agent-inbox": themes.apricot,
  "excalidraw-code": themes.apricot,
  "zen-agent-split-view": themes.apricot,
  "zen-tab-cleanup": themes.apricot,
  t3: themes.violet,
  hyperframes: themes.sunset,
  drawdb: themes.aqua,
  lightcraft: themes.aqua,
  gridcraft: themes.aqua,
  figcraft: themes.aqua,
  orca: themes.ocean,
  "super-productivity": themes.mint,
  mermaid: themes.mint,
  soundcraft: themes.mint,
  memos: themes.mint,
  comfyui: themes.orchid,
  univer: themes.leaf,
  opencode: themes.royal,
  svgedit: themes.royal,
  pdfcraft: themes.royal,
  "code-server": themes.royal,
  jsoncrack: themes.coral,
  vectorcraft: themes.coral,
  wordcraft: themes.coral,
  openclaw: themes.coral,
  dbeaver: themes.indigo,
  filmcraft: themes.indigo,
  notecraft: themes.indigo,
  ghostty: themes.indigo,
  plannotator: themes.ice,
  markmap: themes.ice,
  syncthing: themes.ice,
  stackedit: themes.honey,
  jspaint: themes.honey,
  effectcraft: themes.honey,
  "open-webui": themes.honey,
  zen: themes.sand,
  brave: themes.grape,
  zed: themes.slate,
  openpencil: themes.seafoam,
  opendesign: themes.graphite,
  presenton: themes.purple,
  openslide: themes.melon,
  opendaw: themes.charcoal,
  "actual-budget": themes.plum,
  pireel: themes.plum,
  "chrome-devtools": themes.cobalt,
  storybook: themes.berry,
  musescore: themes.midnight,
  helio: themes.dusk,
  audacity: themes.iris,
  mixxx: themes.smoke,
  photocraft: themes.lagoon,
  "photocraft-darkroom": themes.lagoon,
  "simple-sidebar": themes.cloud,
  "figcraft-classic": themes.cloud,
  "browser-element-picker": themes.pool,
  "photocraft-history": themes.pool,
  "merge-review-draft-tray": themes.pool,
  "opendesign-comments": themes.graphite,
  "presenton-comments": themes.purple,
  "openpencil-agent-mentions": themes.pool,
  "zen-ask-my-tabs": themes.eucalyptus,
  "zen-link-scrolling": themes.eucalyptus,
  "zen-smart-history": themes.eucalyptus,
  "zen-snooze-tabs": themes.lilac,
  "zen-website-redesign": themes.lilac,
  "brave-ask-my-tabs": themes.amethyst,
  "lapce-modal-editing": themes.amber,
  "codeedit-focused-defaults": themes.azure,
  "compositor-navigator": themes.mauve,
  "rustyfiles-adaptive-layout": themes.clay,
};

function preferred(id: string) {
  const key = id.replace(":", "-");
  return (
    artwork[key] ??
    (key.startsWith("mail-")
      ? themes.cloud
      : key.startsWith("calendar-")
        ? themes.apricot
        : undefined)
  );
}

const alternatives = [
  themes.honey,
  themes.ice,
  themes.lavender,
  themes.berry,
  themes.leaf,
  themes.charcoal,
  themes.coral,
  themes.lagoon,
  themes.lime,
  themes.peach,
];

// Reserve every authored color first so an unthemed card never takes its sibling's color.
// The entire Featured rail counts as one row, even when only one slide is visible.
export function storePalettes(ids: readonly string[], adjacent: readonly StorePalette[] = []) {
  const used = new Set(adjacent.map(({ family }) => family));
  const reserved = ids.map((id) => {
    const theme = preferred(id);
    if (!theme || used.has(theme.family)) return;
    used.add(theme.family);
    return theme;
  });
  return ids.map((id, i) => {
    const theme = reserved[i];
    if (theme) return theme;
    let hash = 0;
    for (const char of id) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0;
    const available = alternatives.filter((option) => !used.has(option.family));
    const options = available.length ? available : alternatives;
    const choice = options[hash % options.length]!;
    used.add(choice.family);
    return choice;
  });
}
