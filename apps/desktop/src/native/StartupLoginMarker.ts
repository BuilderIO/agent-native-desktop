// oxlint-disable effecttsgo/node-builtin-import -- The main-process startup resolver requires persistence to finish synchronously before OS registration; asynchronous FileSystem cannot run through runSync.
import * as NodeFS from "node:fs";
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";

/** The startup resolver has a synchronous persistence contract. Complete the
 * private atomic write and flush before returning permission to register with the OS. */
export function persistStartupLoginMarker(file: string, version: string, launchAtLogin: boolean) {
  const directory = NodePath.dirname(file);
  NodeFS.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = NodePath.join(
    directory,
    `.${NodePath.basename(file)}.${NodeCrypto.randomUUID()}.tmp`,
  );
  let descriptor: number | undefined;
  let ownsTemporary = false;
  try {
    descriptor = NodeFS.openSync(temporary, "wx", 0o600);
    ownsTemporary = true;
    NodeFS.writeFileSync(descriptor, JSON.stringify({ version, launchAtLogin }), "utf8");
    NodeFS.fsyncSync(descriptor);
    const fileDescriptor = descriptor;
    descriptor = undefined;
    NodeFS.closeSync(fileDescriptor);
    NodeFS.renameSync(temporary, file);
    ownsTemporary = false;
    descriptor = NodeFS.openSync(directory, "r");
    NodeFS.fsyncSync(descriptor);
    const directoryDescriptor = descriptor;
    descriptor = undefined;
    NodeFS.closeSync(directoryDescriptor);
  } catch (error) {
    // A failed close can already have released its fd. Never retry it and risk
    // closing a reused descriptor; cleanup must retain the originating failure.
    try {
      if (descriptor !== undefined) NodeFS.closeSync(descriptor);
    } catch {
      // The save remains failed even when closing its failed write also fails.
    }
    try {
      // An exclusive-open failure never grants ownership of an existing file.
      if (ownsTemporary) NodeFS.unlinkSync(temporary);
    } catch {
      // Preserve the save error; a cleanup failure never makes registration safe.
    }
    throw error;
  }
}
