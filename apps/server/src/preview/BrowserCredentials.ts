// oxlint-disable effecttsgo/node-builtin-import -- one-time handles are random ids.

import * as NodeCrypto from "node:crypto";

import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { siteOf } from "@t3tools/shared/browserSitePolicy";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as ProcessRunner from "../processRunner.ts";

const LOOKUP_TIMEOUT: Duration.Input = "20 seconds";
// Long enough for the user to unlock their password manager when it asks, short enough that a
// login nobody used does not stay in memory.
const READ_TIMEOUT: Duration.Input = "60 seconds";
const HANDLE_TTL_MS = 60_000;
const MAX_HANDLES = 8;

export type CredentialProvider = "1password" | "keychain";

/** A saved login the user can pick: what it is called, never what it contains. */
export interface CredentialCandidate {
  readonly provider: CredentialProvider;
  /** The provider's own reference to the login. */
  readonly ref: string;
  readonly label: string;
}

export interface CredentialLookup {
  readonly candidates: ReadonlyArray<CredentialCandidate>;
  /** Providers that could not be read: absent logins and unreadable providers are different answers. */
  readonly problems: ReadonlyArray<string>;
}

export interface FilledLogin {
  readonly username: string;
  readonly password: Redacted.Redacted<string>;
}

export class BrowserCredentialError extends Schema.TaggedError<BrowserCredentialError>()(
  "BrowserCredentialError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

export class BrowserCredentials extends Context.Service<
  BrowserCredentials,
  {
    /** The saved logins for a site, from 1Password and the macOS keychain. */
    readonly find: (site: string) => Effect.Effect<CredentialLookup>;
    /**
     * Reads one login from its provider, which asks the user to unlock it, and holds it for a single
     * use by the browser. The handle is all the agent's side ever holds.
     */
    readonly stash: (
      site: string,
      candidate: CredentialCandidate,
    ) => Effect.Effect<string, BrowserCredentialError>;
    /** The browser's one use of a handle, on the site it was read for. */
    readonly take: (
      handle: string,
      site: string,
    ) => Effect.Effect<FilledLogin, BrowserCredentialError>;
  }
>()("t3/preview/BrowserCredentials") {}

const fail = (reason: string) => new BrowserCredentialError({ reason });

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** A login saved for a site also serves its subdomains. */
const coversSite = (savedHost: string | null, site: string) =>
  savedHost !== null && (savedHost === site || site.endsWith(`.${savedHost}`));

/** What `op item list` says about its logins, as candidates for the site. */
export function parseOnePasswordItems(
  stdout: string,
  site: string,
): ReadonlyArray<CredentialCandidate> | null {
  const items = parseJson(stdout);
  if (!Array.isArray(items)) return null;
  const candidates: CredentialCandidate[] = [];
  for (const item of items) {
    if (!isRecord(item) || typeof item.id !== "string") continue;
    const urls = Array.isArray(item.urls) ? item.urls : [];
    const matches = urls.some(
      (url) => isRecord(url) && typeof url.href === "string" && coversSite(siteOf(url.href), site),
    );
    if (!matches) continue;
    const title = typeof item.title === "string" ? item.title : site;
    const account =
      typeof item.additional_information === "string" ? item.additional_information : "";
    candidates.push({
      provider: "1password",
      ref: item.id,
      label: account === "" ? `1Password: ${title}` : `1Password: ${title} (${account})`,
    });
  }
  return candidates;
}

/** The username and password of an `op item get --fields` answer. */
export function parseOnePasswordFields(stdout: string): {
  readonly username: string;
  readonly password: string;
} | null {
  const parsed = parseJson(stdout);
  const fields = Array.isArray(parsed) ? parsed : [parsed];
  const read = (label: string) => {
    const field = fields.find((candidate) => isRecord(candidate) && candidate.label === label);
    return isRecord(field) && typeof field.value === "string" ? field.value : "";
  };
  const username = read("username");
  const password = read("password");
  return password === "" ? null : { username, password };
}

/** The account of a keychain internet password's attributes. */
export function parseKeychainAccount(stdout: string): string | null {
  const match = /"acct"<blob>="((?:[^"\\]|\\.)*)"/u.exec(stdout);
  return match?.[1] === undefined || match[1] === "" ? null : match[1];
}

