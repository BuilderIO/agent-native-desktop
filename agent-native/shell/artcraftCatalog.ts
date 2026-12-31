import { editorDownloads as teamPins } from "./editorDownloads.ts";

export interface ArtcraftApp {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly alternative?: string;
  /** A setting the user can change in this app, for grounded chat suggestions. */
  readonly customizationHint?: string;
  readonly category: string;
  readonly source: string;
  /** Public editor only. A blank URL requires the packaged web build or a source link. */
  readonly url: string;
  readonly web?: {
    readonly version: string;
    readonly url: string;
    readonly sha256: string;
    /** This release exposes native appearance commands to its packaged web editor. */
    readonly matchTheme?: true;
    readonly teamOnly?: true;
  };
}

// Keep the publisher pins literal for refresh-upstream-catalog. Team builds
// override just the URL and digest, never the editor's compatibility version.
export const editorDownloads: Partial<
  Record<
    | "figcraft"
    | "photocraft"
    | "filmcraft"
    | "effectcraft"
    | "gridcraft"
    | "deckcraft"
    | "wordcraft"
    | "notecraft"
    | "mailcraft"
    | "lightcraft"
    | "designcraft"
    | "cadcraft"
    | "pdfcraft"
    | "texturecraft",
    Pick<NonNullable<ArtcraftApp["web"]>, "url" | "sha256">
  >
> = teamPins;

