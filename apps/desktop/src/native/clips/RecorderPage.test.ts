import * as NodeVM from "node:vm";
import { describe, expect, it } from "vite-plus/test";
import { recorderHtml } from "./RecorderPage.ts";

class Element {
  #value = "";
  inert = false;
  style: Record<string, string> = {};
  parentElement = { setAttribute() {} };
  onclick?: () => unknown;
  onchange?: () => unknown;
  #hidden = true;
  #disabled = false;
  #text = "";
  readonly listeners = new Set<() => void>();
  get value() {
    return this.#value;
  }
  set value(value: string) {
    this.#value = value;
    this.listeners.forEach((listener) => listener());
  }
  get hidden() {
    return this.#hidden;
  }
  set hidden(value: boolean) {
    this.#hidden = value;
    this.listeners.forEach((listener) => listener());
  }
  get disabled() {
    return this.#disabled;
  }
  set disabled(value: boolean) {
    this.#disabled = value;
    this.listeners.forEach((listener) => listener());
  }
  get textContent() {
    return this.#text;
  }
  set textContent(value: string) {
    this.#text = value;
    this.listeners.forEach((listener) => listener());
  }
  setAttribute() {}
  append() {}
  replaceChildren() {}
  click() {
    return this.onclick?.();
  }
}

class Track {
  stopped = 0;
  readonly stoppedSignal = Promise.withResolvers<void>();
  readonly kind: "video" | "audio";
  constructor(kind: "video" | "audio" = "video") {
    this.kind = kind;
  }
  stop() {
    this.stopped++;
    this.stoppedSignal.resolve();
  }
  addEventListener() {}
  getSettings() {
    return { width: 1280, height: 720, deviceId: "qa-camera" };
  }
}

class Stream {
  readonly tracks: Track[];
  constructor(tracks: Track[]) {
    this.tracks = tracks;
  }
  getTracks() {
    return this.tracks;
  }
  getVideoTracks() {
    return this.tracks.filter((track) => track.kind === "video");
  }
  getAudioTracks() {
    return this.tracks.filter((track) => track.kind === "audio");
  }
}

type Request = { command: string; payload: Record<string, unknown> | undefined };

