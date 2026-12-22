// oxlint-disable effecttsgo/node-builtin-import -- Unit tests for the Pireel local media handler.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import { createPireelMedia } from "./PireelMedia.ts";

const BASE = "https://pireel.invalid";

async function withDir(run: (dir: string) => Promise<void>): Promise<void> {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "pireel-media-"),
  );
  await run(NodePath.join(tmp.path, "media"));
}

function postBytes(serve: ReturnType<typeof createPireelMedia>, mime: string, body: Uint8Array) {
  return serve(
    new Request(`${BASE}/local-assets`, {
      method: "POST",
      headers: { "content-type": mime },
      body: new Uint8Array(body),
    }),
  );
}

function postUpload(serve: ReturnType<typeof createPireelMedia>, body: unknown) {
  return serve(
    new Request(`${BASE}/api/me/uploads`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

it("stores uploads content-addressed, serves them, and keeps them across recreation", async () => {
  await withDir(async (dir) => {
    const serve = createPireelMedia(dir);
    const bytes = new TextEncoder().encode("fake-png-bytes");
    const created = await postBytes(serve, "image/png", bytes);
    expect(created.status).toBe(200);
    const payload = (await created.json()) as { key: string; url: string };
    expect(payload.url).toMatch(/^\/local-assets\/[a-f0-9]{32}\.png$/);
    expect(payload.key).toBe(payload.url);
    const stored = await NodeFSP.readFile(NodePath.join(dir, NodePath.basename(payload.url)));
    expect(stored.equals(Buffer.from(bytes))).toBe(true);

    const recreated = createPireelMedia(dir);
    const fetched = await recreated(new Request(`${BASE}${payload.url}`));
    expect(fetched.status).toBe(200);
    expect(fetched.headers.get("content-type")).toBe("image/png");
    expect(fetched.headers.get("x-content-type-options")).toBe("nosniff");
    expect(fetched.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(fetched.headers.get("cache-control")).toContain("immutable");
    expect(fetched.headers.get("accept-ranges")).toBe("bytes");
    expect(await fetched.text()).toBe("fake-png-bytes");

    const head = await recreated(new Request(`${BASE}${payload.url}`, { method: "HEAD" }));
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(bytes.byteLength));
    expect(await head.text()).toBe("");
  });
});

it("serves byte ranges for video seeking and rejects unsatisfiable ranges", async () => {
  await withDir(async (dir) => {
    const serve = createPireelMedia(dir);
    const created = await postBytes(
      serve,
      "video/mp4",
      new TextEncoder().encode("0123456789abcdef"),
    );
    const { url } = (await created.json()) as { url: string };

    const partial = await serve(new Request(`${BASE}${url}`, { headers: { range: "bytes=2-5" } }));
    expect(partial.status).toBe(206);
    expect(partial.headers.get("content-range")).toBe("bytes 2-5/16");
    expect(partial.headers.get("content-length")).toBe("4");
    expect(await partial.text()).toBe("2345");

    const suffix = await serve(new Request(`${BASE}${url}`, { headers: { range: "bytes=-3" } }));
    expect(suffix.status).toBe(206);
    expect(suffix.headers.get("content-range")).toBe("bytes 13-15/16");
    expect(await suffix.text()).toBe("def");

    const openEnded = await serve(
      new Request(`${BASE}${url}`, { headers: { range: "bytes=14-" } }),
    );
    expect(openEnded.status).toBe(206);
    expect(await openEnded.text()).toBe("ef");

    const headRange = await serve(
      new Request(`${BASE}${url}`, { method: "HEAD", headers: { range: "bytes=0-3" } }),
    );
    expect(headRange.status).toBe(206);
    expect(headRange.headers.get("content-length")).toBe("4");
    expect(await headRange.text()).toBe("");

    const beyond = await serve(new Request(`${BASE}${url}`, { headers: { range: "bytes=99-" } }));
    expect(beyond.status).toBe(416);
    expect(beyond.headers.get("content-range")).toBe("bytes */16");

    const invalid = await serve(new Request(`${BASE}${url}`, { headers: { range: "bytes=nope" } }));
    expect(invalid.status).toBe(200);
    expect(await invalid.text()).toBe("0123456789abcdef");
  });
});

it("rejects active-content types, empty bodies, bad names, and traversal", async () => {
  await withDir(async (dir) => {
    const serve = createPireelMedia(dir);
    const svg = await postBytes(
      serve,
      "image/svg+xml",
      new TextEncoder().encode("<svg onload=1/>"),
    );
    expect(svg.status).toBe(415);
    const html = await postBytes(
      serve,
      "text/html",
      new TextEncoder().encode("<script>1</script>"),
    );
    expect(html.status).toBe(415);
    const empty = await postBytes(serve, "image/png", new Uint8Array(0));
    expect(empty.status).toBe(400);
    const tooLarge = await serve(
      new Request(BASE + "/local-assets", {
        method: "POST",
        headers: { "content-type": "video/mp4", "content-length": String(100 * 1024 * 1024 + 1) },
      }),
    );
    expect(tooLarge.status).toBe(413);

    await NodeFSP.mkdir(dir, { recursive: true });
    const svgName = `${"a".repeat(32)}.svg`;
    await NodeFSP.writeFile(NodePath.join(dir, svgName), "<svg><script>alert(1)</script></svg>");
    const plantedSvg = await serve(new Request(`${BASE}/local-assets/${svgName}`));
    expect(plantedSvg.status).toBe(404);

    for (const path of [
      "/local-assets/not-a-hash.png",
      "/local-assets/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.png",
      "/local-assets/%2e%2e%2fsecret.png",
      "/local-assets/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.html",
    ]) {
      const response = await serve(new Request(`${BASE}${path}`));
      expect(response.status, path).toBe(404);
    }

    const wrongMethod = await serve(new Request(`${BASE}/local-assets`, { method: "GET" }));
    expect(wrongMethod.status).toBe(405);
    const unmatched = await serve(new Request(`${BASE}/other`));
    expect(unmatched.status).toBe(404);
  });
});

it("never follows symlinked media or index files", async () => {
  await withDir(async (dir) => {
    const serve = createPireelMedia(dir);
    await NodeFSP.mkdir(dir, { recursive: true });
    const outside = NodePath.join(NodePath.dirname(dir), "outside-secret.txt");
    await NodeFSP.writeFile(outside, "outside-secret");
    const linkedName = `${"b".repeat(32)}.png`;
    await NodeFSP.symlink(outside, NodePath.join(dir, linkedName));

    const linked = await serve(new Request(`${BASE}/local-assets/${linkedName}`));
    expect(linked.status).toBe(404);
    expect(await linked.text()).not.toContain("outside-secret");

    await NodeFSP.writeFile(
      outside,
      JSON.stringify([
        {
          id: "local_planted000",
          url: "/local-assets/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png",
          thumb_url: null,
          label: "planted",
          kind: "image",
          source: "local",
          width: null,
          height: null,
          created_at: 1,
        },
      ]),
    );
    const indexLink = NodePath.join(dir, "index.json");
    await NodeFSP.symlink(outside, indexLink);
    const before = await NodeFSP.readFile(outside, "utf8");
    const materials = await serve(new Request(`${BASE}/api/me/materials`));
    expect(((await materials.json()) as { items: unknown[] }).items).toEqual([]);

    const registered = await postUpload(serve, {
      kind: "image",
      url: "/local-assets/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png",
      label: "real",
    });
    expect(registered.status).toBe(200);
    expect(await NodeFSP.readFile(outside, "utf8")).toBe(before);
    expect((await NodeFSP.lstat(indexLink)).isSymbolicLink()).toBe(false);
    const after = await serve(new Request(`${BASE}/api/me/materials`));
    const items = ((await after.json()) as { items: Array<{ label: string }> }).items;
    expect(items.map((item) => item.label)).toEqual(["real"]);
  });
});

it("serializes concurrent material writes and persists rows, thumbs, and deletions", async () => {
  await withDir(async (dir) => {
    const serve = createPireelMedia(dir);
    const [video, image] = await Promise.all([
      postUpload(serve, {
        kind: "video",
        url: "/local-assets/cccccccccccccccccccccccccccccccc.mp4",
        thumb_url: "/local-assets/dddddddddddddddddddddddddddddddd.png",
        label: "clip",
        width: 640,
        height: 360,
      }),
      postUpload(serve, {
        kind: "image",
        url: "/local-assets/eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee.png",
        label: "pic",
      }),
    ]);
    expect(video.status).toBe(200);
    expect(image.status).toBe(200);
    const videoRow = ((await video.json()) as { upload: { id: string; thumb_url: string } }).upload;
    const imageRow = ((await image.json()) as { upload: { id: string; thumb_url: string } }).upload;
    expect(videoRow.id).toMatch(/^local_[a-f0-9]{12}$/);
    expect(videoRow.thumb_url).toBe("/local-assets/dddddddddddddddddddddddddddddddd.png");
    expect(imageRow.thumb_url).toBe("/local-assets/eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee.png");

    const concurrent = await Promise.all(
      Array.from({ length: 5 }, (_unused, index) =>
        postUpload(serve, {
          kind: "audio",
          url: `/local-assets/${String(index).padStart(32, "0")}.mp3`,
          label: `track-${index}`,
        }),
      ),
    );
    expect(concurrent.map((response) => response.status)).toEqual([200, 200, 200, 200, 200]);

    const recreated = createPireelMedia(dir);
    const all = (
      (await (await recreated(new Request(`${BASE}/api/me/materials?kind=audio`))).json()) as {
        items: Array<{ label: string }>;
      }
    ).items;
    expect(all.map((item) => item.label).toSorted()).toEqual([
      "track-0",
      "track-1",
      "track-2",
      "track-3",
      "track-4",
    ]);

    const deleted = await recreated(
      new Request(`${BASE}/api/me/uploads/${encodeURIComponent(videoRow.id)}`, {
        method: "DELETE",
      }),
    );
    expect(deleted.status).toBe(200);
    const videos = (
      (await (
        await createPireelMedia(dir)(new Request(`${BASE}/api/me/materials?kind=video`))
      ).json()) as { items: unknown[] }
    ).items;
    expect(videos).toEqual([]);
  });
});

it("rejects malformed material uploads", async () => {
  await withDir(async (dir) => {
    const serve = createPireelMedia(dir);
    expect((await postUpload(serve, "{not json")).status).toBe(400);
    expect(
      (await postUpload(serve, { kind: "video", url: "https://example.org/video.mp4" })).status,
    ).toBe(400);
    expect((await postUpload(serve, { kind: "document", url: "/local-assets/x.png" })).status).toBe(
      400,
    );
    expect((await postUpload(serve, { kind: "image", url: "javascript:alert(1)" })).status).toBe(
      400,
    );
    expect((await postUpload(serve, { kind: "image" })).status).toBe(400);
    const materials = await serve(new Request(`${BASE}/api/me/materials`));
    expect(((await materials.json()) as { items: unknown[] }).items).toEqual([]);
  });
});
