type Finish = "aurora" | "sorbet" | "silk" | "ribbon";
type Stops = readonly [string, string, string, string];

// The shapes stay with the app. The rail can change the tint when neighbors
// would otherwise blend together. All stops sit behind dark type in both modes.
function paint(finish: Finish, [base, light, accent, edge]: Stops) {
  switch (finish) {
    case "aurora":
      return `radial-gradient(ellipse 45% 96% at 12% 119%, ${light}, transparent),
      radial-gradient(ellipse 45% 68% at 44% 110%, ${edge}, transparent),
      radial-gradient(ellipse 60% 115% at 93% 8%, ${accent}, transparent),
      linear-gradient(118deg, ${base}, ${accent})`;
    case "sorbet":
      return `radial-gradient(ellipse 52% 99% at 4% 105%, ${light}, transparent),
      radial-gradient(ellipse 49% 105% at 48% -9%, ${accent}, transparent),
      radial-gradient(ellipse 79% 145% at 112% 22%, ${edge}, transparent),
      linear-gradient(125deg, ${base}, ${accent})`;
    case "silk":
      return `radial-gradient(ellipse 40% 95% at 16% 9%, ${base}, transparent),
      radial-gradient(ellipse 80% 205% at 15% -116%, ${light} 50%, ${base} 63%, ${light} 73%, ${accent} 77%, transparent 93%),
      linear-gradient(120deg, ${light}, ${edge} 76%, ${base})`;
    case "ribbon":
      return `radial-gradient(ellipse 44% 84% at 0% 0%, ${base}, transparent),
      radial-gradient(ellipse 80% 167% at 0% -47%, ${base} 48%, ${light} 66%, ${base} 70%, transparent 83%),
      radial-gradient(ellipse 82% 160% at -6% -12%, ${base} 64%, ${light} 71%, transparent 71.4%),
      linear-gradient(116deg, ${base} 19%, ${accent} 57%, ${edge} 93%)`;
  }
}

function palette(family: string, color: string, day: Stops, night: Stops) {
  const tones: Record<string, string> = {
    iris: "purple",
    neutral: "blue",
    teal: "blue",
    peach: "coral",
    rose: "coral",
    lime: "green",
  };
  return { family, tone: tones[family] ?? family, color, day, night };
}

const themes = {
  iris: palette(
    "iris",
    "#240d3a",
    ["#e1caff", "#ffebff", "#a780ff", "#ff94c9"],
    ["#d8baff", "#fee2ff", "#9c75fa", "#ff74c3"],
  ),
  blue: palette(
    "blue",
    "#102046",
    ["#dbf6ff", "#93e7ff", "#958bff", "#e4ceff"],
    ["#9ad8ff", "#69e2ff", "#998cff", "#ca94ff"],
  ),
  rose: palette(
    "rose",
    "#370f27",
    ["#ffdfcd", "#ffed9d", "#ff83ab", "#9d9aff"],
    ["#ffc7ca", "#ffe789", "#ff7398", "#af94ff"],
  ),
  teal: palette(
    "teal",
    "#082c36",
    ["#bdfce6", "#74eff7", "#8bbaff", "#c9ffe8"],
    ["#88eccb", "#5be7e0", "#87aaff", "#9ef4eb"],
  ),
  purple: palette(
    "purple",
    "#21133b",
    ["#e4dbff", "#c9dbff", "#aaa3ff", "#fbb7fa"],
    ["#c0b5ff", "#98baff", "#9486ff", "#f19bff"],
  ),
  coral: palette(
    "coral",
    "#3c1428",
    ["#ffddd1", "#ffd484", "#ff939f", "#fee7b9"],
    ["#ffd5be", "#ffb880", "#ff809e", "#ffc4a9"],
  ),
  green: palette(
    "green",
    "#102d2c",
    ["#d5fabf", "#9bfaff", "#44e0c3", "#d2ff80"],
    ["#b7f9c5", "#58eadd", "#39cdbb", "#dfff74"],
  ),
  gold: palette(
    "gold",
    "#3b1c10",
    ["#ffe6aa", "#fff3c2", "#ffb95e", "#ff9981"],
    ["#ffd196", "#ffec86", "#ffab50", "#ff8871"],
  ),
  neutral: palette(
    "neutral",
    "#14263e",
    ["#eaf2ff", "#c0effe", "#bcb5fb", "#d0eefe"],
    ["#becee9", "#96deef", "#a49ae9", "#a4def4"],
  ),
  lime: palette(
    "lime",
    "#153220",
    ["#efffaf", "#f5fca5", "#37d5a3", "#79d7ff"],
    ["#cafa9b", "#f3ff73", "#28c195", "#60bdff"],
  ),
  peach: palette(
    "peach",
    "#3b101c",
    ["#ffedd1", "#ffd2a5", "#ff8a94", "#ffa2c5"],
    ["#ffdbb8", "#ffc686", "#ff7d91", "#ff94c0"],
  ),
};
type Palette = ReturnType<typeof palette>;
const finishes: Finish[] = ["aurora", "ribbon", "silk", "sorbet"];
const posters: Readonly<Record<string, Finish | undefined>> = {
  excalidraw: "sorbet",
  openpencil: "ribbon",
  drawio: "silk",
  ghostty: "aurora",
  hyperframes: "silk",
  photocraft: "aurora",
  figcraft: "ribbon",
};

