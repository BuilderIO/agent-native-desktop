import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

import * as HostProcess from "@t3tools/shared/HostProcess";

import * as ProcessRunner from "../processRunner.ts";
import * as BrowserCredentials from "./BrowserCredentials.ts";

const ok = (stdout: string) => ({
  stdout,
  stderr: "",
  code: 0 as never,
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
});

const OP_LIST = JSON.stringify([
  {
    id: "item-1",
    title: "GitHub",
    additional_information: "octo",
    urls: [{ href: "https://github.com/login" }],
  },
  { id: "item-2", title: "Other", urls: [{ href: "https://example.org" }] },
  { id: "item-3", title: "No url" },
]);

const OP_FIELDS = JSON.stringify([
  { id: "username", label: "username", value: "octo" },
  { id: "password", label: "password", value: "s3cret-value" },
]);

/** A machine with 1Password signed in and no keychain items. */
const runner = (calls: string[][]) =>
  Layer.succeed(ProcessRunner.ProcessRunner, {
    run: (input) => {
      calls.push([input.command, ...input.args]);
      if (input.command === "op" && input.args[1] === "list") return Effect.succeed(ok(OP_LIST));
      if (input.command === "op" && input.args[1] === "get") return Effect.succeed(ok(OP_FIELDS));
      return Effect.succeed({ ...ok(""), code: 44 as never });
    },
  });

const layer = (calls: string[][] = []) =>
  BrowserCredentials.layer.pipe(
    Layer.provide(Layer.mergeAll(runner(calls), Layer.succeed(HostProcess.Platform, "darwin"))),
  );

describe("BrowserCredentials parsing", () => {
  it("offers only the logins saved for the site or its parent domain", () => {
    expect(BrowserCredentials.parseOnePasswordItems(OP_LIST, "gist.github.com")).toEqual([
      { provider: "1password", ref: "item-1", label: "1Password: GitHub (octo)" },
    ]);
    expect(BrowserCredentials.parseOnePasswordItems(OP_LIST, "example.com")).toEqual([]);
    expect(BrowserCredentials.parseOnePasswordItems("not json", "github.com")).toBeNull();
  });

  it("reads the fields of a login, and refuses one without a password", () => {
    expect(BrowserCredentials.parseOnePasswordFields(OP_FIELDS)).toEqual({
      username: "octo",
      password: "s3cret-value",
    });
    expect(
      BrowserCredentials.parseOnePasswordFields(
        JSON.stringify([{ label: "username", value: "octo" }]),
      ),
    ).toBeNull();
  });

  it("names the account of a keychain item", () => {
    expect(BrowserCredentials.parseKeychainAccount('    "acct"<blob>="octo@example.com"\n')).toBe(
      "octo@example.com",
    );
    expect(BrowserCredentials.parseKeychainAccount("nothing here")).toBeNull();
  });
});

describe("BrowserCredentials", () => {
  it.effect("finds a login by its label without reading its password", () => {
    const calls: string[][] = [];
    return Effect.gen(function* () {
      const credentials = yield* BrowserCredentials.BrowserCredentials;
      const found = yield* credentials.find("github.com");
      expect(found.candidates.map(({ label }) => label)).toEqual(["1Password: GitHub (octo)"]);
      expect(JSON.stringify(found)).not.toContain("s3cret-value");
      expect(calls.some((call) => call.includes("--reveal"))).toBe(false);
    }).pipe(Effect.provide(layer(calls)));
  });

  it.effect("hands the login over once, on the site it was read for", () =>
    Effect.gen(function* () {
      const credentials = yield* BrowserCredentials.BrowserCredentials;
      const [candidate] = (yield* credentials.find("github.com")).candidates;
      const handle = yield* credentials.stash("github.com", candidate!);
      const login = yield* credentials.take(handle, "github.com");
      expect(login.username).toBe("octo");
      expect(Redacted.value(login.password)).toBe("s3cret-value");
      expect(String(login.password)).not.toContain("s3cret-value");
      expect((yield* credentials.take(handle, "github.com").pipe(Effect.flip)).reason).toContain(
        "not used in time",
      );
    }).pipe(Effect.provide(layer())),
  );

  it.effect("burns a handle that is tried on another site", () =>
    Effect.gen(function* () {
      const credentials = yield* BrowserCredentials.BrowserCredentials;
      const [candidate] = (yield* credentials.find("github.com")).candidates;
      const handle = yield* credentials.stash("github.com", candidate!);
      expect((yield* credentials.take(handle, "evil.example").pipe(Effect.flip)).reason).toContain(
        "not the site",
      );
      expect(yield* credentials.take(handle, "github.com").pipe(Effect.flip)).toBeInstanceOf(
        BrowserCredentials.BrowserCredentialError,
      );
    }).pipe(Effect.provide(layer())),
  );
});
