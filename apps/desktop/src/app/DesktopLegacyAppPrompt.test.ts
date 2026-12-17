import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as DesktopLegacyAppPrompt from "./DesktopLegacyAppPrompt.ts";

const CURRENT_EXE = "/Applications/Agent-Native.app/Contents/MacOS/Agent-Native";

const setup = (options: {
  readonly applications: readonly string[];
  readonly userApplications?: readonly string[];
  readonly identifiers: Readonly<Record<string, string>>;
  readonly answers: readonly number[];
  readonly trashed?: boolean;
  readonly dismissed?: readonly string[];
  readonly platform?: NodeJS.Platform;
  readonly eligible?: boolean;
  readonly ownIdentifier?: string;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const applications = path.join(root, "Applications");
    const userApplications = path.join(root, "home", "Applications");
    const stateDir = path.join(root, "state");
    yield* fs.makeDirectory(applications, { recursive: true });
    for (const name of options.applications) {
      yield* fs.makeDirectory(path.join(applications, name), { recursive: true });
    }
    if (options.userApplications) {
      for (const name of options.userApplications) {
        yield* fs.makeDirectory(path.join(userApplications, name), { recursive: true });
      }
    }
    if (options.dismissed) {
      yield* fs.makeDirectory(stateDir, { recursive: true });
      yield* fs.writeFileString(
        path.join(stateDir, "legacy-app-prompt.json"),
        JSON.stringify({
          dismissed: options.dismissed.map((name) => path.join(applications, name)),
        }),
      );
    }
    const identifiers = new Map(
      Object.entries(options.identifiers).map(([key, value]) => [
        key.startsWith("user:")
          ? path.join(userApplications, key.slice("user:".length))
          : path.join(applications, key),
        value,
      ]),
    );
    identifiers.set(
      "/Applications/Agent-Native.app",
      options.ownIdentifier ?? "com.agentnative.app",
    );
    const prompts: Electron.MessageBoxOptions[] = [];
    const trashedPaths: string[] = [];
    const answers = [...options.answers];
    const run = DesktopLegacyAppPrompt.promptForLegacyApps({
      platform: options.platform ?? "darwin",
      eligible: options.eligible ?? true,
      execPath: CURRENT_EXE,
      applicationDirectories: [applications, userApplications],
      stateDir,
      readBundleIdentifier: async (appPath) => identifiers.get(appPath),
      showMessageBox: (messageBox) =>
        Effect.sync(() => {
          prompts.push(messageBox);
          return { response: answers.shift() ?? 1 };
        }),
      trashItem: (appPath) =>
        Effect.sync(() => {
          trashedPaths.push(appPath);
          return options.trashed ?? true;
        }),
    });
    return {
      applications,
      userApplications,
      stateDir,
      prompts,
      trashedPaths,
      run,
      dismissed: fs.readFileString(path.join(stateDir, "legacy-app-prompt.json")).pipe(
        Effect.map((text) => (JSON.parse(text) as { dismissed: string[] }).dismissed),
        Effect.orElseSucceed(() => [] as string[]),
      ),
    };
  });

const LEGACY = "com.agentnative.desktop";

