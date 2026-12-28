// Exports 100 pages from the built PdfCraft in Chrome and opens what was downloaded.
//
// Chrome drops the downloads a page starts past about ten a second and reports nothing, so an
// export that goes back to one download per page loses most of them. Only a browser shows that.
//
// Usage: node check-pdfcraft-downloads.mjs <built editor folder> [Chrome executable]
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeTimersPromises from "node:timers/promises";

const [site, chrome = "google-chrome"] = process.argv.slice(2);
const PAGES = 100;

/** A PDF of empty pages. Page n is 200 + n points wide, so an image tells which page it shows. */
function pagesPdf() {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${PAGES} /Kids [${Array.from({ length: PAGES }, (_, i) => `${i + 3} 0 R`).join(" ")}] >>`,
    ...Array.from(
      { length: PAGES },
      (_, i) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${201 + i} 300] >>`,
    ),
  ];
  let pdf = "%PDF-1.7\n";
  let table = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  objects.forEach((object, i) => {
    table += `${String(pdf.length).padStart(10, "0")} 00000 n \n`;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  return `${pdf}${table}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`;
}

/** The files of a ZIP archive whose entries are stored uncompressed. */
function unzip(zip) {
  const files = [];
  let at = zip.readUInt32LE(zip.length - 6);
  while (zip.readUInt32LE(at) === 0x02014b50) {
    const [size, nameLength] = [zip.readUInt32LE(at + 20), zip.readUInt16LE(at + 28)];
    const header = zip.readUInt32LE(at + 42);
    const start = header + 30 + zip.readUInt16LE(header + 26) + zip.readUInt16LE(header + 28);
    files.push({
      name: zip.toString("utf8", at + 46, at + 46 + nameLength),
      bytes: zip.subarray(start, start + size),
    });
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return files;
}

const types = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm" };
const server = NodeHttp.createServer(async (request, response) => {
  const name = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
  const file = name === "/" ? "/index.html" : name;
  try {
    const body =
      file === "/doc.pdf" ? pagesPdf() : await NodeFSP.readFile(NodePath.join(site, file));
    const type = types[NodePath.extname(file)] ?? "application/octet-stream";
    response.writeHead(200, { "content-type": type }).end(body);
  } catch {
    response.writeHead(404).end();
  }
});
server.listen(0, "127.0.0.1");
await NodeEvents.once(server, "listening");

const work = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pdfcraft-downloads-"));
const browser = NodeChildProcess.spawn(
  chrome,
  [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${NodePath.join(work, "profile")}`,
    "--no-first-run",
    "--window-size=1500,900",
    // Runners have no graphics card.
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
  ],
  { stdio: ["ignore", "ignore", "pipe"] },
);

try {
  let address;
  for await (const line of NodeReadline.createInterface({ input: browser.stderr })) {
    address = /^DevTools listening on (\S+)/.exec(line)?.[1];
    if (address) break;
  }
  browser.stderr.resume();
  NodeAssert.ok(address, "Chrome did not start");
  const socket = new WebSocket(address);
  await NodeEvents.once(socket, "open");

  const answers = new Map();
  const downloads = [];
  let calls = 0;
  socket.addEventListener("message", ({ data }) => {
    const { id, method, params, result, error } = JSON.parse(data);
    if (id) {
      const { resolve, reject } = answers.get(id);
      answers.delete(id);
      if (error) reject(new Error(error.message));
      else resolve(result);
    } else if (method === "Browser.downloadWillBegin") {
      downloads.push({ guid: params.guid, name: params.suggestedFilename, state: "inProgress" });
    } else if (method === "Browser.downloadProgress") {
      const download = downloads.find(({ guid }) => guid === params.guid);
      if (download) download.state = params.state;
    }
  });
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      calls += 1;
      answers.set(calls, { resolve, reject });
      socket.send(JSON.stringify({ id: calls, method, params, sessionId }));
    });

  await send("Browser.setDownloadBehavior", {
    behavior: "allowAndName",
    downloadPath: work,
    eventsEnabled: true,
  });
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  await send("Page.enable", {}, sessionId);
  // Desktop hosts the editor in a frame of another origin, which has no Save picker.
  await send(
    "Page.addScriptToEvaluateOnNewDocument",
    { source: "delete window.showSaveFilePicker" },
    sessionId,
  );
  const { port } = server.address();
  await send(
    "Page.navigate",
    { url: `http://127.0.0.1:${port}/?control&file=${encodeURIComponent("/doc.pdf")}` },
    sessionId,
  );

  const evaluate = async (expression) => {
    const reply = send(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true },
      sessionId,
    );
    // The app answers on its next frame, and an idle page draws none.
    const moving = setInterval(() => {
      const move = { type: "mouseMoved", x: 1000 + (calls % 2), y: 3 };
      send("Input.dispatchMouseEvent", move, sessionId).catch(() => {});
    }, 50);
    try {
      const { result, exceptionDetails } = await reply;
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description);
      return result.value;
    } finally {
      clearInterval(moving);
    }
  };
  const until = async (what, seconds, check) => {
    const end = Date.now() + seconds * 1000;
    let last;
    while (Date.now() < end) {
      try {
        const value = await check();
        if (value) return value;
      } catch (error) {
        last = error;
      }
      await NodeTimersPromises.setTimeout(200);
    }
    throw new Error(`Timed out waiting for ${what}. ${last ?? ""}`);
  };
  const state = () => evaluate("window.pdfcraft?.docInspect()");
  // The app draws its own controls, so its dialogs are answered through its control API.
  const answer = async (command, fields = {}) => {
    const call = (method, params) =>
      evaluate(
        `window.pdfcraft.request(${JSON.stringify(method)}, ${JSON.stringify({ dialog: "top", ...params })}).then(() => true)`,
      );
    await evaluate(`window.pdfcraft.execute(${JSON.stringify(command)}).then(() => true)`);
    await until(`the ${command} dialog`, 30, async () => (await state()).dialog === command);
    for (const [field, value] of Object.entries(fields))
      await call("ui.dialog.set", { field, value });
    await call("ui.dialog.confirm");
  };
  const saved = async (count) => {
    await until(`download ${count}`, 180, () => downloads.length >= count);
    // More would start within a second.
    await NodeTimersPromises.setTimeout(3000);
    NodeAssert.equal(
      downloads.length,
      count,
      `downloads: ${downloads.map((d) => d.name).join(", ")}`,
    );
    const last = downloads.at(-1);
    await until(`${last.name} to arrive`, 60, () => last.state === "completed");
    return { name: last.name, bytes: await NodeFSP.readFile(NodePath.join(work, last.guid)) };
  };

  const pages = async () => (await state())?.documents?.[0]?.pages;
  await until("the document", 120, async () => (await pages()) === PAGES);

  await answer("export.image");
  const archive = await saved(1);
  NodeAssert.equal(archive.name, "doc_pages.zip");
  const images = unzip(archive.bytes);
  NodeAssert.deepEqual(
    images.map(({ name }) => name),
    Array.from({ length: PAGES }, (_, i) => `doc_page_${String(i + 1).padStart(3, "0")}.png`),
  );
  images.forEach(({ name, bytes }, i) => {
    NodeAssert.equal(bytes.toString("latin1", 1, 4), "PNG", name);
    const points = (bytes.readUInt32BE(16) * 72) / 150;
    NodeAssert.ok(Math.abs(points - (201 + i)) < 0.5, `${name} shows a page ${points} points wide`);
  });

  // The browser never says whether a download was saved, so the extracted pages have to stay.
  await answer("page.extract", { pages: "3-7", separate: true, delete: true });
  const extracted = await saved(2);
  NodeAssert.equal(extracted.name, "doc.zip");
  NodeAssert.deepEqual(
    unzip(extracted.bytes).map(({ name }) => name),
    [3, 4, 5, 6, 7].map((page) => `doc (page 00${page}).pdf`),
  );
  NodeAssert.equal(await pages(), PAGES, "the extracted pages were deleted from the document");
  console.log(`PdfCraft exported ${PAGES} pages, then pages 3-7, as one download each.`);
} finally {
  browser.kill();
  if (browser.exitCode === null && browser.signalCode === null)
    await NodeEvents.once(browser, "exit");
  server.close();
  server.closeAllConnections();
  await NodeFSP.rm(work, { recursive: true, force: true, maxRetries: 5 });
}
