// @effect-diagnostics globalDate:off globalTimers:off - Bounds the lifetime of a hidden Electron renderer outside any Effect fiber.

const POLL_MS = 10_000;
const START_MS = 3 * 60_000;
const MAX_MS = 15 * 60_000;
const QUIT_POLL_MS = 2_000;
const QUIT_START_MS = 30_000;
const QUIT_MAX_MS = 120_000;

type QuitNotes = { outcome: "ready" | "failed" | "none" | "timeout"; ms: number };

type Page = { close(): void; timer?: ReturnType<typeof setTimeout> };

/**
 * Notes are written by the note page itself, with the user's own model access, so a recording that
 * stops while its page is closed loads that page hidden until its first summary settles.
 */
export function createBackgroundNotePages(options: {
  noteOpen(id: string): boolean;
  open(id: string): { close(): void };
  panelStatus(id: string): Promise<string | undefined>;
  onError(error: unknown): void;
}) {
  const pages = new Map<string, Page>();
  let disposed = false;
  const close = (id: string, page: Page) => {
    clearTimeout(page.timer);
    if (pages.get(id) === page) pages.delete(id);
    page.close();
  };
  const poll = (id: string, page: Page, openedAt: number) => {
    page.timer = setTimeout(async () => {
      let status: string | undefined;
      try {
        status = await options.panelStatus(id);
      } catch (error) {
        options.onError(error);
      }
      if (pages.get(id) !== page) return;
      const elapsed = Date.now() - openedAt;
      if (
        status === "ready" ||
        status === "failed" ||
        (status === undefined && elapsed >= START_MS) ||
        elapsed >= MAX_MS
      )
        close(id, page);
      else poll(id, page, openedAt);
    }, POLL_MS);
  };
  const openPage = (id: string) => {
    let page: Page;
    try {
      page = options.open(id);
    } catch (error) {
      options.onError(error);
      return;
    }
    pages.set(id, page);
    poll(id, page, Date.now());
  };
  return {
    recordingStopped(id: string) {
      if (pages.has(id) || options.noteOpen(id)) return;
      openPage(id);
    },
    // An already-mounted note page stops reacting once its window hides; a fresh load writes the notes.
    quitting(id: string) {
      if (!pages.has(id)) openPage(id);
    },
    settled(id: string): Promise<QuitNotes> {
      const startedAt = Date.now();
      return new Promise((resolve) => {
        const check = async () => {
          let status: string | undefined;
          try {
            status = await options.panelStatus(id);
          } catch (error) {
            options.onError(error);
          }
          const ms = Date.now() - startedAt;
          if (status === "ready" || status === "failed") resolve({ outcome: status, ms });
          else if (status === undefined && ms >= QUIT_START_MS) resolve({ outcome: "none", ms });
          else if (ms >= QUIT_MAX_MS) resolve({ outcome: "timeout", ms });
          else if (!disposed) setTimeout(check, QUIT_POLL_MS);
        };
        void check();
      });
    },
    dispose() {
      disposed = true;
      for (const [id, page] of pages) close(id, page);
    },
  };
}