function poster(finish: Finish, { family, tone, color, day, night }: Palette) {
  return {
    family,
    tone,
    finish,
    style: {
      color,
      "--promo-ink": color,
      "--promo-day": paint(finish, day),
      "--promo-night": paint(finish, night),
    },
  };
}
export type StorePalette = ReturnType<typeof poster>;

const artwork: Readonly<Record<string, Palette | undefined>> = {
  excalidraw: themes.rose,
  "mail-2": themes.blue,
  "content-2": themes.green,
  "calendar-2": themes.coral,
  "agent-inbox": themes.coral,
  "excalidraw-code": themes.coral,
  "zen-agent-split-view": themes.coral,
  "zen-tab-cleanup": themes.coral,
  t3: themes.purple,
  hyperframes: themes.coral,
  drawdb: themes.teal,
  lightcraft: themes.teal,
  gridcraft: themes.teal,
  figcraft: themes.teal,
  orca: themes.blue,
  "super-productivity": themes.green,
  mermaid: themes.green,
  soundcraft: themes.green,
  memos: themes.green,
  comfyui: themes.purple,
  univer: themes.green,
  opencode: themes.blue,
  svgedit: themes.blue,
  pdfcraft: themes.blue,
  "code-server": themes.blue,
  jsoncrack: themes.coral,
  vectorcraft: themes.coral,
  wordcraft: themes.coral,
  openclaw: themes.coral,
  dbeaver: themes.purple,
  filmcraft: themes.purple,
  notecraft: themes.purple,
  ghostty: themes.purple,
  plannotator: themes.blue,
  markmap: themes.blue,
  syncthing: themes.blue,
  stackedit: themes.gold,
  jspaint: themes.gold,
  effectcraft: themes.gold,
  "open-webui": themes.gold,
  zen: themes.coral,
  brave: themes.purple,
  zed: themes.blue,
  openpencil: themes.iris,
  drawio: themes.lime,
  opendesign: themes.neutral,
  presenton: themes.purple,
  openslide: themes.coral,
  opendaw: themes.neutral,
  "actual-budget": themes.purple,
  pireel: themes.purple,
  "chrome-devtools": themes.blue,
  storybook: themes.rose,
  musescore: themes.blue,
  helio: themes.purple,
  audacity: themes.purple,
  mixxx: themes.neutral,
  photocraft: themes.teal,
  "photocraft-darkroom": themes.teal,
  "simple-sidebar": themes.blue,
  "figcraft-classic": themes.blue,
  "browser-element-picker": themes.green,
  "photocraft-history": themes.green,
  "merge-review-draft-tray": themes.green,
  "opendesign-comments": themes.neutral,
  "presenton-comments": themes.purple,
  "openpencil-agent-mentions": themes.green,
  "zen-ask-my-tabs": themes.green,
  "zen-link-scrolling": themes.green,
  "zen-smart-history": themes.green,
  "zen-snooze-tabs": themes.purple,
  "zen-website-redesign": themes.purple,
  "brave-ask-my-tabs": themes.purple,
  "lapce-modal-editing": themes.gold,
  "codeedit-focused-defaults": themes.blue,
  "compositor-navigator": themes.purple,
  "rustyfiles-adaptive-layout": themes.coral,
};

function preferred(id: string) {
  const key = id.replace(":", "-");
  return (
    artwork[key] ??
    (key.startsWith("mail-") ? themes.blue : key.startsWith("calendar-") ? themes.coral : undefined)
  );
}

const alternatives = Object.values(themes);

// Reserve authored colors before filling gaps. A rail can scroll independently,
// so keep exact colors unique across rows, then separate similar hues locally.
export function storePalettes(ids: readonly string[], adjacent: readonly StorePalette[] = []) {
  const used = new Set(adjacent.map(({ family }) => family));
  const above = new Set(adjacent.map(({ tone }) => tone));
  let previous: Palette | undefined;
  const reserved = ids.map((id) => {
    const theme = preferred(id);
    previous =
      theme &&
      !used.has(theme.family) &&
      previous?.tone !== theme.tone &&
      (adjacent.length > 2 || !above.has(theme.tone))
        ? theme
        : undefined;
    if (previous) used.add(previous.family);
    return previous;
  });
  const result: StorePalette[] = [];
  for (const [i, id] of ids.entries()) {
    const key = id.replace(":", "-");
    let hash = 0;
    for (const char of key) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0;
    const last = result.at(-1);
    const available = alternatives.filter((option) => !used.has(option.family));
    const separated = (available.length ? available : alternatives).filter(
      (option) => option.tone !== last?.tone && option.tone !== reserved[i + 1]?.tone,
    );
    const distinct = separated.filter((option) => !above.has(option.tone));
    const choices = distinct.length ? distinct : separated.length ? separated : available;
    // Keep signature tints available for the illustrated Creative pair below Featured.
    const regular = choices.filter((option) => option !== themes.iris && option !== themes.lime);
    const pool = regular.length ? regular : choices;
    const choice = reserved[i] ?? pool[hash % pool.length]!;
    used.add(choice.family);
    const finish = posters[key] ?? finishes[hash % finishes.length]!;
    result.push(
      poster(
        finish === last?.finish && !posters[key] ? finishes[(hash + 1) % finishes.length]! : finish,
        choice,
      ),
    );
  }
  return result;
}