it.layer(NodeServices.layer)("DesktopLegacyAppPrompt", (it) => {
  it.effect("detects renamed legacy bundles and ignores the current and unrelated apps", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const t = yield* setup({
          applications: [
            "Agent Native.app",
            "Agent-Native 2.app",
            "Agent-Native.app",
            "AgentNative Beta.app",
            "Safari.app",
            "Agent Native notes.txt",
          ],
          identifiers: {
            "Agent Native.app": LEGACY,
            "Agent-Native 2.app": LEGACY,
            "AgentNative Beta.app": "com.agentnative.app",
            "Safari.app": LEGACY,
          },
          answers: [1, 1],
        });
        yield* t.run;
        expect(t.prompts.map((prompt) => prompt.detail)).toEqual([
          expect.stringContaining(`${t.applications}/Agent Native.app`),
          expect.stringContaining(`${t.applications}/Agent-Native 2.app`),
        ]);
        expect(t.trashedPaths).toEqual([]);
      }),
    ),
  );

  it.effect("finds a legacy bundle in ~/Applications and tolerates a missing folder", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const missing = yield* setup({ applications: [], identifiers: {}, answers: [] });
        yield* missing.run;
        expect(missing.prompts).toEqual([]);

        const t = yield* setup({
          applications: [],
          userApplications: ["Agent Native.app"],
          identifiers: { "user:Agent Native.app": LEGACY },
          answers: [1],
        });
        yield* t.run;
        expect(t.prompts).toHaveLength(1);
        expect(t.prompts[0]?.detail).toContain(`${t.userApplications}/Agent Native.app`);
      }),
    ),
  );

  it.effect("asks with the native wording and moves the app to Trash on confirm", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const t = yield* setup({
          applications: ["Agent Native.app"],
          identifiers: { "Agent Native.app": LEGACY },
          answers: [0],
        });
        yield* t.run;
        expect(t.prompts).toHaveLength(1);
        expect(t.prompts[0]).toMatchObject({
          message: "Older version of Agent-Native found",
          detail: `An older Agent-Native app is still installed at ${t.applications}/Agent Native.app and can conflict with sign-in and links. Move it to Trash?`,
          buttons: ["Move to Trash", "Keep Both"],
          defaultId: 0,
          cancelId: 1,
        });
        expect(t.trashedPaths).toEqual([`${t.applications}/Agent Native.app`]);
      }),
    ),
  );

  it.effect("remembers Keep Both and never asks about that path again", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const t = yield* setup({
          applications: ["Agent Native.app"],
          identifiers: { "Agent Native.app": LEGACY },
          answers: [1, 1],
        });
        yield* t.run;
        expect(t.trashedPaths).toEqual([]);
        expect(yield* t.dismissed).toEqual([`${t.applications}/Agent Native.app`]);
        yield* t.run;
        expect(t.prompts).toHaveLength(1);
      }),
    ),
  );

  it.effect("skips a path dismissed on an earlier launch", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const t = yield* setup({
          applications: ["Agent Native.app", "Agent-Native 2.app"],
          identifiers: { "Agent Native.app": LEGACY, "Agent-Native 2.app": LEGACY },
          answers: [1],
          dismissed: ["Agent Native.app"],
        });
        yield* t.run;
        expect(t.prompts).toHaveLength(1);
        expect(t.prompts[0]?.detail).toContain("Agent-Native 2.app");
      }),
    ),
  );

  it.effect("points to Finder when the Trash refuses, without asking again", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const t = yield* setup({
          applications: ["Agent Native.app"],
          identifiers: { "Agent Native.app": LEGACY },
          answers: [0, 0],
          trashed: false,
        });
        yield* t.run;
        expect(t.prompts).toHaveLength(2);
        expect(t.prompts[1]?.detail).toBe(
          `Drag ${t.applications}/Agent Native.app to the Trash in Finder instead.`,
        );
        yield* t.run;
        expect(t.prompts).toHaveLength(2);
      }),
    ),
  );

  it.effect("does nothing off macOS, in dev or proof runs, or outside the current bundle", () =>
    Effect.scoped(
      Effect.gen(function* () {
        for (const variant of [{ platform: "linux" as const }, { eligible: false }]) {
          const t = yield* setup({
            applications: ["Agent Native.app"],
            identifiers: { "Agent Native.app": LEGACY },
            answers: [0],
            ...variant,
          });
          yield* t.run;
          expect(t.prompts).toEqual([]);
          expect(t.trashedPaths).toEqual([]);
        }
        const other = yield* setup({
          applications: ["Agent Native.app"],
          identifiers: { "Agent Native.app": LEGACY },
          answers: [0],
          ownIdentifier: "com.agentnative.nativeproof",
        });
        yield* other.run;
        expect(other.prompts).toEqual([]);
      }),
    ),
  );
});
