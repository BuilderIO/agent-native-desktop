/**
 * The chat client assumes two web APIs React Native lacks: AbortSignal.any, and
 * Response.body.pipeThrough(new TextDecoderStream()) to read the event stream.
 */
export function installAbortSignalAny() {
  if (typeof AbortSignal.any === "function") return;
  AbortSignal.any = (signals: Iterable<AbortSignal>) => {
    const controller = new AbortController();
    for (const signal of signals) {
      if (signal.aborted) {
        controller.abort(signal.reason);
        break;
      }
      signal.addEventListener("abort", () => controller.abort(signal.reason), { once: true });
    }
    return controller.signal;
  };
}

/** Event-stream responses get a body whose pipeThrough decodes UTF-8 itself. */
export function withDecodedEventStream(response: Response): Response {
  const body = response.body;
  if (!body || !response.headers.get("content-type")?.includes("text/event-stream")) {
    return response;
  }
  const decoded = {
    pipeThrough: () => ({
      getReader: () => {
        const reader = body.getReader();
        const decoder = new TextDecoder();
        return {
          read: async () => {
            const { value, done } = await reader.read();
            if (done) return { value: decoder.decode(), done: true as const };
            return { value: decoder.decode(value, { stream: true }), done: false as const };
          },
          cancel: (reason?: unknown) => reader.cancel(reason),
          releaseLock: () => reader.releaseLock(),
        };
      },
    }),
  };
  return new Proxy(response, {
    get(target, property) {
      if (property === "body") return decoded;
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export function installTextDecoderStreamMarker() {
  // Only constructed to be handed to pipeThrough above, which ignores it.
  (globalThis as { TextDecoderStream?: unknown }).TextDecoderStream ??=
    function TextDecoderStream() {};
}

/** The chat client calls URL.canParse, which React Native's URL leaves out. */
export function installUrlCanParse() {
  if (typeof URL.canParse === "function") return;
  URL.canParse = (url: string | URL, base?: string | URL) => {
    try {
      return new URL(url, base).href.length > 0;
    } catch {
      return false;
    }
  };
}

/**
 * The chat client reads window.location and registers window events for its AI-readiness check,
 * and throws on its first send when they are missing, as they are in React Native.
 */
export function installWindowEventStubs(origin: string) {
  const scope = globalThis as Record<string, unknown>;
  // Installed on first send rather than at startup so it cannot affect how the app loads itself.
  if (scope.location === undefined) scope.location = { href: `${origin}/`, origin };
  if (typeof scope.addEventListener !== "function") scope.addEventListener = () => {};
  if (typeof scope.removeEventListener !== "function") scope.removeEventListener = () => {};
  if (typeof scope.dispatchEvent !== "function") scope.dispatchEvent = () => true;
}
