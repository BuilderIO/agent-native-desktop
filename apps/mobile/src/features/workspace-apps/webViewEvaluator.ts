/** Runs an expression inside a WebView page and resolves with its (JSON) result. */
export interface WebViewEvaluator {
  readonly evaluate: (expression: string) => Promise<unknown>;
  /** True when the message answered one of this evaluator's calls. */
  readonly handleMessage: (data: string) => boolean;
  /** The mounted page's injector; null while no page is mounted. */
  readonly attach: (inject: ((script: string) => void) | null) => void;
  readonly dispose: () => void;
}

interface Pending {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

const MESSAGE_TAG = "an-eval";

export function createWebViewEvaluator(timeoutMs = 12_000): WebViewEvaluator {
  let inject: ((script: string) => void) | null = null;
  let next = 0;
  const pending = new Map<number, Pending>();
  const settle = (id: number, finish: (entry: Pending) => void) => {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    clearTimeout(entry.timer);
    finish(entry);
  };
  return {
    evaluate: (expression) =>
      new Promise((resolve, reject) => {
        const id = ++next;
        const timer = setTimeout(
          () => settle(id, (entry) => entry.reject(new Error("The app page did not answer."))),
          timeoutMs,
        );
        pending.set(id, { resolve, reject, timer });
        if (inject === null) {
          settle(id, (entry) => entry.reject(new Error("The app page is not mounted.")));
          return;
        }
        inject(
          `(async()=>{var m=function(o){window.ReactNativeWebView.postMessage(JSON.stringify(Object.assign({t:${JSON.stringify(MESSAGE_TAG)},id:${id}},o)))};try{m({ok:true,value:await (${expression})})}catch(e){m({ok:false,message:String(e&&e.message||e)})}})();true;`,
        );
      }),
    handleMessage: (data) => {
      let message: unknown;
      try {
        message = JSON.parse(data);
      } catch {
        return false;
      }
      if (typeof message !== "object" || message === null) return false;
      const { t, id, ok, value, message: error } = message as Record<string, unknown>;
      if (t !== MESSAGE_TAG || typeof id !== "number") return false;
      settle(id, (entry) =>
        ok === true ? entry.resolve(value) : entry.reject(new Error(String(error ?? "failed"))),
      );
      return true;
    },
    attach: (next) => {
      inject = next;
    },
    dispose: () => {
      for (const id of pending.keys())
        settle(id, (entry) => entry.reject(new Error("The app page closed.")));
    },
  };
}
