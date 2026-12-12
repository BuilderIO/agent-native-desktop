import * as NodeVM from "node:vm";
import { describe, expect, it } from "vite-plus/test";
import { recorderHtml } from "./RecorderPage.ts";

type PointerLike = {
  clientX: number;
  clientY: number;
  pointerId?: number;
  preventDefault?(): void;
};

class Element {
  #value = "";
  inert = false;
  checked = false;
  style: Record<string, string> = {};
  parentElement = { setAttribute() {} };
  onclick?: () => unknown;
  onchange?: () => unknown;
  onpointerdown?: (event: PointerLike) => void;
  onpointermove?: (event: PointerLike) => void;
  onpointerup?: (event: PointerLike) => void;
  videoWidth = 0;
  videoHeight = 0;
  readyState = 4;
  getBoundingClientRect?: () => { left: number; top: number; width: number; height: number };
  play?: () => Promise<void> | void;
  pause?: () => void;
  setPointerCapture?: (pointerId?: number) => void;
  readonly eventListeners = new Map<string, Set<(...args: unknown[]) => void>>();
  addEventListener(type: string, listener: (...args: unknown[]) => void) {
    let listeners = this.eventListeners.get(type);
    if (!listeners) {
      listeners = new Set();
      this.eventListeners.set(type, listeners);
    }
    listeners.add(listener);
  }
  removeEventListener(type: string, listener: (...args: unknown[]) => void) {
    this.eventListeners.get(type)?.delete(listener);
  }
  dispatch(type: string) {
    this.eventListeners.get(type)?.forEach((listener) => listener());
  }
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
  readonly attributes = new Map<string, string>();
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }
  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
  append() {}
  replaceChildren() {}
  click() {
    return this.onclick?.();
  }
}

class DialogElement extends Element {
  open = false;
  readonly cancelListeners = new Set<() => void>();
  showModal() {
    this.open = true;
  }
  close() {
    this.open = false;
  }
  override addEventListener(type: string, listener: () => void) {
    if (type === "cancel") this.cancelListeners.add(listener);
  }
  cancel() {
    this.cancelListeners.forEach((listener) => listener());
  }
}