const make = Effect.gen(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  const platform = yield* HostProcess.Platform;
  const held = new Map<
    string,
    { readonly site: string; readonly login: FilledLogin; readonly expiresAt: number }
  >();

  const run = (command: string, args: ReadonlyArray<string>, timeout: Duration.Input) =>
    runner.run({
      command,
      args,
      timeout,
      maxOutputBytes: 1024 * 1024,
      outputMode: "truncate",
      timeoutBehavior: "timedOutResult",
    });

  const findOnePassword = (site: string) =>
    run("op", ["item", "list", "--categories", "Login", "--format", "json"], LOOKUP_TIMEOUT).pipe(
      Effect.map((result) => {
        if (result.timedOut) return { problem: "1Password did not answer in time." };
        if (result.code !== 0) {
          return { problem: "1Password is locked or not signed in to its command line." };
        }
        const candidates = parseOnePasswordItems(result.stdout, site);
        return candidates === null
          ? { problem: "1Password answered in a form that could not be read." }
          : { candidates };
      }),
      Effect.orElseSucceed(() => ({ problem: "1Password's command line is not installed." })),
    );

  const findKeychain = (site: string) =>
    platform !== "darwin"
      ? Effect.succeed({ candidates: [] as ReadonlyArray<CredentialCandidate> })
      : Effect.forEach([site, `www.${site}`], (server) =>
          run("/usr/bin/security", ["find-internet-password", "-s", server], LOOKUP_TIMEOUT).pipe(
            Effect.map((result) => {
              // The keychain exits 44 for "no such item": the user has none saved, which is an answer.
              if (result.code === 44) return null;
              if (result.code !== 0 || result.timedOut) {
                return { problem: "The keychain could not be read." };
              }
              const account = parseKeychainAccount(result.stdout);
              return account === null
                ? null
                : {
                    candidate: {
                      provider: "keychain" as const,
                      ref: JSON.stringify([server, account]),
                      label: `Keychain: ${account}`,
                    },
                  };
            }),
            Effect.orElseSucceed(() => ({ problem: "The keychain could not be read." })),
          ),
        ).pipe(
          Effect.map((answers) => ({
            candidates: answers.flatMap((answer) =>
              answer !== null && "candidate" in answer ? [answer.candidate] : [],
            ),
            ...(answers.find((answer) => answer !== null && "problem" in answer) === undefined
              ? {}
              : { problem: "The keychain could not be read." }),
          })),
        );

  const find: BrowserCredentials["Service"]["find"] = Effect.fn("BrowserCredentials.find")(
    function* (site) {
      const [onePassword, keychain] = yield* Effect.all(
        [findOnePassword(site), findKeychain(site)],
        { concurrency: 2 },
      );
      const problems = [onePassword, keychain].flatMap((answer) =>
        "problem" in answer && answer.problem !== undefined ? [answer.problem] : [],
      );
      return {
        candidates: [
          ...("candidates" in onePassword ? onePassword.candidates : []),
          ...keychain.candidates,
        ],
        problems,
      };
    },
  );

  const readLogin = (candidate: CredentialCandidate) =>
    candidate.provider === "1password"
      ? run(
          "op",
          [
            "item",
            "get",
            candidate.ref,
            "--fields",
            "label=username,label=password",
            "--reveal",
            "--format",
            "json",
          ],
          READ_TIMEOUT,
        ).pipe(
          Effect.map((result) =>
            result.code === 0 && !result.timedOut ? parseOnePasswordFields(result.stdout) : null,
          ),
        )
      : Effect.gen(function* () {
          const [server, account] = (parseJson(candidate.ref) ?? []) as ReadonlyArray<string>;
          if (typeof server !== "string" || typeof account !== "string") return null;
          // `-w` prints the password alone: the one read the OS asks the user to allow.
          const result = yield* run(
            "/usr/bin/security",
            ["find-internet-password", "-s", server, "-a", account, "-w"],
            READ_TIMEOUT,
          );
          const password = result.stdout.replace(/\r?\n$/u, "");
          return result.code === 0 && !result.timedOut && password !== ""
            ? { username: account, password }
            : null;
        });

  const stash: BrowserCredentials["Service"]["stash"] = Effect.fn("BrowserCredentials.stash")(
    function* (site, candidate) {
      const read = yield* readLogin(candidate).pipe(Effect.orElseSucceed(() => null));
      if (read === null) {
        return yield* fail(
          "The saved login could not be read. It was not unlocked in time, or it has no password.",
        );
      }
      const now = yield* Clock.currentTimeMillis;
      for (const [handle, entry] of held) if (entry.expiresAt <= now) held.delete(handle);
      while (held.size >= MAX_HANDLES) {
        const oldest = held.keys().next();
        if (oldest.done) break;
        held.delete(oldest.value);
      }
      const handle = NodeCrypto.randomUUID();
      held.set(handle, {
        site,
        login: { username: read.username, password: Redacted.make(read.password) },
        expiresAt: now + HANDLE_TTL_MS,
      });
      return handle;
    },
  );

  const take: BrowserCredentials["Service"]["take"] = Effect.fn("BrowserCredentials.take")(
    function* (handle, site) {
      const entry = held.get(handle);
      // A handle is good for one try: a wrong site burns it, so it cannot be probed.
      held.delete(handle);
      if (entry === undefined || entry.expiresAt <= (yield* Clock.currentTimeMillis)) {
        return yield* fail("The saved login was not used in time. Ask again to fill it in.");
      }
      if (entry.site !== site) {
        return yield* fail("This page is not the site the saved login was approved for.");
      }
      return entry.login;
    },
  );

  return BrowserCredentials.of({ find, stash, take });
});

export const layer = Layer.effect(BrowserCredentials, make);
