import { describe, expect, it } from "vite-plus/test";
import { matchRecentApp, type RecentApp } from "./recentApps";

const app = (
  id: string,
  name: string,
  about: string[],
  visitedAt: number,
  title = name,
): RecentApp => ({
  id,
  name,
  title,
  about,
  visitedAt,
});
const excalidraw = app(
  "t:excalidraw",
  "Excalidraw",
  ["Drawing", "Sketch diagrams and whiteboards."],
  1,
);
const figcraft = app("t:figcraft", "FigCraft", ["Design", "Edit vector designs."], 9);
const photocraft = app("t:photocraft", "PhotoCraft", ["Photo", "Edit photos."], 5);

describe("matchRecentApp", () => {
  it("reopens the exact Recent item an ordinary ask describes, even when it is not the latest", () => {
    expect(
      matchRecentApp({ query: "Open my drawing again" }, [figcraft, photocraft, excalidraw]),
    ).toEqual({
      kind: "open",
      app: excalidraw,
    });
  });

  it("opens the latest Recent item of an app when it was reopened more than once", () => {
    const older = { ...excalidraw, id: "t:old", visitedAt: 0 };
    expect(matchRecentApp({ query: "drawing" }, [older, excalidraw])).toEqual({
      kind: "open",
      app: excalidraw,
    });
  });

  it("leaves a real tie between apps to the person instead of guessing", () => {
    const tldraw = app("t:tldraw", "tldraw", ["Drawing"], 3);
    const match = matchRecentApp({ query: "my drawing" }, [excalidraw, tldraw]);
    expect(match.kind).toBe("choose");
  });

  it("finds nothing instead of opening an unrelated app", () => {
    expect(matchRecentApp({ query: "my spreadsheet" }, [excalidraw, figcraft])).toEqual({
      kind: "none",
    });
  });

  it("opens a chosen id exactly, and the latest item for a bare ask", () => {
    expect(matchRecentApp({ id: "t:photocraft" }, [figcraft, photocraft])).toEqual({
      kind: "open",
      app: photocraft,
    });
    expect(matchRecentApp({ query: "open it again" }, [photocraft, figcraft])).toEqual({
      kind: "open",
      app: figcraft,
    });
  });
});
