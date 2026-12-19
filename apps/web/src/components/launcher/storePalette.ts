function palette(
  family: string,
  start: string,
  end: string,
  color: string,
  angle = 125,
  ink = color,
) {
  return {
    family,
    style: {
      backgroundImage: "linear-gradient(" + angle + "deg, " + start + ", " + end + ")",
      color,
      "--promo-ink": ink,
    },
  };
}

function dark(family: string, start: string, end: string, angle = 125, color = "#ffffff") {
  return palette(family, start, end, color, angle, start);
}

export type StorePalette = ReturnType<typeof palette>;

const themes = {
  sky: palette("blue", "#dbefff", "#8fbcff", "#092858"),
  jade: palette("green", "#c6f1e6", "#79d1b8", "#103b30"),
  apricot: palette("coral", "#ffe5cb", "#ffae9b", "#581b21", 120),
  violet: dark("purple", "#43267a", "#7955d4", 130),
  sunset: palette("coral", "#ffdfb5", "#ffaf94", "#4c251f", 135),
  aqua: palette("teal", "#c8efeb", "#94d9ed", "#0e3c56", 120),
  ocean: dark("blue", "#15356a", "#4077bb", 135),
  mint: palette("green", "#baf5df", "#6cd7c7", "#073c36"),
  orchid: dark("purple", "#412566", "#9655ca"),
  leaf: palette("green", "#ccf5bd", "#89deb0", "#123a2d"),
  royal: dark("blue", "#173672", "#3675b3"),
  coral: palette("coral", "#ffe7cf", "#ff9886", "#561b22"),
  indigo: dark("purple", "#28224c", "#5255a9"),
  ice: palette("blue", "#d4f5ff", "#7ac5fb", "#103354"),
  lime: palette("lime", "#f5faba", "#cfdf64", "#263000"),
  copper: dark("copper", "#532613", "#a04419", 135),
  honey: palette("gold", "#ffe9be", "#ffb15d", "#46250f"),
  sand: palette("coral", "#faf3dc", "#ffb299", "#55261e"),
  grape: dark("purple", "#302253", "#623998"),
  slate: dark("blue", "#1c304a", "#466c84"),
  seafoam: palette("green", "#d7f2ec", "#7ec9be", "#073834"),
  melon: palette("coral", "#ffe4d9", "#ff9d7a", "#541a0b"),
  graphite: dark("neutral", "#1b1d20", "#393e46"),
  purple: dark("purple", "#3c2278", "#7455e6"),
  charcoal: dark("neutral", "#161c20", "#2c3e44", 130, "#f3f7f8"),
  plum: dark("purple", "#17141f", "#3a2a4a", 130, "#fff1e6"),
  cobalt: dark("blue", "#172554", "#1d4ed8", 130),
  berry: dark("rose", "#9f1239", "#d22265", 130),
  midnight: dark("blue", "#121c6b", "#2338a8", 130),
  dusk: dark("purple", "#2b2f52", "#43497a", 130, "#f2f4ff"),
  iris: dark("purple", "#1c1452", "#382480", 130),
  smoke: dark("neutral", "#22252b", "#3e4450", 130),
  lavender: palette("purple", "#dedcff", "#aca5fa", "#242052"),
  lagoon: dark("teal", "#07303e", "#196e7d", 130),
  cloud: palette("blue", "#d5efff", "#85adff", "#122d5b"),
  pool: palette("green", "#bcf6e1", "#56c9c3", "#063842"),
  eucalyptus: palette("green", "#bff4e5", "#5cc7b2", "#08393a"),
  lilac: palette("purple", "#e7dcff", "#b394ff", "#29185c"),
  amethyst: dark("purple", "#322254", "#6c3a94"),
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
  themes.copper,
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
