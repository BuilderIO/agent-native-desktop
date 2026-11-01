// Agent-Native private helper bootstrap. No capture capabilities are registered here.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createInterface } from "node:readline";
import { readFileSync } from "node:fs";
const secret = readFileSync(3, "utf8").trim();
if (!/^[0-9a-f]{64}$/.test(secret)) process.exit(1);
const mac = (role: string, nonce: string) =>
  createHmac("sha256", secret).update(`${role}:${nonce}`).digest("hex");
const nonce = randomBytes(32).toString("hex");
console.log(JSON.stringify({ nonce, proof: mac("helper", nonce) }));
const input = createInterface({ input: process.stdin });
let authenticated = false;
input.on("line", (line) => {
  if (authenticated) {
    process.exit(1);
    return;
  }
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    process.exit(1);
    return;
  }
  if (!message || typeof message !== "object" || !("proof" in message)) {
    process.exit(1);
    return;
  }
  const expected = Buffer.from(mac("host", nonce), "hex");
  const proof =
    typeof message.proof === "string" && /^[0-9a-f]{64}$/.test(message.proof)
      ? Buffer.from(message.proof, "hex")
      : Buffer.alloc(0);
  if (proof.length !== expected.length || !timingSafeEqual(proof, expected)) {
    process.exit(1);
    return;
  }
  authenticated = true;
  console.log(JSON.stringify({ ready: mac("ready", nonce) }));
});
input.on("close", () => process.exit(0));
