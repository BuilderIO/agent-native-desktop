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
  (globalThis as { TextDecoderStream?: unknown }).TextDecoderStream ??= class {};
}

/**
 * The chat client builds status URLs from window.location and URL.canParse, which React Native
 * leaves out; without them its readiness probe fails before sending a request.
 */
export function installLocationAndUrlShims(origin: string) {
  const scope = globalThis as { location?: unknown };
  if (scope.location === undefined) scope.location = { href: `${origin}/`, origin };
  if (typeof URL.canParse !== "function") {
    URL.canParse = (url: string | URL, base?: string | URL) => {
      try {
        new URL(url, base);
        return true;
      } catch {
        return false;
      }
    };
  }
}
