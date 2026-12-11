interface AppWindow {
  isDestroyed(): boolean;
  readonly webContents: {
    isLoadingMainFrame(): boolean;
    once(event: "did-finish-load", listener: () => void): unknown;
  };
}

// Menubar actions run with every window closed: the app lives on in the menubar, so a press creates the
// main window instead of failing because there is none to show.
export function openAppWindow<W extends AppWindow>(options: {
  readonly main: W | null;
  readonly reveal: boolean;
  readonly revealOrCreate: () => Promise<W>;
  readonly open: (main: W) => void;
  readonly report: (failure: unknown) => void;
}): void {
  const { main, reveal, revealOrCreate, open, report } = options;
  if (main && !main.isDestroyed()) {
    open(main);
    if (reveal) void revealOrCreate().catch(report);
    return;
  }
  if (!reveal) throw new Error("Desktop window unavailable");
  void revealOrCreate()
    .then((created) => {
      if (created.isDestroyed()) return;
      if (created.webContents.isLoadingMainFrame())
        created.webContents.once("did-finish-load", () => {
          if (!created.isDestroyed()) open(created);
        });
      else open(created);
    })
    .catch(report);
}
