import { describe, expect, it, vi } from "vite-plus/test";

/**
 * Runs the real posthog-js recorder (the inlined `full/no-external` bundle) against a page full of
 * synthetic secrets and checks that none of them reaches a replay event. The network is mocked:
 * nothing leaves the test. posthog-js is a page singleton, so this file holds one flow.
 */

const HOST = "https://posthog.example.test";
const CONFIG = { apiKey: "phc_test_project", host: HOST, distinctId: "install-hash" };

const SECRETS = [
  "SYNTHTEXT",
  "SYNTHINPUT",
  "SYNTHTEXTAREA",
  "SYNTHTITLE",
  "SYNTHARIA",
  "SYNTHDATA",
  "SYNTHHREF",
  "SYNTHALT",
  "SYNTHSRC",
  "SYNTHPLACEHOLDER",
  "SYNTHGUEST",
  "SYNTHMUTATION",
  "SYNTHMUTATTR",
  "SYNTHQUERY",
  "SYNTHTHREADID",
  "SYNTHENV",
  "SYNTHSTYLE",
  "SYNTHSTYLEDYNAMIC",
] as const;
const SECRET_PATTERN = /SYNTH[A-Z]+/g;

const requests: string[] = [];

/** The SDK gzips snapshot fields into latin1 strings ("cv" events): inflate them so the check sees real content. */
async function inflateAll(value: unknown): Promise<unknown> {
  if (typeof value === "string") {
    if (!value.startsWith("\u001f\u008b")) return value;
    const bytes = Uint8Array.from(value, (char) => char.charCodeAt(0));
    const text = await new Response(
      new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")),
    ).text();
    return inflateAll(JSON.parse(text));
  }
  if (Array.isArray(value)) return Promise.all(value.map(inflateAll));
  if (value && typeof value === "object") {
    const entries = await Promise.all(
      Object.entries(value).map(async ([key, item]) => [key, await inflateAll(item)] as const),
    );
    return Object.fromEntries(entries);
  }
  return value;
}

describe("session replay privacy (real SDK, mocked network)", () => {
  it("keeps every synthetic secret out of replay events", async () => {
    using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request) => {
        requests.push(String(url instanceof Request ? url.url : url));
        return new Response(
          JSON.stringify({
            config: { enable_collect_everything: false },
            sessionRecording: { endpoint: "/s/" },
          }),
          { status: 200 },
        );
      }),
    );
    navigator.sendBeacon = (url: string | URL) => {
      requests.push(String(url));
      return true;
    };

    history.replaceState(null, "", "?q=SYNTHQUERY#/SYNTHENV/SYNTHTHREADID?tab=SYNTHQUERY");
    document.body.innerHTML = `
      <main>
        <h1 title="SYNTHTITLE" aria-label="SYNTHARIA" data-thread="SYNTHDATA">SYNTHTEXT</h1>
        <a href="https://example.test/SYNTHHREF">link</a>
        <img alt="SYNTHALT" src="https://example.test/SYNTHSRC.png">
        <input value="SYNTHINPUT" placeholder="SYNTHPLACEHOLDER">
        <textarea>SYNTHTEXTAREA</textarea>
        <iframe srcdoc="<p>SYNTHGUEST</p>"></iframe>
        <button id="target" class="btn" style="width: 40px; --label: SYNTHSTYLE">ok</button>
      </main>`;

    const recording = await import("./sessionRecording");
    const posthog = (await import("posthog-js/full/no-external")).default;
    // Collect every snapshot call (properties and options, including the page URL) the SDK makes.
    const snapshots: unknown[] = [];
    const capture = posthog.capture.bind(posthog);
    posthog.capture = ((name: string, properties?: Record<string, unknown>, options?: unknown) => {
      if (name === "$snapshot") snapshots.push({ properties, options });
      return capture(name, properties as never, options as never);
    }) as typeof posthog.capture;

    await recording.applyRecordingConfig(CONFIG);
    await vi.waitFor(() => expect(posthog.sessionRecording?.status).toBe("active"), {
      timeout: 5000,
    });

    const main = document.querySelector("main")!;
    main.insertAdjacentHTML("beforeend", `<p>SYNTHMUTATION</p>`);
    main.style.setProperty("--label", "SYNTHSTYLEDYNAMIC");
    main.setAttribute("aria-description", "SYNTHMUTATTR");
    // The SDK holds its first flush until the user interacts.
    document.getElementById("target")!.click();

    let payload = "";
    await vi.waitFor(
      async () => {
        payload = JSON.stringify(await inflateAll(snapshots));
        // The full snapshot and the later mutation have both been flushed.
        expect(payload).toContain('"type":2');
        expect(payload).toContain('"adds":[{');
      },
      { timeout: 8000, interval: 250 },
    );

    // Layout and the screen name survive, so the replay is still useful.
    expect(payload).toContain('"class":"btn"');
    expect(payload.match(SECRET_PATTERN) ?? []).toEqual([]);
    expect(SECRETS.filter((secret) => payload.includes(secret))).toEqual([]);
    expect(payload).toContain("#/threads");
    // Only the configured host is ever contacted.
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.filter((url) => !url.startsWith(`${HOST}/`))).toEqual([]);

    await recording.applyRecordingConfig(null);
    expect(posthog.sessionRecording?.status).not.toBe("active");
  });
});
