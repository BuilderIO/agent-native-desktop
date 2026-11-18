import * as NodeCrypto from "node:crypto";
export async function evaluate(
  expression,
  {
    metro = "http://127.0.0.1:8091",
    bundleId = "com.t3tools.t3code.dev",
    deviceName = "iPhone Duo",
  } = {},
) {
  const targets = await fetch(metro + "/json/list", { signal: AbortSignal.timeout(10000) }).then(
    (r) => r.json(),
  );
  const target = targets.find((t) => t.appId === bundleId && t.deviceName === deviceName);
  if (!target) throw Error("Duo Hermes target unavailable");
  const ws = new WebSocket(target.webSocketDebuggerUrl, { headers: { origin: metro } });
  const key = JSON.stringify("__duoQa_" + NodeCrypto.randomUUID().replaceAll("-", ""));
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error("Hermes evaluation timed out")), 45000);
      const send = (id, expression) =>
        ws.send(
          JSON.stringify({
            id,
            method: "Runtime.evaluate",
            params: { expression, returnByValue: true },
          }),
        );
      ws.addEventListener("open", () =>
        send(
          1,
          `globalThis[${key}]={pending:true}; (async()=>(${expression}))().then(value=>{globalThis[${key}]={value}},()=>{globalThis[${key}]={error:true}}); true`,
        ),
      );
      ws.addEventListener("message", (e) => {
        const r = JSON.parse(e.data);
        if (!r.id) return;
        if (r.error || r.result?.exceptionDetails) {
          clearTimeout(timer);
          reject(Error("Hermes evaluation failed"));
          return;
        }
        if (r.id === 1) {
          send(2, `globalThis[${key}]`);
          return;
        }
        const v = r.result?.result?.value;
        if (v?.pending) {
          setTimeout(() => {
            if (ws.readyState === 1) send(2, `globalThis[${key}]`);
          }, 200);
          return;
        }
        clearTimeout(timer);
        if (v?.error) reject(Error("Duo runtime operation failed"));
        else resolve(v?.value);
      });
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        reject(Error("Hermes socket failed"));
      });
    });
  } finally {
    ws.close();
  }
}