// Release pins are from the app publishers' GitHub release assets, including their SHA-256 digests.
export const artcraftCatalog: readonly ArtcraftApp[] = [
  {
    id: "figcraft",
    name: "FigCraft",
    alternative: "Figma",
    summary: "Design interfaces and interactive prototypes.",
    category: "Design",
    source: "https://github.com/storytold/figcraft",
    url: "",
    web: {
      version: "0.20.0",
      url: "https://github.com/storytold/figcraft/releases/download/v0.20.0/figcraft-web-0.20.0.zip",
      sha256: "cc35a8151ceaf5ebd8651069c8d02279d88e1f6d577175eddf48afd4b77577d8",
      ...editorDownloads.figcraft,
      matchTheme: true,
    },
  },
  {
    id: "photocraft",
    name: "PhotoCraft",
    alternative: "Adobe Photoshop",
    summary: "Edit photos and layered Photoshop (PSD) files.",
    category: "Photography",
    source: "https://github.com/storytold/photocraft",
    url: "",
    web: {
      version: "0.24.6",
      url: "https://github.com/storytold/photocraft/releases/download/v0.24.6/photocraft-web-0.24.6.zip",
      sha256: "70021a1f6c209a2aed6f408faa65baafe6c84981c2ad9200513ebeefaa9348d8",
      ...editorDownloads.photocraft,
    },
  },
  {
    id: "vectorcraft",
    name: "VectorCraft",
    alternative: "Adobe Illustrator",
    summary: "Draw vector illustrations and refine paths.",
    category: "Design",
    source: "https://github.com/storytold/vectorcraft",
    url: "",
    web: {
      version: "0.25.3",
      url: "https://github.com/storytold/vectorcraft/releases/download/v0.25.3/vectorcraft-web-0.25.3.zip",
      sha256: "5b51e4b63f54f1e624beba2a65ed7570eac5d14998849bddfdf9d2ca398e4e24",
      matchTheme: true,
    },
  },
  {
    id: "filmcraft",
    name: "FilmCraft",
    alternative: "Final Cut Pro",
    summary: "Cut video and adjust color and sound.",
    category: "Video",
    source: "https://github.com/storytold/filmcraft",
    url: "",
    web: {
      version: "0.21.1",
      url: "https://github.com/storytold/filmcraft/releases/download/v0.21.1/filmcraft-web-0.21.1.zip",
      sha256: "76ac2218397c3a1452dd3b9c7f434be1040820e9d4eff0d6c25f272276200854",
      ...editorDownloads.filmcraft,
      matchTheme: true,
    },
  },
  {
    id: "lightcraft",
    name: "LightCraft",
    alternative: "Adobe Lightroom",
    summary: "Develop raw photos and fine-tune color and light.",
    category: "Photography",
    source: "https://github.com/storytold/lightcraft",
    url: "",
    web: {
      version: "0.23.0",
      url: "https://github.com/storytold/lightcraft/releases/download/v0.23.0/lightcraft-web-0.23.0.zip",
      sha256: "faacfa9880e271130ddb2fa7f732a0fa5c9a10ce9cabe1b9aa8b193b4e60ed27",
      ...editorDownloads.lightcraft,
      matchTheme: true,
    },
  },
  {
    id: "pdfcraft",
    name: "PdfCraft",
    alternative: "Adobe Acrobat",
    summary: "Read, organize and protect PDFs.",
    category: "Documents",
    source: "https://github.com/storytold/pdfcraft",
    url: "",
    web: {
      version: "0.23.2",
      url: "https://github.com/storytold/pdfcraft/releases/download/v0.23.2/pdfcraft-web-0.23.2.zip",
      sha256: "b5e754838b000e4ad1633cfe9f73b268a3a1dc905ffcfbfdbadd530c9358dedb",
      ...editorDownloads.pdfcraft,
      matchTheme: true,
    },
  },
  {
    id: "effectcraft",
    name: "EffectCraft",
    alternative: "Adobe After Effects",
    summary: "Compose motion graphics and visual effects.",
    category: "Video",
    source: "https://github.com/storytold/effectcraft",
    url: "",
    web: {
      version: "0.26.0",
      url: "https://github.com/storytold/effectcraft/releases/download/v0.26.0/effectcraft-web-0.26.0.zip",
      sha256: "90a61a506926a33ea283c4949bbb3eb0856373e91dae989dd5ce2b213e663c9a",
      ...editorDownloads.effectcraft,
      matchTheme: true,
    },
  },
  {
    id: "designcraft",
    name: "DesignCraft",
    alternative: "Adobe InDesign",
    summary: "Lay out pages for print and publishing.",
    category: "Design",
    source: "https://github.com/storytold/designcraft",
    url: "",
    web: {
      version: "0.22.0",
      url: "https://github.com/storytold/designcraft/releases/download/v0.22.0/designcraft-web-0.22.0.zip",
      sha256: "8c7359147ee37299e06c3b3a1bac14bdae28abe1f69f6c0a05522358959ddaa9",
      ...editorDownloads.designcraft,
    },
  },
  {
    id: "wordcraft",
    name: "WordCraft",
    alternative: "Microsoft Word",
    summary: "Write and edit Microsoft Word (.docx) documents.",
    category: "Documents",
    source: "https://github.com/storytold/wordcraft",
    url: "",
    web: {
      version: "0.21.0",
      url: "https://github.com/storytold/wordcraft/releases/download/v0.21.0/wordcraft-web-0.21.0.zip",
      sha256: "56bb1f196094694004d5439115df44375d40f852d810f1506e2b443fa4451b3f",
      ...editorDownloads.wordcraft,
      matchTheme: true,
    },
  },
  {
    id: "soundcraft",
    name: "SoundCraft",
    alternative: "Adobe Audition",
    summary: "Record and edit audio tracks.",
    category: "Audio",
    source: "https://github.com/storytold/soundcraft",
    url: "",
    web: {
      version: "0.21.0",
      url: "https://github.com/storytold/soundcraft/releases/download/v0.21.0/soundcraft-web-0.21.0.zip",
      sha256: "ab702786b24d2fcfde729825b606500f7ff602bd5c41552599e052a82eadd4e7",
      matchTheme: true,
    },
  },
  {
    id: "deckcraft",
    name: "DeckCraft",
    alternative: "Microsoft PowerPoint",
    summary: "Build and edit PowerPoint (.pptx) presentations.",
    category: "Presentations",
    source: "https://github.com/storytold/deckcraft",
    url: "",
    web: {
      version: "0.20.0",
      url: "https://github.com/storytold/deckcraft/releases/download/v0.20.0/deckcraft-web-0.20.0.zip",
      sha256: "43df09982a8472b7abf3519b9018c049f3b5024e77f7983ed7fd9644860e0551",
      ...editorDownloads.deckcraft,
      matchTheme: true,
    },
  },
  {
    id: "cadcraft",
    name: "CADCraft",
    alternative: "AutoCAD",
    summary: "Draft technical drawings.",
    category: "Design",
    source: "https://github.com/storytold/cadcraft",
    url: "",
    web: {
      version: "0.21.0",
      url: "https://github.com/storytold/cadcraft/releases/download/v0.21.0/cadcraft-web-0.21.0.zip",
      sha256: "196dcb94489b088079790378ee331765d7abf4738da262563ceb08019b408ee3",
      matchTheme: true,
      ...editorDownloads.cadcraft,
    },
  },
  {
    id: "gridcraft",
    name: "GridCraft",
    alternative: "Microsoft Excel",
    summary: "Build Excel (.xlsx) spreadsheets with formulas.",
    category: "Spreadsheets",
    source: "https://github.com/storytold/gridcraft",
    url: "",
    web: {
      version: "0.20.0",
      url: "https://github.com/storytold/gridcraft/releases/download/v0.20.0/gridcraft-web-0.20.0.zip",
      sha256: "0ae1cc078775c692fcdb1f034367024d56f41cd143d9e47086f1b63796f07e4e",
      ...editorDownloads.gridcraft,
      teamOnly: true,
      matchTheme: true,
    },
  },
  {
    id: "texturecraft",
    name: "TextureCraft",
    alternative: "Substance Painter",
    summary: "Paint textures directly onto 3D models.",
    category: "3D",
    source: "https://github.com/storytold/texturecraft",
    url: "",
    web: {
      version: "0.7.3",
      url: "https://github.com/storytold/texturecraft/releases/download/v0.7.3/texturecraft-web-0.7.3.zip",
      sha256: "ea71c7c287b6677c04d00c2b74957206679dc54454273330f79855cc144280d0",
      ...editorDownloads.texturecraft,
    },
  },
  {
    id: "materialcraft",
    name: "MaterialCraft",
    alternative: "Substance Designer",
    summary: "Build procedural materials for 3D surfaces.",
    category: "3D",
    source: "https://github.com/storytold/materialcraft",
    url: "",
    web: {
      version: "0.5.0",
      url: "https://github.com/storytold/materialcraft/releases/download/v0.5.0/materialcraft-web-0.5.0.zip",
      sha256: "fe7f3c7295f7ab709702c5c8f23beee7b68eafdf06e73d55208fc29d7fa57120",
    },
  },
  {
    id: "solidcraft",
    name: "SolidCraft",
    alternative: "SolidWorks",
    summary: "Model 3D parts with parametric constraints.",
    category: "3D",
    source: "https://github.com/tangency-labs/solidcraft",
    url: "https://app.solidcraft.io/",
    web: {
      version: "0.62.0",
      url: "https://github.com/tangency-labs/solidcraft/releases/download/v0.62.0/solidcraft-web-0.62.0.zip",
      sha256: "7b001200cafa7a9c2b7227c6cbebaf0ca48876e858c1766d51d06ec6e7cdeb8e",
      matchTheme: true,
    },
  },
  {
    id: "notecraft",
    name: "NoteCraft",
    alternative: "Microsoft OneNote",
    summary: "Open and edit OneNote notebooks.",
    category: "Notes",
    source: "https://github.com/AlienTechSoftware/notecraft",
    url: "",
    web: {
      version: "0.0.42",
      url: "https://github.com/AlienTechSoftware/notecraft/releases/download/v0.0.42/notecraft-web-0.0.42.zip",
      sha256: "01cc0e1942ad316d429895eb758312b802e662c6144222674bbc6e2798d14d18",
      ...editorDownloads.notecraft,
    },
  },
  {
    id: "mailcraft",
    name: "MailCraft",
    alternative: "Microsoft Outlook",
    summary: "Manage email, calendars and contacts offline.",
    category: "Mail",
    source: "https://github.com/UCSLabs/mailcraft",
    url: "",
    web: {
      version: "0.19.0",
      url: "https://github.com/UCSLabs/mailcraft/releases/download/v0.19.0/mailcraft-web-0.19.0.tar.gz",
      sha256: "fe51834b234c370240a44e53896116898348558e6bc364ea36b85ef23a260cf1",
      ...editorDownloads.mailcraft,
    },
  },
  {
    id: "anicraft",
    name: "AniCraft",
    alternative: "Adobe Animate",
    summary: "Animate 2D vector artwork.",
    category: "Video",
    source: "https://github.com/storytold/anicraft",
    url: "",
  },
  {
    id: "fontcraft",
    name: "FontCraft",
    alternative: "Typeface",
    summary: "Browse, compare and organize fonts.",
    category: "Design",
    source: "https://github.com/storytold/fontcraft",
    url: "",
  },
  {
    id: "loopcraft",
    name: "LoopCraft",
    alternative: "Ableton Live",
    summary: "Sequence beats and arrange songs.",
    category: "Audio",
    source: "https://github.com/storytold/loopcraft",
    url: "",
  },
  {
    id: "stencilcraft",
    name: "StencilCraft",
    alternative: "Cricut Design Space",
    summary: "Design stencils and prepare cuts.",
    category: "Design",
    source: "https://github.com/storytold/stencilcraft",
    url: "",
  },
];