class Track {
  stopped = 0;
  readyState: "live" | "ended" = "live";
  readonly stoppedSignal = Promise.withResolvers<void>();
  readonly kind: "video" | "audio";
  constructor(kind: "video" | "audio" = "video") {
    this.kind = kind;
  }
  stop() {
    if (this.readyState === "ended") return;
    this.readyState = "ended";
    this.stopped++;
    this.stoppedSignal.resolve();
  }
  readonly endedListeners = new Set<() => void>();
  addEventListener(type: string, listener: () => void) {
    if (type === "ended") this.endedListeners.add(listener);
  }
  removeEventListener(type: string, listener: () => void) {
    if (type === "ended") this.endedListeners.delete(listener);
  }
  end() {
    if (this.readyState === "ended") return;
    this.readyState = "ended";
    for (const listener of Array.from(this.endedListeners)) listener();
  }
  getSettings(): { width?: number; height?: number; deviceId: string } {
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
    prepare?: Promise<void> | (() => Promise<{ captureToken: string }>);
    recording?: Promise<void>;
    camera?: Stream;
    copyLink?: () => Promise<void>;
    saveLocal?: () => Promise<{ status: string } | undefined>;
    finishing?: () => Promise<void>;
    nativeUi?: boolean;
    appendCapture?: (payload?: Record<string, unknown>) => Promise<unknown>;
    countdown?: Promise<boolean> | boolean | (() => Promise<boolean>);
    region?: Promise<unknown> | unknown;
    display?: () => Stream;
    sources?: { id: string; name: string }[];
    systemAudio?: boolean;
    systemTrackEnded?: boolean;
    dialogApi?: "missing" | "failing";
    regionVideoRect?: { left: number; top: number; width: number; height: number };
    sourceSize?: { width: number; height: number };
    previewPlay?: () => Promise<void> | void;
  } = {},
) {
  const nodes = new Map<string, Element>();
  const makeDialog = () => {
    const dialog = new DialogElement();
    if (options.dialogApi === "failing")
      dialog.showModal = () => {
        throw new Error("QA dialog unavailable");
      };
    return dialog;
  };
  const node = (id: string) => {
    let element = nodes.get(id);
    if (!element) {
      element = id === "mic-off" && options.dialogApi !== "missing" ? makeDialog() : new Element();
      if (id === "system-audio") element.checked = options.systemAudio === true;
      if (id === "mode") element.value = "screen";
      if (id === "region-video") {
        const size = options.sourceSize ?? { width: 1280, height: 720 };
        element.videoWidth = size.width;
        element.videoHeight = size.height;
        element.play = options.previewPlay ?? (async () => {});
        if (options.regionVideoRect)
          element.getBoundingClientRect = () =>
            options.regionVideoRect as NonNullable<typeof options.regionVideoRect>;
      }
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
  const systemTrack = new Track("audio");
  if (options.systemTrackEnded) systemTrack.readyState = "ended";
  const stream = new Stream([track, ...(options.systemAudio ? [systemTrack] : [])]);
  const captureRequested = Promise.withResolvers<void>();
  const mixedTrack = new Track("audio");
  const mixedStream = new Stream([mixedTrack]);
  const mixedInputs: Stream[] = [];
  const compositeTrack = new Track();
  const compositeStream = new Stream([compositeTrack]);
  const drawings: unknown[][] = [];
  const videos: {
    srcObject: Stream | null;
    removed: boolean;
    readyState: number;
    videoWidth: number;
    videoHeight: number;
  }[] = [];
  const intervals = new Map<number, () => void>();
  let nextInterval = 0;
  const keydownListeners = new Set<(event: { key: string }) => void>();
  const context = {
    fillRect() {},
    drawImage(...args: unknown[]) {
      const source = args[0] as { readyState?: number };
      if (typeof source?.readyState === "number" && source.readyState < 2)
        throw new Error("QA video frame is not decoded");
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
        videoWidth: (options.sourceSize ?? { width: 1280, height: 720 }).width,
        videoHeight: (options.sourceSize ?? { width: 1280, height: 720 }).height,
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
  const timeouts = new Map<number, { at: number; callback: () => void }>();
  let nextTimeout = 0;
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
    readonly createdCommands: string[];
    constructor(input: Stream, config: { mimeType: string }) {
      this.createdCommands = requests.map((item) => item.command);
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
  const html = recorderHtml(
    options.nativeUi ? { script: "file:///fixture.js", styles: "file:///fixture.css" } : undefined,
  );
  const script = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)]
    .map((match) => match[1])
    .find((body) => body?.includes("const rawBridge = window.recorder"));
  if (!script) throw new Error("Recorder has no renderer script");
  NodeVM.runInNewContext(script, {
    window: {
      recorder: {
        async request(command: string, payload?: Record<string, unknown>) {
          requests.push({ command, payload });
          requestListeners.forEach((listener) => listener());
          if (command === "appendCapture")
            return (
              options.appendCapture?.(payload) ?? { nextSequence: Number(payload?.sequence) + 1 }
            );
          if (command === "countdown")
            return typeof options.countdown === "function"
              ? options.countdown()
              : (options.countdown ?? true);
          if (command === "selectRegion")
            return options.region ?? { x: 0.25, y: 0.25, width: 0.5, height: 0.5 };
          if (command === "sources")
            return options.sources ?? [{ id: "screen:qa", name: "QA display" }];
          if (command === "upload") {
            uploadAttempts++;
            return options.upload?.(uploadAttempts) ?? { url: "https://example.test/r/qa" };
          }
          if (command === "discardPending") return options.discard;
          if (command === "prepare")
            return typeof options.prepare === "function" ? options.prepare() : options.prepare;
          if (command === "recording") return options.recording;
          if (command === "copyLink") return options.copyLink?.();
          if (command === "saveLocal") return options.saveLocal?.();
          if (command === "finishing") return options.finishing?.();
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
      querySelector: () => null,
      createElement,
      body: { appendChild() {} },
      addEventListener(type: string, listener: (event: { key: string }) => void) {
        if (type === "keydown") keydownListeners.add(listener);
      },
    },
    location: { hash: "#popover" },
    navigator: {
      mediaDevices: {
        getDisplayMedia: () => {
          captureRequested.resolve();
          return options.display
            ? Promise.resolve(options.display())
            : (options.permission ?? Promise.resolve(stream));
        },
        getUserMedia: () => options.permission ?? Promise.resolve(options.camera ?? stream),
      },
    },
    MediaRecorder: Recorder,
    MediaStream: Stream,
    AudioContext: class {
      createAnalyser() {
        return {
          fftSize: 0,
          smoothingTimeConstant: 0,
          frequencyBinCount: 32,
          getByteFrequencyData() {},
          connect() {},
        };
      }
      createMediaStreamSource(input: Stream) {
        return {
          connect(target: unknown) {
            if (target && typeof target === "object" && "stream" in target) mixedInputs.push(input);
          },
        };
      }
      createMediaStreamDestination() {
        return { stream: mixedStream };
      }
      async resume() {}
      async close() {}
    },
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
    setTimeout: (callback: () => void, delay?: number) => {
      const id = ++nextTimeout;
      timeouts.set(id, { at: now + (Number(delay) || 0), callback });
      return id;
    },
    clearTimeout(id: number) {
      timeouts.delete(id);
    },
  });
  return {
    node,
    changed,
    requested,
    requests,
    track,
    stream,
    systemTrack,
    mixedTrack,
    mixedStream,
    mixedInputs,
    captureRequested: captureRequested.promise,
    compositeTrack,
    compositeStream,
    drawings,
    videos,
    intervals,
    command: (value: string) => commandListener(value),
    advance: (ms: number) => {
      now += ms;
      for (const [id, timer] of Array.from(timeouts)) {
        if (timer.at <= now) {
          timeouts.delete(id);
          timer.callback();
        }
      }
    },
    runIntervals: () => [...intervals.values()].forEach((callback) => callback()),
    recorder: () => recorder,
    dialog: () => nodes.get("mic-off") as DialogElement | undefined,
    confirmStart: () => {
      node("start").click();
      node("mic-off-confirm").click();
    },
    escape: () => keydownListeners.forEach((listener) => listener({ key: "Escape" })),
  };
}

describe("recorder page lifecycle", () => {
  it("presents native countdown before starting the recorder", async () => {
    const f = setup({ nativeUi: true });
    await f.changed("source", "value", "screen:qa");
    f.confirmStart();
    await f.requested("recording");
    expect(f.recorder()!.createdCommands).toContain("countdown");
    f.command("stop");
    await f.changed("copy", "hidden", false);
  });
  it("publishes the engine phase for the recorder chrome", async () => {
    const countdown = Promise.withResolvers<boolean>();
    const f = setup({ nativeUi: true, countdown: countdown.promise });
    await f.changed("source", "value", "screen:qa");
    expect(f.node("popover").getAttribute("data-recorder-phase")).toBeNull();
    f.confirmStart();
    await f.requested("countdown");
    expect(f.node("popover").getAttribute("data-recorder-phase")).toBe("countdown");
    countdown.resolve(true);
    await f.requested("recording");
    expect(f.node("popover").getAttribute("data-recorder-phase")).toBe("recording");
    f.command("stop");
    await f.changed("copy", "hidden", false);
  });
  it("shows the source's full-monitor preparing overlay while capture prepares", async () => {
    const countdown = Promise.withResolvers<boolean>();
    const f = setup({ nativeUi: true, countdown: countdown.promise });
    await f.changed("source", "value", "screen:qa");
    f.confirmStart();
    await f.requested("countdown");
    expect(f.requests.some((request) => request.command === "showPreparing")).toBe(true);
    countdown.resolve(true);
    await f.requested("recording");
    expect(f.requests.some((request) => request.command === "hidePreparing")).toBe(true);
    f.command("stop");
    await f.changed("copy", "hidden", false);
  });
  it("keeps the source's start label while capture is preparing", async () => {
    const countdown = Promise.withResolvers<boolean>();
    const f = setup({ nativeUi: true, countdown: countdown.promise });
    await f.changed("source", "value", "screen:qa");
    // The real document ships #start-label as "Start Recording"; the fake starts empty.
    f.node("start-label").textContent = "Start Recording";
    f.confirmStart();
    await f.requested("countdown");
    expect(f.node("start-label").textContent).toBe("Start Recording");
    countdown.resolve(false);
    await f.changed("start", "disabled", false);
  });
  it("cancels native countdown without starting and releases the capture", async () => {
    const countdown = Promise.withResolvers<boolean>();
    const f = setup({
      nativeUi: true,
      countdown: countdown.promise,
      camera: new Stream([new Track("audio")]),
    });
    await f.changed("source", "value", "screen:qa");
    f.node("mic").click();
    await f.changed("mic-label", "textContent", "Microphone level");
    f.node("start").click();
    await f.requested("countdown");
    expect(f.recorder()).toBeUndefined();
    countdown.resolve(false);
    await f.changed("start", "disabled", false);
    expect(f.track.stopped).toBe(1);
    expect(f.node("mic-label").textContent).toBe("Microphone level");
    expect(f.requests.some((item) => item.command === "recording")).toBe(false);
  });
  it("uses the native region selection and decoded source size before countdown", async () => {
    const countdown = Promise.withResolvers<boolean>();
    const f = setup({ nativeUi: true, countdown: countdown.promise });
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "region";
    f.confirmStart();
    await f.requested("selectRegion");
    await f.requested("countdown");
    expect(f.recorder()).toBeUndefined();
    expect(f.drawings.at(-1)?.slice(1)).toEqual([320, 180, 640, 360, 0, 0, 640, 360]);
    countdown.resolve(true);
    const recording = await f.requested("recording");
    expect(recording.payload?.region).toEqual({ x: 0.25, y: 0.25, width: 0.5, height: 0.5 });
    f.command("stop");
    await f.changed("copy", "hidden", false);
  });
  it("restarts from the control intent without uploading the discarded attempt", async () => {
    const tracks = [new Track(), new Track()];
    let display = 0;
    const f = setup({ nativeUi: true, display: () => new Stream([tracks[display++]!]) });
    await f.changed("source", "value", "screen:qa");
    f.confirmStart();
    await f.requested("recording");
    f.command("restart");
    await f.requested("recording", 2);
    expect(f.requests.filter((item) => item.command === "countdown")).toHaveLength(2);
    expect(f.requests.filter((item) => item.command === "upload")).toHaveLength(0);
    expect(tracks[0]!.stopped).toBe(1);
    expect(tracks[1]!.stopped).toBe(0);
    f.command("stop");
    await f.changed("copy", "hidden", false);
    expect(f.requests.filter((item) => item.command === "upload")).toHaveLength(1);
    expect(tracks[1]!.stopped).toBe(1);
  });
  // Source record.tsx 3775-3798: the restart key during the countdown cancels this attempt and starts a
  // new one with the same options, and the cancel is ordered before the restart so it cannot be lost.
  it("restarts the countdown when the restart key is pressed during it", async () => {
    const first = Promise.withResolvers<boolean>();
    const second = Promise.withResolvers<boolean>();
    let opened = 0;
    const f = setup({
      nativeUi: true,
      countdown: () => (opened++ === 0 ? first.promise : second.promise),
    });
    await f.changed("source", "value", "screen:qa");
    f.confirmStart();
    await f.requested("countdown");
    f.command("restart-countdown");
    const control = await f.requested("control");
    expect(control.payload).toEqual({ action: "cancel-countdown" });
    // Nothing new starts while the first countdown is still open.
    expect(f.requests.filter((item) => item.command === "countdown")).toHaveLength(1);
    first.resolve(false);
    await f.requested("countdown", 2);
    second.resolve(true);
    await f.requested("recording");
    f.command("stop");
    await f.changed("copy", "hidden", false);
    expect(f.requests.filter((item) => item.command === "upload")).toHaveLength(1);
  });
  it("selects the default display when more than one screen is available", async () => {
    const f = setup({
      sources: [
        { id: "screen:primary", name: "Primary display" },
        { id: "screen:other", name: "Other display" },
      ],
    });
    await f.changed("source", "disabled", false);
    expect(f.node("source").value).toBe("screen:primary");
  });
  it("mixes system audio and microphone into one recorded track and releases it", async () => {
    const mic = new Track("audio");
    const f = setup({ systemAudio: true, camera: new Stream([mic]) });
    await f.changed("source", "value", "screen:qa");
    f.node("mic").click();
    await f.changed("mic-label", "textContent", "Microphone level");
    f.node("start").click();
    await f.requested("recording");
    expect(f.mixedInputs.map((input) => input.getAudioTracks()[0])).toEqual([f.systemTrack, mic]);
    expect(f.recorder()!.stream.getAudioTracks()).toEqual([f.mixedTrack]);
    f.command("stop");
    await f.changed("copy", "hidden", false);
    expect(f.systemTrack.stopped).toBe(1);
    expect(mic.stopped).toBe(1);
    expect(f.mixedTrack.stopped).toBe(1);
  });
  it("records requested system audio and rejects an ended loopback track", async () => {
    const f = setup({ systemAudio: true });
    await f.changed("source", "value", "screen:qa");
    f.confirmStart();
    await f.requested("recording");
    expect(f.recorder()!.stream.getAudioTracks()).toEqual([f.systemTrack]);
    expect(f.requests.find((item) => item.command === "select")?.payload).toEqual({
      id: "screen:qa",
      systemAudio: true,
    });
    f.command("stop");
    await f.changed("copy", "hidden", false);
    expect(f.requests.find((item) => item.command === "upload")?.payload?.hasAudio).toBe(true);
    const denied = setup({ systemAudio: true, systemTrackEnded: true });
    await denied.changed("source", "value", "screen:qa");
    denied.confirmStart();
    await denied.changed("error", "hidden", false);
    expect(denied.recorder()).toBeUndefined();
    expect(denied.node("error").textContent).toContain(
      "System audio recording permission required",
    );
    expect(denied.requests.some((item) => item.command === "recording")).toBe(false);
  });
  it("pauses elapsed time, cleans capture and retains bytes and metadata for an upload retry", async () => {
    const f = setup({
      upload: async (attempt) => {
        if (attempt === 1) throw new Error("QA upload unavailable");
        return { url: "https://example.test/r/qa" };
      },
    });
    await f.changed("source", "value", "screen:qa");
    f.confirmStart();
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
    f.confirmStart();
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
    f.confirmStart();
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

  // Source app.tsx keeps the camera and microphone previews across a failed start: the popover goes back to idle
  // with the same device rows under the permission banner (measured 2026-11-09 against the reference capture of the
  // permission-blocked popover, whose mic row still reads "Default mic"). Our engine used to stop them, which turned
  // the row into an off "Microphone" and lit nothing.
  it("keeps the microphone preview when a start attempt fails", async () => {
    const f = setup({
      nativeUi: true,
      prepare: () => Promise.reject(new Error("Screen recording permission required")),
    });
    await f.changed("source", "value", "screen:qa");
    // Open the microphone preview the way the popover does, so the failed start has a live preview to keep.
    f.node("mic").click();
    await f.changed("mic-label", "textContent", "Microphone level");
    const before = f.node("mic").getAttribute("aria-pressed");
    const labelBefore = f.node("mic-label").textContent;
    f.confirmStart();
    // showError runs after the idle notification, so wait on the banner itself rather than on the idle request.
    await f.changed("error", "textContent", "Screen recording permission required");
    // The failed start must not flip the microphone row: the source's popover comes back exactly as it was.
    expect(f.node("mic").getAttribute("aria-pressed")).toBe(before);
    expect(f.node("mic-label").textContent).toBe(labelBefore);
  });

  it("prepares the account before capture and stops a late stream after startup is revoked", async () => {
    const permission = Promise.withResolvers<Stream>();
    const f = setup({ permission: permission.promise });
    await f.changed("source", "value", "screen:qa");
    f.confirmStart();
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

  it("keeps a new recording token when an old prepare reply arrives after revocation", async () => {
    const oldPrepare = Promise.withResolvers<{ captureToken: string }>();
    let attempts = 0;
    const f = setup({
      nativeUi: true,
      prepare: () =>
        ++attempts === 1
          ? oldPrepare.promise
          : Promise.resolve({ captureToken: "current-capture" }),
    });
    await f.changed("source", "value", "screen:qa");
    f.confirmStart();
    await f.requested("prepare");
    f.command("revoke");
    f.command("release-capture");
    f.confirmStart();
    await f.requested("recording");
    oldPrepare.resolve({ captureToken: "cancelled-capture" });
    await oldPrepare.promise;
    await Promise.resolve();
    f.recorder()!.emitChunk(12);
    expect((await f.requested("appendCapture")).payload?.captureToken).toBe("current-capture");
    f.command("stop");
    expect((await f.requested("upload")).payload?.captureToken).toBe("current-capture");
    await f.changed("copy", "hidden", false);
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
    f.confirmStart();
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
    f.confirmStart();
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
    f.confirmStart();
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
    f.confirmStart();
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
  it("freezes the recording title with the capture metadata and reuses it on retry", async () => {
    const f = setup({
      upload: async (attempt) => {
        if (attempt === 1) throw new Error("QA upload unavailable");
        return { url: "https://example.test/r/qa" };
      },
    });
    await f.changed("source", "value", "screen:qa");
    f.node("title").value = "QA test run 7";
    f.confirmStart();
    await f.requested("recording");
    f.node("title").value = "changed after capture";
    f.command("stop");
    await f.changed("recovery", "hidden", false);
    const first = await f.requested("upload");
    expect(first.payload?.title).toBe("QA test run 7");
    f.node("retry").click();
    await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
    const second = await f.requested("upload", 2);
    expect(second.payload?.title).toBe("QA test run 7");
    expect(second.payload).toEqual(first.payload);
  });
  it("defaults the recording title when the field is empty", async () => {
    const f = setup();
    await f.changed("source", "value", "screen:qa");
    f.node("title").value = "   ";
    f.confirmStart();
    await f.requested("recording");
    f.command("stop");
    await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
    expect((await f.requested("upload")).payload?.title).toBe("Desktop recording");
  });
  it("keeps the copy link hidden until the host verifies an upload and resets it for a new capture", async () => {
    const f = setup({
      upload: async (attempt) => {
        if (attempt === 1) throw new Error("QA upload unavailable");
        return { url: "https://example.test/r/qa" };
      },
    });
    await f.changed("source", "value", "screen:qa");
    expect(f.node("copy").hidden).toBe(true);
    f.confirmStart();
    await f.requested("recording");
    expect(f.node("copy").hidden).toBe(true);
    f.command("stop");
    await f.changed("recovery", "hidden", false);
    expect(f.node("copy").hidden).toBe(true);
    f.node("retry").click();
    await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
    expect(f.node("copy").hidden).toBe(false);
    f.confirmStart();
    await f.requested("recording", 2);
    expect(f.node("copy").hidden).toBe(true);
  });
  it("leaves no error banner after a successful stop and upload", async () => {
    const f = setup({ nativeUi: true });
    await f.changed("source", "value", "screen:qa");
    f.confirmStart();
    await f.requested("recording");
    f.command("stop");
    await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
    // The port's stop path asks the host to show the finalizing overlay first.
    expect(f.requests.filter((request) => request.command === "finishing")).toHaveLength(1);
    expect(f.node("error").hidden).toBe(true);
    expect(f.node("error").textContent).toBe("");
  });
  it("keeps no error banner when the stop transition request fails but the upload succeeds", async () => {
    // The 'finishing' request is the port's own UI-transition round-trip to the host;
    // it has no source equivalent and the capture/upload path reports its own failures.
    const f = setup({
      nativeUi: true,
      finishing: async () => {
        throw new Error(
          "Error invoking remote method 'desktop:clips-recorder': Error: Recorder workspace changed",
        );
      },
    });
    await f.changed("source", "value", "screen:qa");
    f.confirmStart();
    await f.requested("recording");
    f.command("stop");
    await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
    expect(f.requests.filter((request) => request.command === "finishing")).toHaveLength(1);
    // A failed transition request must not leave its message in the error surface once
    // the upload that follows it succeeds (gaps.md 10a: spurious banner after a save).
    expect(f.node("error").hidden).toBe(true);
    expect(f.node("error").textContent).toBe("");
  });
  it("hides the copy link when the workspace is revoked", async () => {
    for (const nativeUi of [false, true]) {
      const f = setup({ nativeUi });
      await f.changed("source", "value", "screen:qa");
      f.confirmStart();
      await f.requested("recording");
      f.command("stop");
      await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
      expect(f.node("copy").hidden).toBe(false);
      await f.node("copy-link").click();
      expect(f.node("message").textContent).toBe("Link copied.");
      f.command("revoke");
      expect(f.node("copy").hidden).toBe(true);
      expect(f.node("message").textContent).not.toBe("Link copied.");
      expect(f.node("message").textContent).not.toBe("Recording uploaded. Your clip is ready.");
      expect(f.node("error").hidden).toBe(true);
      expect(f.node("error").textContent).toBe("");
    }
  });
  it("ignores a pending copy result after revocation or a new recording starts", async () => {
    for (const boundary of ["revoke", "start"] as const) {
      for (const failed of [false, true]) {
        const copying = Promise.withResolvers<void>();
        const f = setup({ copyLink: () => copying.promise });
        await f.changed("source", "value", "screen:qa");
        f.confirmStart();
        await f.requested("recording");
        f.command("stop");
        await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
        const pendingCopy = f.node("copy-link").click();
        if (boundary === "revoke") f.command("revoke");
        else {
          f.confirmStart();
          await f.requested("recording", 2);
        }
        if (failed) copying.reject(new Error("QA stale copy failed"));
        else copying.resolve();
        await pendingCopy;
        expect(f.node("copy").hidden).toBe(true);
        expect(f.node("message").textContent).not.toBe("Link copied.");
        expect(f.node("error").textContent).not.toBe("QA stale copy failed");
      }
    }
  });
  it("rejects an invalid title before preparing capture and lets the user correct it", async () => {
    const f = setup();
    await f.changed("source", "value", "screen:qa");
    for (const title of ["QA\ttest", "a".repeat(201)]) {
      f.node("title").value = title;
      f.node("start").click();
      expect(f.dialog()?.open).toBe(false);
      f.node("mic-off-confirm").click();
      expect(f.requests.some((request) => request.command === "prepare")).toBe(false);
      expect(f.recorder()).toBeUndefined();
      expect(f.node("setup").inert).toBe(false);
      expect(f.node("error").hidden).toBe(false);
    }
    f.node("title").value = "QA test corrected";
    f.confirmStart();
    await f.requested("recording");
    f.command("stop");
    await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
    expect((await f.requested("upload")).payload?.title).toBe("QA test corrected");
  });
  it("keeps revoked upload replies in recovery instead of restoring the completed clip", async () => {
    for (const failed of [false, true]) {
      const reply = Promise.withResolvers<{ url: string }>();
      const f = setup({ upload: () => reply.promise });
      await f.changed("source", "value", "screen:qa");
      f.node("title").value = "QA test revoked upload";
      f.confirmStart();
      await f.requested("recording");
      f.command("stop");
      const upload = await f.requested("upload");
      const bytes = upload.payload?.bytes;
      if (!(bytes instanceof ArrayBuffer)) throw new Error("Recording bytes missing");
      expect(bytes.byteLength).toBeGreaterThan(0);
      f.command("revoke");
      const settled = Promise.withResolvers<void>();
      const observe = () => {
        if (f.node("recovery").hidden && f.node("copy").hidden) return;
        f.node("recovery").listeners.delete(observe);
        f.node("copy").listeners.delete(observe);
        settled.resolve();
      };
      f.node("recovery").listeners.add(observe);
      f.node("copy").listeners.add(observe);
      if (failed) reply.reject(new Error("QA old upload failed"));
      else reply.resolve({ url: "https://example.test/r/qa" });
      await settled.promise;
      expect(f.node("recovery").hidden).toBe(false);
      expect(f.node("copy").hidden).toBe(true);
      expect(f.node("retry").hidden).toBe(true);
      expect(f.node("start").disabled).toBe(true);
      expect(f.node("message").textContent).not.toBe("Recording uploaded. Your clip is ready.");
      expect(f.node("error").textContent).toContain("workspace changed");
      expect(f.requests.filter((request) => request.command === "upload")).toHaveLength(1);
      expect(upload.payload?.title).toBe("QA test revoked upload");
    }
  });
  it("shows the host's plain message without the Electron IPC wrapper when upload fails", async () => {
    const reply = Promise.withResolvers<{ url: string }>();
    const f = setup({ upload: () => reply.promise });
    await f.changed("source", "value", "screen:qa");
    f.confirmStart();
    await f.requested("recording");
    f.command("stop");
    await f.requested("upload");
    reply.reject(
      new Error(
        "Error invoking remote method 'desktop:clips-recorder': Error: QA wrapped upload failure",
      ),
    );
    await f.changed("error", "hidden", false);
    expect(f.node("error").textContent).toBe("QA wrapped upload failure");
    expect(f.node("error").textContent).not.toContain("invoking remote method");
  });
  it("reports a copied link only after the host confirms and surfaces a copy failure", async () => {
    let failCopy = false;
    const f = setup({
      copyLink: async () => {
        if (failCopy) throw new Error("QA copy denied");
      },
    });
    await f.changed("source", "value", "screen:qa");
    f.confirmStart();
    await f.requested("recording");
    f.command("stop");
    await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
    await f.node("copy-link").click();
    expect(f.node("message").textContent).toBe("Link copied.");
    const copies = f.requests.filter((request) => request.command === "copyLink");
    expect(copies).toHaveLength(1);
    expect(copies[0]?.payload).toBeUndefined();
    failCopy = true;
    f.node("copy-link").click();
    await f.changed("error", "textContent", "QA copy denied");
    expect(f.node("message").textContent).not.toBe("Link copied.");
  });
  it("offers local save only after the stopped upload attempt and reports a confirmed save", async () => {
    const f = setup({
      upload: async () => {
        throw new Error("QA upload unavailable");
      },
      saveLocal: async () => ({ status: "saved" }),
    });
    await f.changed("source", "value", "screen:qa");
    expect(f.node("save").hidden).toBe(true);
    f.confirmStart();
    await f.requested("recording");
    expect(f.node("save").hidden).toBe(true);
    f.command("stop");
    await f.changed("recovery", "hidden", false);
    expect(f.node("save").hidden).toBe(false);
    await f.node("save-copy").click();
    await f.changed("message", "textContent", "Local copy saved.");
    const saves = f.requests.filter((request) => request.command === "saveLocal");
    expect(saves).toHaveLength(1);
    expect(saves[0]?.payload).toBeUndefined();
    expect(f.requests.filter((request) => request.command === "upload")).toHaveLength(1);
    expect(f.node("recovery").hidden).toBe(false);
    expect(f.node("retry").hidden).toBe(false);
  });
  it("treats a cancelled local save as no error and keeps recovery intact", async () => {
    const f = setup({
      upload: async () => {
        throw new Error("QA upload unavailable");
      },
      saveLocal: async () => ({ status: "cancelled" }),
    });
    await f.changed("source", "value", "screen:qa");
    f.confirmStart();
    await f.requested("recording");
    f.command("stop");
    await f.changed("recovery", "hidden", false);
    const errorBefore = f.node("error").textContent;
    await f.node("save-copy").click();
    expect(f.node("error").textContent).toBe(errorBefore);
    expect(f.node("message").textContent).not.toBe("Local copy saved.");
    expect(f.node("recovery").hidden).toBe(false);
  });
  it("surfaces a local save failure without mutating the upload recovery", async () => {
    const f = setup({
      upload: async () => {
        throw new Error("QA upload unavailable");
      },
      saveLocal: async () => {
        throw new Error("QA local save failed");
      },
    });
    await f.changed("source", "value", "screen:qa");
    f.confirmStart();
    await f.requested("recording");
    f.command("stop");
    await f.changed("recovery", "hidden", false);
    await f.node("save-copy").click();
    await f.changed("error", "textContent", "QA local save failed");
    expect(f.node("recovery").hidden).toBe(false);
    expect(f.node("retry").hidden).toBe(false);
    expect(f.node("message").textContent).not.toBe("Recording uploaded. Your clip is ready.");
    expect(f.requests.filter((request) => request.command === "upload")).toHaveLength(1);
    f.node("retry").click();
    await f.requested("upload", 2);
    expect(f.requests.filter((request) => request.command === "upload")).toHaveLength(2);
  });
  it("fences a pending local save after revocation without touching upload state", async () => {
    const saving = Promise.withResolvers<{ status: string }>();
    const f = setup({
      upload: async () => {
        throw new Error("QA upload unavailable");
      },
      saveLocal: () => saving.promise,
    });
    await f.changed("source", "value", "screen:qa");
    f.confirmStart();
    await f.requested("recording");
    f.command("stop");
    await f.changed("recovery", "hidden", false);
    const pendingSave = f.node("save-copy").click();
    f.command("revoke");
    saving.resolve({ status: "saved" });
    await pendingSave;
    expect(f.node("save").hidden).toBe(true);
    expect(f.node("message").textContent).not.toBe("Local copy saved.");
    expect(f.node("error").textContent).not.toContain("QA local save");
    expect(f.requests.filter((request) => request.command === "upload")).toHaveLength(1);
  });
  it("confirms recording without a microphone and cancels without preparing capture", async () => {
    const f = setup();
    await f.changed("source", "value", "screen:qa");
    f.node("start").click();
    expect(f.dialog()?.open).toBe(true);
    expect(f.requests.some((request) => request.command === "prepare")).toBe(false);
    f.node("mic-off-cancel").click();
    expect(f.dialog()?.open).toBe(false);
    expect(f.requests.some((request) => request.command === "prepare")).toBe(false);
    expect(f.requests.some((request) => request.command === "select")).toBe(false);
    expect(f.recorder()).toBeUndefined();
    expect(f.node("setup").inert).toBe(false);
    expect(f.node("start").disabled).toBe(false);
  });
  it("cancels the microphone confirmation with Escape without closing the recorder", async () => {
    const f = setup();
    await f.changed("source", "value", "screen:qa");
    f.node("start").click();
    expect(f.dialog()?.open).toBe(true);
    f.escape();
    expect(f.dialog()?.open).toBe(false);
    expect(f.requests.some((request) => request.command === "close")).toBe(false);
    expect(f.requests.some((request) => request.command === "prepare")).toBe(false);
    expect(f.node("setup").inert).toBe(false);
    expect(f.node("start").disabled).toBe(false);
  });
  it("treats the native dialog cancel event as cancelling without capture", async () => {
    const f = setup();
    await f.changed("source", "value", "screen:qa");
    f.node("start").click();
    f.dialog()?.cancel();
    expect(f.dialog()?.open).toBe(false);
    expect(f.requests.some((request) => request.command === "prepare")).toBe(false);
    expect(f.recorder()).toBeUndefined();
  });
  it("requires a fresh confirmation for each recording without a microphone", async () => {
    const f = setup();
    await f.changed("source", "value", "screen:qa");
    f.confirmStart();
    await f.requested("recording");
    f.command("stop");
    await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
    f.node("start").click();
    expect(f.dialog()?.open).toBe(true);
    expect(f.requests.filter((request) => request.command === "prepare")).toHaveLength(1);
    f.node("mic-off-confirm").click();
    await f.requested("recording", 2);
    expect(f.requests.filter((request) => request.command === "prepare")).toHaveLength(2);
  });
  it("starts directly when the microphone is already on", async () => {
    const f = setup();
    await f.changed("source", "value", "screen:qa");
    f.node("mic").click();
    await f.changed("mic", "textContent", "On");
    f.node("start").click();
    expect(f.dialog()?.open).toBe(false);
    await f.requested("recording");
    expect(f.recorder()?.state).toBe("recording");
  });
  it("dismisses the microphone confirmation on revoke and ignores a stale confirm", async () => {
    const f = setup();
    await f.changed("source", "value", "screen:qa");
    f.node("start").click();
    expect(f.dialog()?.open).toBe(true);
    f.command("revoke");
    expect(f.dialog()?.open).toBe(false);
    f.node("mic-off-confirm").click();
    expect(f.requests.some((request) => request.command === "prepare")).toBe(false);
    expect(f.recorder()).toBeUndefined();
    f.confirmStart();
    await f.requested("recording");
    expect(f.recorder()?.state).toBe("recording");
  });
  it.each(["missing", "failing"] as const)(
    "fails closed when the microphone confirmation dialog API is %s",
    async (dialogApi) => {
      const f = setup({ dialogApi });
      await f.changed("source", "value", "screen:qa");
      f.node("start").click();
      expect(f.node("error").hidden).toBe(false);
      expect(f.requests.some((request) => request.command === "prepare")).toBe(false);
      expect(f.recorder()).toBeUndefined();
      expect(f.node("start").disabled).toBe(false);
    },
  );

  it("crops a screen recording to the confirmed region only after explicit confirmation", async () => {
    const f = setup();
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "region";
    f.node("start").click();
    f.node("mic-off-confirm").click();
    await f.changed("region", "hidden", false);
    expect(f.node("region").hidden).toBe(false);
    expect(f.recorder()).toBeUndefined();
    expect(f.requests.some((request) => request.command === "recording")).toBe(false);
    f.node("region-x").value = "100";
    f.node("region-y").value = "50";
    f.node("region-w").value = "640";
    f.node("region-h").value = "360";
    f.node("region-confirm").click();
    await f.requested("recording");
    expect(f.recorder()?.state).toBe("recording");
    expect(f.node("region").hidden).toBe(true);
    const crop = f.drawings.find(
      (draw) => (draw[0] as { srcObject: Stream }).srcObject === f.stream,
    );
    expect(crop?.slice(1, 5)).toEqual([100, 50, 640, 360]);
    f.command("stop");
    await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
    expect(f.track.stopped).toBe(1);
  });

  it("composites the camera over the cropped region stream", async () => {
    const cameraTrack = new Track();
    const camera = new Stream([cameraTrack]);
    const f = setup({ camera });
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "region";
    f.node("camera").click();
    await f.changed("preview", "hidden", false);
    f.node("start").click();
    f.node("mic-off-confirm").click();
    await f.changed("region", "hidden", false);
    f.node("region-w").value = "400";
    f.node("region-h").value = "300";
    f.node("region-confirm").click();
    await f.requested("recording");
    expect(f.recorder()?.stream.getVideoTracks()).toEqual([f.compositeTrack]);
    const cropIndex = f.drawings.findIndex(
      (draw) => (draw[0] as { srcObject: Stream }).srcObject === f.stream,
    );
    const compositeIndex = f.drawings.findIndex(
      (draw) => (draw[0] as { srcObject: Stream }).srcObject === f.compositeStream,
    );
    expect(cropIndex).toBeGreaterThanOrEqual(0);
    expect(compositeIndex).toBeGreaterThan(cropIndex);
    expect(f.drawings[cropIndex]?.slice(1, 5)).toEqual([0, 0, 400, 300]);
    f.command("stop");
    await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
    expect(f.compositeTrack.stopped).toBe(1);
    expect(cameraTrack.stopped).toBe(1);
    expect(f.track.stopped).toBe(1);
  });

  it("clamps an invalid or out-of-bounds region rectangle to positive in-bounds integers", async () => {
    const f = setup();
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "region";
    f.node("start").click();
    f.node("mic-off-confirm").click();
    await f.changed("region", "hidden", false);
    f.node("region-x").value = "1200";
    f.node("region-y").value = "700";
    f.node("region-w").value = "500";
    f.node("region-h").value = "-5";
    f.node("region-confirm").click();
    await f.requested("recording");
    expect(f.node("region-w").value).toBe("500");
    expect(f.node("region-h").value).toBe("1");
    expect(f.node("region-x").value).toBe("780");
    expect(f.node("region-y").value).toBe("700");
    const crop = f.drawings.find(
      (draw) => (draw[0] as { srcObject: Stream }).srcObject === f.stream,
    );
    expect(crop?.slice(1, 5)).toEqual([780, 700, 500, 1]);
    f.command("stop");
    await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
  });

  it("cancels region selection without starting a recorder, upload, or alternate capture", async () => {
    const f = setup();
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "region";
    f.node("start").click();
    f.node("mic-off-confirm").click();
    await f.changed("region", "hidden", false);
    f.node("region-cancel").click();
    await f.track.stoppedSignal.promise;
    expect(f.track.stopped).toBe(1);
    expect(f.node("region").hidden).toBe(true);
    expect(f.recorder()).toBeUndefined();
    expect(f.requests.some((request) => request.command === "recording")).toBe(false);
    expect(f.requests.some((request) => request.command === "upload")).toBe(false);
    expect(f.node("start").disabled).toBe(false);
    expect(f.node("setup").inert).toBe(false);
  });

  it("cancels region selection with Escape without closing the recorder", async () => {
    const f = setup();
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "region";
    f.node("start").click();
    f.node("mic-off-confirm").click();
    await f.changed("region", "hidden", false);
    f.escape();
    await f.track.stoppedSignal.promise;
    expect(f.node("region").hidden).toBe(true);
    expect(f.requests.some((request) => request.command === "close")).toBe(false);
    expect(f.recorder()).toBeUndefined();
    expect(f.node("start").disabled).toBe(false);
  });

  it("converts a CSS-scaled preview drag into source-pixel region coordinates", async () => {
    const f = setup({ regionVideoRect: { left: 0, top: 0, width: 640, height: 360 } });
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "region";
    f.node("start").click();
    f.node("mic-off-confirm").click();
    await f.changed("region", "hidden", false);
    const stage = f.node("region-stage");
    stage.onpointerdown?.({ clientX: 64, clientY: 36, pointerId: 1, preventDefault() {} });
    stage.onpointerup?.({ clientX: 320, clientY: 180, pointerId: 1 });
    expect(f.node("region-x").value).toBe("128");
    expect(f.node("region-y").value).toBe("72");
    expect(f.node("region-w").value).toBe("512");
    expect(f.node("region-h").value).toBe("288");
    f.node("region-confirm").click();
    await f.requested("recording");
    const crop = f.drawings.find(
      (draw) => (draw[0] as { srcObject: Stream }).srcObject === f.stream,
    );
    expect(crop?.slice(1, 5)).toEqual([128, 72, 512, 288]);
    f.command("stop");
    await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
  });

  it("closes and releases an open region selection when the account is revoked", async () => {
    const f = setup();
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "region";
    f.node("start").click();
    f.node("mic-off-confirm").click();
    await f.changed("region", "hidden", false);
    f.command("revoke");
    await f.track.stoppedSignal.promise;
    expect(f.track.stopped).toBe(1);
    expect(f.node("region").hidden).toBe(true);
    expect(f.recorder()).toBeUndefined();
    expect(f.requests.some((request) => request.command === "recording")).toBe(false);
    expect(f.requests.some((request) => request.command === "upload")).toBe(false);
    expect(f.node("start").disabled).toBe(false);
    expect(f.node("error").textContent).toContain("account or workspace changed");
  });

  it("ignores a stale region confirmation or cancel after revocation", async () => {
    const f = setup();
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "region";
    f.node("start").click();
    f.node("mic-off-confirm").click();
    await f.changed("region", "hidden", false);
    f.command("revoke");
    await f.track.stoppedSignal.promise;
    f.node("region-confirm").click();
    f.node("region-cancel").click();
    await Promise.resolve();
    expect(f.recorder()).toBeUndefined();
    expect(f.requests.some((request) => request.command === "recording")).toBe(false);
    expect(f.requests.some((request) => request.command === "upload")).toBe(false);
    expect(f.track.stopped).toBe(1);
    expect(f.node("start").disabled).toBe(false);
  });

  it("leaves a denied region capture stopped without retry or alternate capture route", async () => {
    const permission = Promise.withResolvers<Stream>();
    const f = setup({ permission: permission.promise });
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "region";
    f.node("start").click();
    f.node("mic-off-confirm").click();
    await f.requested("select");
    permission.reject(new Error("QA region permission denied"));
    await f.changed("error", "textContent", "QA region permission denied");
    expect(f.node("region").hidden).toBe(true);
    expect(f.recorder()).toBeUndefined();
    expect(f.requests.some((request) => request.command === "recording")).toBe(false);
    expect(f.requests.some((request) => request.command === "upload")).toBe(false);
    expect(f.node("start").disabled).toBe(false);
  });

  it("requests screen sources for region capture", async () => {
    const f = setup();
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "region";
    f.node("mode").onchange?.();
    await Promise.resolve();
    const sources = f.requests.filter((request) => request.command === "sources");
    expect(sources.at(-1)?.payload).toEqual({ kind: "screen" });
  });

  it("durably queues live chunks before sending the completed recording for upload", async () => {
    const first = Promise.withResolvers<unknown>();
    const f = setup({
      nativeUi: true,
      appendCapture: async (payload) =>
        Number(payload?.sequence) === 0
          ? first.promise
          : { nextSequence: Number(payload?.sequence) + 1 },
    });
    await f.changed("source", "value", "screen:qa");
    f.confirmStart();
    await f.requested("recording");
    f.advance(1000);
    f.recorder()!.emitChunk(12);
    const chunk = await f.requested("appendCapture");
    expect(chunk.payload?.sequence).toBe(0);
    expect(new Uint8Array(chunk.payload?.bytes as ArrayBuffer).byteLength).toBe(12);
    f.command("stop");
    await Promise.resolve();
    expect(f.requests.some((r) => r.command === "upload")).toBe(false);
    first.resolve({ nextSequence: 1 });
    await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
    expect(
      f.requests.filter((r) => r.command === "appendCapture").map((r) => r.payload?.sequence),
    ).toEqual([0, 1]);
    const uploaded = await f.requested("upload");
    expect(new Uint8Array(uploaded.payload?.bytes as ArrayBuffer).byteLength).toBe(24);
  });
  it("turns off only the camera when its bubble closes during screen recording", async () => {
    const cameraTrack = new Track();
    const camera = new Stream([cameraTrack]);
    const f = setup({ camera });
    await f.changed("source", "value", "screen:qa");
    f.node("camera").click();
    await f.changed("preview", "hidden", false);
    f.confirmStart();
    await f.requested("recording");
    f.command("camera-off");
    await Promise.resolve();
    expect(cameraTrack.readyState).toBe("ended");
    expect(f.track.readyState).toBe("live");
    expect(f.compositeTrack.readyState).toBe("live");
    f.drawings.length = 0;
    for (const tick of f.intervals.values()) tick();
    expect(
      f.drawings.some((draw) => (draw[0] as { srcObject?: Stream }).srcObject === camera),
    ).toBe(false);
    f.command("stop");
    await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
  });
  it("keeps the normal screen and camera flow unchanged when Region is not selected", async () => {
    const cameraTrack = new Track();
    const camera = new Stream([cameraTrack]);
    const f = setup({ camera });
    await f.changed("source", "value", "screen:qa");
    f.node("camera").click();
    await f.changed("preview", "hidden", false);
    f.confirmStart();
    await f.requested("recording");
    expect(f.node("region").hidden).toBe(true);
    expect(f.recorder()?.stream.getVideoTracks()).toEqual([f.compositeTrack]);
    f.command("stop");
    await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
    expect((await f.requested("upload")).payload?.hasCamera).toBe(true);
  });
  it("does not guess a capture size or record before region metadata is available", async () => {
    const f = setup();
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "region";
    f.node("region-video").videoWidth = 0;
    f.node("region-video").videoHeight = 0;
    f.track.getSettings = () => ({ width: 0, height: 0, deviceId: "qa-screen" });
    f.confirmStart();
    await f.changed("region", "hidden", false);
    f.node("region-confirm").click();
    await Promise.resolve();
    await Promise.resolve();
    expect(f.recorder()).toBeUndefined();
    expect(f.requests.some((request) => request.command === "recording")).toBe(false);
    expect(f.node("region").hidden).toBe(false);
    expect(f.node("region-error").hidden).toBe(false);
    f.node("region-cancel").click();
    await f.track.stoppedSignal.promise;
  });

  it.each(["confirm", "cancel"] as const)(
    "ignores an old region %s handler during a later selection",
    async (action) => {
      const f = setup();
      await f.changed("source", "value", "screen:qa");
      f.node("mode").value = "region";
      f.confirmStart();
      await f.changed("region", "hidden", false);
      const oldHandler = f.node(`region-${action}`).onclick;
      f.node("region-cancel").click();
      await f.track.stoppedSignal.promise;
      f.confirmStart();
      await f.changed("region", "hidden", false);
      oldHandler?.();
      await Promise.resolve();
      await Promise.resolve();
      expect(f.recorder()).toBeUndefined();
      expect(f.node("region").hidden).toBe(false);
      expect(f.requests.some((request) => request.command === "recording")).toBe(false);
      f.node("region-cancel").click();
    },
  );

  it("uses preview pixel dimensions when track settings disagree", async () => {
    const f = setup();
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "region";
    f.track.getSettings = () => ({ width: 640, height: 360, deviceId: "qa-screen" });
    f.confirmStart();
    await f.changed("region", "hidden", false);
    f.node("region-x").value = "100";
    f.node("region-y").value = "50";
    f.node("region-w").value = "200";
    f.node("region-h").value = "100";
    f.node("region-confirm").click();
    await f.requested("recording");
    const crop = f.drawings.find(
      (draw) => (draw[0] as { srcObject: Stream }).srcObject === f.stream,
    );
    expect(crop?.slice(1, 5)).toEqual([100, 50, 200, 100]);
    f.command("stop");
    await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
  });

  it("uses preview dimensions and the exact confirmed rect when track settings are absent", async () => {
    const f = setup();
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "region";
    f.track.getSettings = () => ({ deviceId: "qa-screen" });
    f.confirmStart();
    await f.changed("region", "hidden", false);
    f.node("region-x").value = "100";
    f.node("region-y").value = "50";
    f.node("region-w").value = "200";
    f.node("region-h").value = "100";
    f.node("region-confirm").click();
    await f.requested("recording");
    const crop = f.drawings.find(
      (draw) => (draw[0] as { srcObject: Stream }).srcObject === f.stream,
    );
    expect(crop?.slice(1, 5)).toEqual([100, 50, 200, 100]);
    expect(f.recorder()?.stream.getVideoTracks()).not.toContain(f.track);
    f.command("stop");
    await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
  });

  it("uses preview dimensions when settings report a larger source frame", async () => {
    const f = setup();
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "region";
    f.track.getSettings = () => ({ width: 2560, height: 1440, deviceId: "qa-screen" });
    f.confirmStart();
    await f.changed("region", "hidden", false);
    f.node("region-x").value = "100";
    f.node("region-y").value = "50";
    f.node("region-w").value = "200";
    f.node("region-h").value = "100";
    f.node("region-confirm").click();
    await f.requested("recording");
    const crop = f.drawings.find(
      (draw) => (draw[0] as { srcObject: Stream }).srcObject === f.stream,
    );
    expect(crop?.slice(1, 5)).toEqual([100, 50, 200, 100]);
    f.command("stop");
    await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
  });

  it("crops a decoded 320x180 preview 1:1 when settings are missing and reports its dimensions", async () => {
    const f = setup({ sourceSize: { width: 320, height: 180 } });
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "region";
    f.track.getSettings = () => ({ deviceId: "qa-screen" });
    f.confirmStart();
    await f.changed("region", "hidden", false);
    f.node("region-w").value = "100";
    f.node("region-h").value = "80";
    f.node("region-confirm").click();
    await f.requested("recording");
    const crop = f.drawings.find(
      (draw) => (draw[0] as { srcObject: Stream }).srcObject === f.stream,
    );
    expect(crop?.slice(1, 5)).toEqual([0, 0, 100, 80]);
    f.command("stop");
    const upload = await f.requested("upload");
    expect(upload.payload).toMatchObject({ width: 100, height: 80 });
  });

  it("waits for decoded metadata before allowing region confirmation", async () => {
    const f = setup({ sourceSize: { width: 320, height: 180 } });
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "region";
    f.node("region-video").videoWidth = 0;
    f.node("region-video").videoHeight = 0;
    f.track.getSettings = () => ({ deviceId: "qa-screen" });
    f.confirmStart();
    await f.changed("region", "hidden", false);
    f.node("region-confirm").click();
    await Promise.resolve();
    await Promise.resolve();
    expect(f.recorder()).toBeUndefined();
    expect(f.requests.some((request) => request.command === "recording")).toBe(false);
    expect(f.node("region").hidden).toBe(false);
    expect(f.node("region-error").hidden).toBe(false);
    f.node("region-video").videoWidth = 320;
    f.node("region-video").videoHeight = 180;
    f.node("region-video").dispatch("loadedmetadata");
    expect(f.node("region-w").value).toBe("320");
    expect(f.node("region-h").value).toBe("180");
    f.node("region-confirm").click();
    await f.requested("recording");
    expect(f.recorder()?.state).toBe("recording");
    f.command("stop");
    await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
  });

  it("fails closed when region metadata never arrives before the bounded deadline", async () => {
    const f = setup({ sourceSize: { width: 0, height: 0 } });
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "region";
    f.track.getSettings = () => ({ deviceId: "qa-screen" });
    f.confirmStart();
    await f.changed("region", "hidden", false);
    f.advance(5000);
    await f.changed(
      "error",
      "textContent",
      "The screen preview did not become ready in time. Try again.",
    );
    expect(f.node("region").hidden).toBe(true);
    expect(f.recorder()).toBeUndefined();
    expect(f.requests.some((request) => request.command === "recording")).toBe(false);
    expect(f.requests.some((request) => request.command === "upload")).toBe(false);
    expect(f.node("start").disabled).toBe(false);
    expect(f.node("setup").inert).toBe(false);
  });

  it("fails closed when the preview cannot play", async () => {
    const f = setup({ previewPlay: () => Promise.reject(new Error("QA preview failed")) });
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "region";
    f.confirmStart();
    await f.changed("error", "textContent", "QA preview failed");
    expect(f.node("region").hidden).toBe(true);
    expect(f.recorder()).toBeUndefined();
    expect(f.requests.some((request) => request.command === "recording")).toBe(false);
    expect(f.requests.some((request) => request.command === "upload")).toBe(false);
    expect(f.node("start").disabled).toBe(false);
  });

  it("fails closed when the screen source ends while the selector is open", async () => {
    const f = setup();
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "region";
    f.confirmStart();
    await f.changed("region", "hidden", false);
    f.track.end();
    await f.changed("error", "textContent", "The screen source ended before recording started.");
    expect(f.node("region").hidden).toBe(true);
    expect(f.recorder()).toBeUndefined();
    expect(f.requests.some((request) => request.command === "recording")).toBe(false);
    expect(f.requests.some((request) => request.command === "upload")).toBe(false);
    expect(f.node("start").disabled).toBe(false);
  });

  it("stops a region recording through the retained-chunk flow when the screen source ends", async () => {
    const f = setup();
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "region";
    f.confirmStart();
    await f.changed("region", "hidden", false);
    f.node("region-w").value = "200";
    f.node("region-h").value = "100";
    f.node("region-confirm").click();
    await f.requested("recording");
    expect(f.recorder()?.state).toBe("recording");
    f.track.end();
    await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
    expect(f.recorder()?.state).toBe("inactive");
    expect(f.requests.filter((request) => request.command === "upload")).toHaveLength(1);
  });

  it("stops a camera-composited region recording when the screen source ends", async () => {
    const cameraTrack = new Track();
    const camera = new Stream([cameraTrack]);
    const f = setup({ camera });
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "region";
    f.node("camera").click();
    await f.changed("preview", "hidden", false);
    f.confirmStart();
    await f.changed("region", "hidden", false);
    f.node("region-w").value = "200";
    f.node("region-h").value = "100";
    f.node("region-confirm").click();
    await f.requested("recording");
    expect(f.recorder()?.state).toBe("recording");
    f.track.end();
    await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
    expect(f.recorder()?.state).toBe("inactive");
    expect(f.requests.filter((request) => request.command === "upload")).toHaveLength(1);
  });

  it("stops a region recording when the decoded source resolution changes after confirmation", async () => {
    const f = setup({ sourceSize: { width: 320, height: 180 } });
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "region";
    f.track.getSettings = () => ({ deviceId: "qa-screen" });
    f.confirmStart();
    await f.changed("region", "hidden", false);
    f.node("region-confirm").click();
    await f.requested("recording");
    expect(f.recorder()?.state).toBe("recording");
    const source = f.videos[0]!;
    source.videoWidth = 640;
    source.videoHeight = 360;
    f.runIntervals();
    await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
    expect(f.recorder()?.state).toBe("inactive");
    expect(f.requests.filter((request) => request.command === "upload")).toHaveLength(1);
    expect(f.node("error").hidden).toBe(false);
  });

  it("uses screen-or-window wording when a window source is missing", async () => {
    const f = setup();
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "window";
    f.node("source").value = "";
    f.node("start").click();
    f.node("mic-off-confirm").click();
    await f.changed("error", "textContent", "Choose a screen or window before recording.");
    expect(f.recorder()).toBeUndefined();
    expect(f.requests.some((request) => request.command === "recording")).toBe(false);
  });

  it("keeps a decoded region selection open beyond the metadata deadline", async () => {
    const f = setup();
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "region";
    f.confirmStart();
    await f.changed("region", "hidden", false);
    expect(f.node("region-w").value).toBe("1280");
    f.advance(5001);
    await Promise.resolve();
    expect(f.node("region").hidden).toBe(false);
    expect(f.recorder()).toBeUndefined();
    expect(f.node("error").hidden).toBe(true);
    f.node("region-cancel").click();
  });
  // The source keeps its camera row on when the preview cannot open and explains the failure in its banner
  // (cameraError); measured against the reference capture of the camera-blocked popover, whose row still reads
  // "Default camera". Our engine used to leave the toggle off, so the row read an off "Camera".
  it("keeps the camera row on when the preview cannot open", async () => {
    const denied = Object.assign(new Error("Permission denied"), { name: "NotAllowedError" });
    const f = setup({ permission: Promise.reject(denied) });
    // Turning the camera on is what fails; the row must come back on, with the failure explained in the banner.
    f.node("camera").click();
    await f.changed("error", "hidden", false);
    expect(f.node("camera").getAttribute("aria-pressed")).toBe("true");
  });

  it("ignores a previous source ended callback during a newer camera capture", async () => {
    const f = setup({ camera: new Stream([new Track()]) });
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "region";
    f.confirmStart();
    await f.changed("region", "hidden", false);
    f.node("region-confirm").click();
    await f.requested("recording");
    const oldEnded = Array.from(f.track.endedListeners)[0];
    expect(oldEnded).toBeTypeOf("function");
    f.command("stop");
    await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
    f.node("mode").value = "camera";
    f.confirmStart();
    await f.requested("recording", 2);
    oldEnded?.();
    await Promise.resolve();
    expect(f.recorder()?.state).toBe("recording");
    f.command("stop");
    await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
  });
  it("does not allow region confirmation until the preview play promise resolves and a frame is decoded", async () => {
    const play = Promise.withResolvers<void>();
    const f = setup({
      sourceSize: { width: 320, height: 180 },
      previewPlay: () => play.promise,
    });
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "region";
    f.node("region-video").readyState = 1;
    f.track.getSettings = () => ({ deviceId: "qa-screen" });
    f.confirmStart();
    await f.changed("region", "hidden", false);
    f.node("region-confirm").click();
    await Promise.resolve();
    await Promise.resolve();
    expect(f.recorder()).toBeUndefined();
    expect(f.requests.some((request) => request.command === "recording")).toBe(false);
    expect(f.node("region").hidden).toBe(false);
    expect(f.node("region-error").hidden).toBe(false);
    play.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(f.recorder()).toBeUndefined();
    f.node("region-video").readyState = 4;
    f.node("region-video").dispatch("loadeddata");
    expect(f.node("region-w").value).toBe("320");
    expect(f.node("region-h").value).toBe("180");
    f.node("region-confirm").click();
    await f.requested("recording");
    expect(f.recorder()?.state).toBe("recording");
    f.command("stop");
    await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
  });

  it("waits for a decoded crop frame without throwing during metadata-only readiness", async () => {
    const f = setup();
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "region";
    f.confirmStart();
    await f.changed("region", "hidden", false);
    f.node("region-confirm").click();
    await f.requested("recording");
    const source = f.videos[0]!;
    const before = f.drawings.length;
    source.readyState = 1;
    expect(() => f.runIntervals()).not.toThrow();
    expect(f.drawings).toHaveLength(before);
    source.readyState = 4;
    f.runIntervals();
    expect(f.drawings.length).toBeGreaterThan(before);
    expect(f.recorder()?.state).toBe("recording");
    f.command("stop");
    await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
  });

  it("cancels an open ready region selection on host hide and releases the display stream", async () => {
    const f = setup();
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "region";
    f.confirmStart();
    await f.changed("region", "hidden", false);
    f.command("hide");
    await f.track.stoppedSignal.promise;
    expect(f.track.stopped).toBe(1);
    expect(f.node("region").hidden).toBe(true);
    expect(f.node("start").disabled).toBe(false);
    expect(f.node("error").hidden).toBe(true);
    expect(f.recorder()).toBeUndefined();
    expect(f.requests.some((request) => request.command === "recording")).toBe(false);
    expect(f.requests.some((request) => request.command === "upload")).toBe(false);
    expect(f.requests.some((request) => request.command === "idle")).toBe(false);
  });

  it("cancels a pending region preview on host hide and ignores a late decoded frame", async () => {
    const play = Promise.withResolvers<void>();
    const f = setup({ sourceSize: { width: 320, height: 180 }, previewPlay: () => play.promise });
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "region";
    f.node("region-video").videoWidth = 0;
    f.node("region-video").videoHeight = 0;
    f.track.getSettings = () => ({ deviceId: "qa-screen" });
    f.confirmStart();
    await f.changed("region", "hidden", false);
    f.command("hide");
    await f.track.stoppedSignal.promise;
    expect(f.node("region").hidden).toBe(true);
    play.resolve();
    await Promise.resolve();
    await Promise.resolve();
    f.node("region-video").videoWidth = 320;
    f.node("region-video").videoHeight = 180;
    f.node("region-video").dispatch("loadedmetadata");
    await Promise.resolve();
    expect(f.recorder()).toBeUndefined();
    expect(f.requests.some((request) => request.command === "recording")).toBe(false);
    expect(f.node("region").hidden).toBe(true);
  });

  it("rejects blank region dimensions inline and keeps the inputs editable until corrected", async () => {
    const f = setup();
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "region";
    f.confirmStart();
    await f.changed("region", "hidden", false);
    f.node("region-w").value = "";
    expect(() => f.node("region-w").onchange?.()).not.toThrow();
    expect(f.node("region").hidden).toBe(false);
    f.node("region-confirm").click();
    await Promise.resolve();
    await Promise.resolve();
    expect(f.recorder()).toBeUndefined();
    expect(f.requests.some((request) => request.command === "recording")).toBe(false);
    expect(f.node("region").hidden).toBe(false);
    expect(f.node("region-error").hidden).toBe(false);
    f.node("region-h").value = "";
    f.node("region-confirm").click();
    await Promise.resolve();
    await Promise.resolve();
    expect(f.recorder()).toBeUndefined();
    expect(f.node("region").hidden).toBe(false);
    expect(f.node("region-error").hidden).toBe(false);
    f.node("region-w").value = "200";
    f.node("region-h").value = "100";
    f.node("region-confirm").click();
    await f.requested("recording");
    expect(f.recorder()?.state).toBe("recording");
    expect(f.node("region").hidden).toBe(true);
    f.command("stop");
    await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
  });

  it("preserves an explicit capture while an operating-system chooser temporarily hides preparation", async () => {
    const permission = Promise.withResolvers<Stream>();
    const f = setup({ permission: permission.promise });
    await f.changed("source", "value", "screen:qa");
    f.confirmStart();
    await f.captureRequested;
    f.command("hide");
    permission.resolve(f.stream);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(f.recorder()?.state).toBe("recording");
    f.command("stop");
    await f.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
  });
  it("keeps durable host retention but refuses retry when a revoked capture gets a generic host error", async () => {
    const opening = Promise.withResolvers<void>();
    const f = setup({
      recording: opening.promise,
      upload: async () => {
        throw new Error("Clips workspace changed; recording kept locally");
      },
    });
    await f.changed("source", "value", "screen:qa");
    f.confirmStart();
    await f.requested("recording");
    f.command("revoke");
    await f.changed("recovery", "hidden", false);
    opening.resolve();
    expect((await f.requested("upload")).payload?.bytes).toBeInstanceOf(ArrayBuffer);
    expect(f.node("retry").hidden).toBe(true);
    expect(f.node("copy").hidden).toBe(true);
    expect(f.node("start").disabled).toBe(true);
    expect(f.node("error").textContent).toContain("workspace changed");
  });
  it("does not accept a successful host reply after revocation before the retention request", async () => {
    const opening = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<{ url: string }>();
    const f = setup({ recording: opening.promise, upload: () => reply.promise });
    await f.changed("source", "value", "screen:qa");
    f.confirmStart();
    await f.requested("recording");
    f.command("revoke");
    const upload = await f.requested("upload");
    const settled = Promise.withResolvers<void>();
    const observe = () => {
      if (f.node("recovery").hidden && f.node("copy").hidden) return;
      f.node("recovery").listeners.delete(observe);
      f.node("copy").listeners.delete(observe);
      settled.resolve();
    };
    f.node("recovery").listeners.add(observe);
    f.node("copy").listeners.add(observe);
    reply.resolve({ url: "https://example.test/r/qa" });
    await settled.promise;
    opening.resolve();
    expect(upload.payload?.bytes).toBeInstanceOf(ArrayBuffer);
    expect(f.node("recovery").hidden).toBe(false);
    expect(f.node("copy").hidden).toBe(true);
    expect(f.node("retry").hidden).toBe(true);
    expect(f.node("message").textContent).not.toBe("Recording uploaded. Your clip is ready.");
  });
  it("keeps Save hidden when a revoked stopped upload rejects late", async () => {
    const reply = Promise.withResolvers<{ url: string }>();
    const f = setup({ upload: () => reply.promise });
    await f.changed("source", "value", "screen:qa");
    f.confirmStart();
    await f.requested("recording");
    f.advance(1000);
    f.command("stop");
    await f.requested("upload");
    f.command("revoke");
    reply.reject(new Error("QA late upload failure"));
    await f.changed("recovery", "hidden", false);
    expect(f.node("save").hidden).toBe(true);
    expect(f.node("retry").hidden).toBe(true);
  });
  it("ignores a pending local save after its capture is discarded", async () => {
    const save = Promise.withResolvers<{ status: string }>();
    const f = setup({
      upload: async () => {
        throw new Error("QA upload failure");
      },
      saveLocal: () => save.promise,
    });
    await f.changed("source", "value", "screen:qa");
    f.confirmStart();
    await f.requested("recording");
    f.advance(1000);
    f.command("stop");
    await f.changed("recovery", "hidden", false);
    const pending = f.node("save-copy").click();
    await f.node("discard-saved").click();
    expect(f.node("message").textContent).toBe("Recording discarded.");
    save.resolve({ status: "saved" });
    await pending;
    expect(f.node("message").textContent).toBe("Recording discarded.");
    expect(f.node("save").hidden).toBe(true);
    expect(f.node("error").hidden).toBe(true);
  });
  it("ignores a pending local save after the completed recorder is closed", async () => {
    const save = Promise.withResolvers<{ status: string }>();
    const f = setup({ saveLocal: () => save.promise });
    await f.changed("source", "value", "screen:qa");
    f.confirmStart();
    await f.requested("recording");
    f.advance(1000);
    f.command("stop");
    await f.changed("copy", "hidden", false);
    const pending = f.node("save-copy").click();
    f.node("close").click();
    await f.requested("close");
    save.resolve({ status: "saved" });
    await pending;
    expect(f.node("message").textContent).not.toBe("Local copy saved.");
    expect(f.node("save").hidden).toBe(true);
  });
  it("clears a local-save error after a successful retry without retrying upload", async () => {
    let saves = 0;
    const f = setup({
      upload: async () => {
        throw new Error("QA upload failure");
      },
      saveLocal: async () => {
        if (++saves === 1) throw new Error("QA local save failed");
        return { status: "saved" };
      },
    });
    await f.changed("source", "value", "screen:qa");
    f.confirmStart();
    await f.requested("recording");
    f.advance(1000);
    f.command("stop");
    await f.changed("recovery", "hidden", false);
    await f.node("save-copy").click();
    expect(f.node("error").hidden).toBe(false);
    await f.node("save-copy").click();
    expect(f.node("message").textContent).toBe("Local copy saved.");
    expect(f.node("error").hidden).toBe(true);
    expect(f.node("recovery").hidden).toBe(false);
    expect(f.requests.filter((r) => r.command === "upload")).toHaveLength(1);
  });
  it("gives each capture its own Save disabled state and ignores an old finally", async () => {
    const first = Promise.withResolvers<{ status: string }>();
    const second = Promise.withResolvers<{ status: string }>();
    let saves = 0;
    const f = setup({ saveLocal: () => (++saves === 1 ? first.promise : second.promise) });
    await f.changed("source", "value", "screen:qa");
    f.confirmStart();
    await f.requested("recording");
    f.advance(1000);
    f.command("stop");
    await f.changed("copy", "hidden", false);
    const old = f.node("save-copy").click();
    expect(f.node("save-copy").disabled).toBe(true);
    f.confirmStart();
    await f.requested("recording", 2);
    f.advance(1000);
    f.command("stop");
    await f.changed("copy", "hidden", false);
    expect(f.node("save-copy").disabled).toBe(false);
    const current = f.node("save-copy").click();
    expect(f.node("save-copy").disabled).toBe(true);
    first.resolve({ status: "saved" });
    await old;
    expect(f.node("save-copy").disabled).toBe(true);
    second.resolve({ status: "saved" });
    await current;
    expect(f.node("save-copy").disabled).toBe(false);
  });
  it("hides Retry and Save when an already-retained capture is revoked", async () => {
    const f = setup({
      upload: async () => {
        throw new Error("QA upload failure");
      },
    });
    await f.changed("source", "value", "screen:qa");
    f.confirmStart();
    await f.requested("recording");
    f.advance(1000);
    f.command("stop");
    await f.changed("recovery", "hidden", false);
    const retained = (await f.requested("upload")).payload?.bytes;
    expect(retained).toBeInstanceOf(ArrayBuffer);
    f.command("revoke");
    expect(f.node("retry").hidden).toBe(true);
    expect(f.node("save").hidden).toBe(true);
    expect(f.requests.filter((r) => r.command === "upload")).toHaveLength(1);
  });
  it("reports an unconfirmed local-save reply rather than silently accepting it", async () => {
    const f = setup({ saveLocal: async () => undefined });
    await f.changed("source", "value", "screen:qa");
    f.confirmStart();
    await f.requested("recording");
    f.advance(1000);
    f.command("stop");
    await f.changed("copy", "hidden", false);
    await f.node("save-copy").click();
    expect(f.node("error").hidden).toBe(false);
    expect(f.node("message").textContent).not.toBe("Local copy saved.");
  });

  it("syncs the corner camera preview bubble on toggle, device switch, refreshState, and camera-off while idle", async () => {
    const camTrack1 = new Track("video");
    camTrack1.getSettings = () => ({ width: 1280, height: 720, deviceId: "cam-1" });
    const f = setup({
      nativeUi: true,
      camera: new Stream([camTrack1]),
    });
    // First camera click enables preview bubble for cam-1.
    await f.changed("source", "value", "screen:qa");
    f.node("camera").click();
    const opened = await f.requested("cameraPreview");
    expect(opened.payload).toEqual({ enabled: true, cameraDeviceId: "cam-1" });
    expect(f.node("camera").getAttribute("aria-pressed")).toBe("true");

    // Switching camera device stops the previous track and updates the preview bubble.
    camTrack1.getSettings = () => ({ width: 1280, height: 720, deviceId: "cam-2" });
    f.node("camera-device").value = "cam-2";
    f.node("camera-device").onchange?.();
    const switched = await f.requested("cameraPreview", 2);
    expect(switched.payload).toEqual({ enabled: true, cameraDeviceId: "cam-2" });

    // refreshState while idle re-syncs the preview bubble so reopening/showing never misses it.
    f.command("refreshState");
    const refreshed = await f.requested("cameraPreview", 3);
    expect(refreshed.payload).toEqual({ enabled: true, cameraDeviceId: "cam-2" });

    // Clicking close/turn-off on the corner bubble sends camera-off even when idle (no active recorder).
    f.command("camera-off");
    const closed = await f.requested("cameraPreview", 4);
    expect(closed.payload).toEqual({ enabled: false });
    expect(camTrack1.stopped).toBe(1);
    expect(f.node("camera").getAttribute("aria-pressed")).toBe("false");
    expect((f.node("preview") as unknown as { srcObject: unknown }).srcObject).toBeNull();
  });

  it("stops camera, microphone, and screen capture tracks on idle and region hide without affecting active recordings", async () => {
    const camTrack = new Track("video");
    const micTrack = new Track("audio");
    const displayTrack = new Track("video");
    const f = setup({
      nativeUi: true,
      camera: new Stream([camTrack, micTrack]),
      display: () => new Stream([displayTrack]),
    });
    await f.changed("source", "value", "screen:qa");
    f.node("camera").click();
    await f.requested("cameraPreview");
    f.node("mic").click();
    await f.changed("mic-label", "textContent", "Microphone level");

    // Dismissing while idle stops both camera and mic tracks and closes the preview bubble.
    f.command("hide");
    const closed = await f.requested("cameraPreview", 2);
    expect(closed.payload).toEqual({ enabled: false });
    expect(camTrack.stopped).toBe(1);
    expect(micTrack.stopped).toBe(1);
    expect(f.node("camera").getAttribute("aria-pressed")).toBe("false");
    expect(f.node("mic").getAttribute("aria-pressed")).toBe("false");
    expect((f.node("preview") as unknown as { srcObject: unknown }).srcObject).toBeNull();

    // Hiding during an active recording must NOT stop any live capture tracks.
    const liveDisplay = new Track("video");
    const liveCam = new Track("video");
    const liveMic = new Track("audio");
    const f2 = setup({
      nativeUi: true,
      camera: new Stream([liveCam, liveMic]),
      display: () => new Stream([liveDisplay]),
    });
    await f2.changed("source", "value", "screen:qa");
    f2.node("camera").click();
    await f2.requested("cameraPreview");
    f2.node("mic").click();
    await f2.changed("mic-label", "textContent", "Microphone level");
    f2.node("start").click();
    await f2.requested("recording");
    expect(f2.recorder()?.state).toBe("recording");

    f2.command("hide");
    expect(f2.recorder()?.state).toBe("recording");
    expect(liveDisplay.stopped).toBe(0);
    expect(liveCam.stopped).toBe(0);
    expect(liveMic.stopped).toBe(0);
    f2.command("stop");
    await f2.changed("message", "textContent", "Recording uploaded. Your clip is ready.");
    expect(liveDisplay.stopped).toBe(1);
    expect(liveCam.stopped).toBe(1);
    expect(liveMic.stopped).toBe(1);
  });

  it("stops the active screen preview stream when hidden during region selection", async () => {
    const displayTrack = new Track("video");
    const region = Promise.withResolvers<unknown>();
    const f = setup({
      nativeUi: true,
      region: region.promise,
      display: () => new Stream([displayTrack]),
    });
    await f.changed("source", "value", "screen:qa");
    f.node("mode").value = "region";
    f.confirmStart();
    await f.requested("selectRegion");
    expect(displayTrack.stopped).toBe(0);

    f.command("hide");
    expect(displayTrack.stopped).toBe(1);
    expect((f.node("region-video") as unknown as { srcObject: unknown }).srcObject).toBeNull();
    region.resolve(false);
  });
});
