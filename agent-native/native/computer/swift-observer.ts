import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";

export type Observation =
  | { status: "unavailable"; reason: string }
  | {
      status: "ok";
      pid: number;
      bundleId: string;
      matches: { role: string; text: string }[];
      truncated: boolean;
      visited: number;
      sha256: string;
    };

/** The caller must supply a trusted, already-running app identity and a non-sensitive marker. */
export async function observeWithSwift(options: {
  executable: string;
  pid: number;
  bundleId: string;
  marker: string;
  signal?: AbortSignal;
}): Promise<Observation> {
  if (
    !NodePath.isAbsolute(options.executable) ||
    !Number.isSafeInteger(options.pid) ||
    options.pid <= 1 ||
    !/^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(options.bundleId) ||
    !options.marker.trim() ||
    options.marker.length > 1000
  )
    throw new Error("Invalid observation target");
  const raw = await new Promise<string>((resolve, reject) => {
    NodeChildProcess.execFile(
      options.executable,
      [String(options.pid), options.bundleId, options.marker],
      {
        timeout: 10000,
        maxBuffer: 1024 * 1024,
        signal: options.signal,
        env: { PATH: "/usr/bin:/bin" },
      },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid observer response");
  const record = value as Record<string, unknown>;
  if (
    record.status === "unavailable" &&
    typeof record.reason === "string" &&
    /^[a-z-]{1,64}$/.test(record.reason)
  )
    return { status: "unavailable", reason: record.reason };
  if (
    record.status !== "ok" ||
    record.pid !== options.pid ||
    record.bundleId !== options.bundleId ||
    typeof record.truncated !== "boolean" ||
    !Number.isSafeInteger(record.visited) ||
    (record.visited as number) < 1 ||
    (record.visited as number) > 5000 ||
    !Array.isArray(record.matches) ||
    record.matches.length > 5000 ||
    !record.matches.every(
      (match: unknown) =>
        !!match &&
        typeof match === "object" &&
        !Array.isArray(match) &&
        typeof (match as Record<string, unknown>).role === "string" &&
        (match as Record<string, unknown>).text === options.marker,
    )
  )
    throw new Error("Invalid observer response");
  return {
    status: "ok",
    pid: options.pid,
    bundleId: options.bundleId,
    matches: record.matches as { role: string; text: string }[],
    truncated: record.truncated,
    visited: record.visited as number,
    sha256: NodeCrypto.createHash("sha256").update(raw).digest("hex"),
  };
}