function setup(
  options: {
    upload?(attempt: number): Promise<{ url: string }>;
    permission?: Promise<Stream>;
    discard?: Promise<void>;
    prepare?: Promise<void>;
    recording?: Promise<void>;
    camera?: Stream;
  } = {},
) {
  const nodes = new Map<string, Element>();
  const node = (id: string) => {
    let element = nodes.get(id);
    if (!element) {
      element = new Element();
      if (id === "mode") element.value = "screen";
      nodes.set(id, element);
    }
    return element;
  };
  const changed = (
    id: string,
    property: "hidden" | "disabled" | "textContent" | "value",
    value: unknown,
  ) => {
    const element = node(id);
    if (element[property] === value) return Promise.resolve();
    const deferred = Promise.withResolvers<void>();
    const listener = () => {
      if (element[property] !== value) return;
      element.listeners.delete(listener);
      deferred.resolve();
    };
    element.listeners.add(listener);
    return deferred.promise;
  };
  const track = new Track();
  const stream = new Stream([track]);
  const captureRequested = Promise.withResolvers<void>();
  const compositeTrack = new Track();
  const compositeStream = new Stream([compositeTrack]);
  const drawings: unknown[][] = [];
  const videos: { srcObject: Stream | null; removed: boolean }[] = [];
  const intervals = new Map<number, () => void>();
  let nextInterval = 0;
  const context = {
    fillRect() {},
    drawImage(...args: unknown[]) {
      drawings.push(args);
    },
    save() {},
    restore() {},
    beginPath() {},
    arc() {},
    clip() {},
    translate() {},
    scale() {},
    stroke() {},
  };
  const createElement = (tag: string) => {
    if (tag === "canvas")
      return {
        width: 0,
        height: 0,
        getContext: () => context,
        captureStream: () => compositeStream,
      };
    if (tag === "video") {
      const video = {
        style: {},
        srcObject: null as Stream | null,
        readyState: 4,
        videoWidth: 1280,
        videoHeight: 720,
        removed: false,
        play: async () => {},
        pause() {},
        remove() {
          this.removed = true;
        },
      };
      videos.push(video);
      return video;
    }
    return new Element();
  };
  let recorder: Recorder | undefined;
  let now = 0;
  const requests: Request[] = [];
  const requestListeners = new Set<() => void>();
  const requested = (command: string, count = 1) => {
    const find = () => requests.filter((request) => request.command === command)[count - 1];
    const existing = find();
    if (existing) return Promise.resolve(existing);
    const deferred = Promise.withResolvers<Request>();
    const listener = () => {
      const request = find();
      if (!request) return;
      requestListeners.delete(listener);
      deferred.resolve(request);
    };
    requestListeners.add(listener);
    return deferred.promise;
  };
  class Recorder {
    static isTypeSupported() {
      return true;
    }
    state = "inactive";
    readonly mimeType: string;
    readonly stream: Stream;
    ondataavailable?: (event: { data: Blob }) => void;
    onstop?: () => void;
    constructor(input: Stream, config: { mimeType: string }) {
      recorder = this;
      this.stream = input;
      this.mimeType = config.mimeType;
    }
    start() {
      this.state = "recording";
    }
    pause() {
      this.state = "paused";
    }
    resume() {
      this.state = "recording";
    }
    emitChunk(size: number) {
      const data = new Blob(["QA recording"], { type: this.mimeType });
      Object.defineProperty(data, "size", { value: size });
      this.ondataavailable?.({ data });
    }
    stop() {
      this.state = "inactive";
      this.ondataavailable?.({ data: new Blob(["QA recording"], { type: this.mimeType }) });
      this.onstop?.();
    }
  }
  let commandListener: (command: string) => void = () => {};
  let uploadAttempts = 0;
  const script = recorderHtml().match(/<script>([\s\S]*)<\/script>/)?.[1];
  if (!script) throw new Error("Recorder has no renderer script");
  NodeVM.runInNewContext(script, {
    window: {
      recorder: {
        async request(command: string, payload?: Record<string, unknown>) {
          requests.push({ command, payload });
          requestListeners.forEach((listener) => listener());
          if (command === "sources") return [{ id: "screen:qa", name: "QA display" }];
          if (command === "upload") {
            uploadAttempts++;
            return options.upload?.(uploadAttempts) ?? { url: "https://example.test/r/qa" };
          }
          if (command === "discardPending") return options.discard;
          if (command === "prepare") return options.prepare;
          if (command === "recording") return options.recording;
          return undefined;
        },
        onCommand(listener: (command: string) => void) {
          commandListener = listener;
          return () => {};
        },
      },
      addEventListener() {},
    },
    document: {
      getElementById: node,
      createElement,
      body: { appendChild() {} },
      addEventListener() {},
    },
    location: { hash: "#popover" },
    navigator: {
      mediaDevices: {
        getDisplayMedia: () => {
          captureRequested.resolve();
          return options.permission ?? Promise.resolve(stream);
        },
        getUserMedia: () => options.permission ?? Promise.resolve(options.camera ?? stream),
      },
    },
    MediaRecorder: Recorder,
    MediaStream: Stream,
    Blob,
    Date: { now: () => now },
    Error,
    URLSearchParams,
    setInterval: (callback: () => void) => {
      const id = ++nextInterval;
      intervals.set(id, callback);
      return id;
    },
    clearInterval(id: number) {
      intervals.delete(id);
    },
  });
  return {
    node,
    changed,
    requested,
    requests,
    track,
    stream,
    captureRequested: captureRequested.promise,
    compositeTrack,
    compositeStream,
    drawings,
    videos,
    intervals,
    command: (value: string) => commandListener(value),
    advance: (ms: number) => {
      now += ms;
    },
    recorder: () => recorder,
  };
}

