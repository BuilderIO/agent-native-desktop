import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import { startFakeMailspring } from "./MailspringFake.testkit.ts";
import * as MailspringLocalMail from "./MailspringLocalMail.ts";

const layer = MailspringLocalMail.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "mailspring-mail-test-" })),
  Layer.provide(NodeServices.layer),
);

describe("MailspringLocalMail", () => {
  it.effect(
    "answers off without touching the network when Read-only mail assistant was never turned on",
    () =>
      Effect.gen(function* () {
        const mail = yield* MailspringLocalMail.MailspringLocalMail;
        const result = yield* mail.read("search_mail", { query: "from:a" });
        expect(result).toMatchObject({ state: "off", isError: true });
        expect(result.text).not.toContain("search_mail");
      }).pipe(Effect.provide(layer)),
  );

  it.effect("reads through the launcher state directory and refuses anything but read tools", () =>
    Effect.gen(function* () {
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const fake = yield* startFakeMailspring(stateDir);
      const mail = yield* MailspringLocalMail.MailspringLocalMail;
      expect(yield* mail.read("get_selected_threads", {})).toEqual({
        state: "connected",
        isError: false,
        text: "synthetic get_selected_threads {}",
      });
      expect(yield* mail.read("send_draft", {})).toMatchObject({ isError: true });
      yield* fake.close;
      expect(yield* mail.read("list_accounts", {})).toMatchObject({ state: "closed" });
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});