describe("recorder page lifecycle", () => {
  it("pauses elapsed time, cleans capture and retains bytes and metadata for an upload retry", async () => {
    const f = setup({
      upload: async (attempt) => {
        if (attempt === 1) throw new Error("QA upload unavailable");
        return { url: "https://example.test/r/qa" };
      },
    });
    await f.changed("source", "value", "screen:qa");
    f.node("start").click();
    await f.requested("recording");
    expect(f.recorder()?.state).toBe("recording");
    expect(f.recorder()?.mimeType).toBe("video/webm;codecs=vp8,opus");
    f.advance(2000);
    f.command("pause");
    expect(f.recorder()?.state).toBe("paused");
    f.advance(5000);
    f.command("resume");
    expect(f.recorder()?.state).toBe("recording");
    f.advance(1000);
    f.command("stop");
    await f.changed("recovery", "hidden", false);
    expect(f.track.stopped).toBe(1);
    expect(f.node("error").textContent).toBe("QA upload unavailable");
    expect(f.node("start").disabled).toBe(true);
    const first = await f.requested("upload");
    expect(first.payload).toMatchObject({
      durationMs: 3000,
      hasCamera: false,
      hasAudio: false,
      width: 1280,
      height: 720,
    });
    f.node("retry").click();
    await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
    const second = await f.requested("upload", 2);
    expect(second.payload).toEqual(first.payload);
    expect(f.node("recovery").hidden).toBe(true);
    expect(f.node("start").disabled).toBe(false);
  });

  it("does not retry a refused upload and waits for host discard before dropping recovery", async () => {
    const discard = Promise.withResolvers<void>();
    const f = setup({
      upload: async () => {
        throw new Error("Upload stopped: QA conflict 409");
      },
      discard: discard.promise,
    });
    await f.changed("source", "value", "screen:qa");
    f.node("start").click();
    await f.requested("recording");
    f.command("stop");
    await f.changed("recovery", "hidden", false);
    expect(f.node("retry").hidden).toBe(true);
    f.node("retry").click();
    expect(f.requests.filter((request) => request.command === "upload")).toHaveLength(1);
    const discarded = f.node("discard-saved").click();
    await f.requested("discardPending");
    expect(f.node("recovery").hidden).toBe(false);
    expect(f.node("start").disabled).toBe(true);
    discard.resolve();
    await discarded;
    expect(f.node("recovery").hidden).toBe(true);
    expect(f.node("start").disabled).toBe(false);
  });

  it("shows asynchronous capture permission failure without recording or uploading", async () => {
    const permission = Promise.withResolvers<Stream>();
    const f = setup({ permission: permission.promise });
    await f.changed("source", "value", "screen:qa");
    f.node("start").click();
    await f.requested("select");
    permission.reject(new Error("QA Screen Recording permission denied"));
    await f.changed("error", "textContent", "QA Screen Recording permission denied");
    expect(f.node("start").disabled).toBe(false);
    expect(f.recorder()).toBeUndefined();
    expect(f.requests.some((request) => request.command === "upload")).toBe(false);
  });

  it("stops a late camera permission stream after the popover has closed", async () => {
    const permission = Promise.withResolvers<Stream>();
    const f = setup({ permission: permission.promise });
    await f.changed("source", "value", "screen:qa");
    f.node("camera").click();
    f.node("close").click();
    await f.requested("close");
    permission.resolve(f.stream);
    await f.track.stoppedSignal.promise;
    expect(f.track.stopped).toBe(1);
    expect(f.node("preview").hidden).toBe(true);
    expect(f.requests.some((request) => request.command === "recording")).toBe(false);
  });

  it("prepares the account before capture and stops a late stream after startup is revoked", async () => {
    const permission = Promise.withResolvers<Stream>();
    const f = setup({ permission: permission.promise });
    await f.changed("source", "value", "screen:qa");
    f.node("start").click();
    await f.captureRequested;
    expect(f.requests.findIndex((request) => request.command === "prepare")).toBeLessThan(
      f.requests.findIndex((request) => request.command === "select"),
    );
    f.command("revoke");
    permission.resolve(f.stream);
    await f.track.stoppedSignal.promise;
    expect(f.track.stopped).toBe(1);
    expect(f.recorder()).toBeUndefined();
    expect(f.requests.some((request) => request.command === "recording")).toBe(false);
    expect(f.node("error").textContent).toContain("account or workspace changed");
  });

  it("retains captured bytes when the account is revoked while controls are opening", async () => {
    const openingControls = Promise.withResolvers<void>();
    const f = setup({
      recording: openingControls.promise,
      upload: async () => {
        throw new Error("Upload stopped: QA account changed");
      },
    });
    await f.changed("source", "value", "screen:qa");
    f.node("start").click();
    await f.requested("recording");
    f.command("revoke");
    await f.changed("recovery", "hidden", false);
    openingControls.resolve();
    expect((await f.requested("upload")).payload?.bytes).toBeInstanceOf(ArrayBuffer);
    expect(f.track.stopped).toBe(1);
    expect(f.node("retry").hidden).toBe(true);
    expect(f.node("start").disabled).toBe(true);
  });

  it("retains recording bytes when the recording controls fail to open", async () => {
    const openingControls = Promise.withResolvers<void>();
    const f = setup({
      recording: openingControls.promise,
      upload: async () => {
        throw new Error("QA session unavailable after capture");
      },
    });
    await f.changed("source", "value", "screen:qa");
    f.node("start").click();
    await f.requested("recording");
    openingControls.reject(new Error("QA controls failed to open"));
    await f.changed("recovery", "hidden", false);
    const upload = await f.requested("upload");
    const bytes = upload.payload?.bytes;
    if (!(bytes instanceof ArrayBuffer)) throw new Error("No retained upload bytes");
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(f.track.stopped).toBe(1);
    expect(f.node("start").disabled).toBe(true);
  });

  it("releases idle camera previews when the host hides the popover", async () => {
    const f = setup();
    await f.changed("source", "value", "screen:qa");
    f.node("camera").click();
    await f.changed("preview", "hidden", false);
    f.command("hide");
    expect(f.track.stopped).toBe(1);
    expect(f.node("preview").hidden).toBe(true);
  });

  it("stops at the capture size limit and uploads the collected data", async () => {
    const f = setup();
    await f.changed("source", "value", "screen:qa");
    f.node("start").click();
    await f.requested("recording");
    f.recorder()?.emitChunk(480 * 1024 * 1024);
    await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
    expect(f.recorder()?.state).toBe("inactive");
    expect(f.track.stopped).toBe(1);
    expect(f.node("note").textContent).toContain("size limit");
    expect(f.requests.filter((request) => request.command === "upload")).toHaveLength(1);
  });

  it("records a canvas composite of the selected window and camera and releases its frame loop", async () => {
    const cameraTrack = new Track();
    const camera = new Stream([cameraTrack]);
    const f = setup({ camera });
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "window";
    f.node("camera").click();
    await f.changed("preview", "hidden", false);
    f.node("start").click();
    await f.requested("recording");
    expect(f.recorder()?.stream.getVideoTracks()).toEqual([f.compositeTrack]);
    expect(f.recorder()?.stream.getVideoTracks()).not.toContain(f.track);
    expect(f.drawings.map((draw) => (draw[0] as { srcObject: Stream }).srcObject)).toEqual([
      f.stream,
      camera,
    ]);
    f.command("stop");
    await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
    expect(f.compositeTrack.stopped).toBe(1);
    expect(cameraTrack.stopped).toBe(1);
    expect(f.track.stopped).toBe(1);
    expect(f.videos.every((video) => video.removed && video.srcObject === null)).toBe(true);
    expect(f.intervals.size).toBe(0);
    expect((await f.requested("upload")).payload?.hasCamera).toBe(true);
  });
});
