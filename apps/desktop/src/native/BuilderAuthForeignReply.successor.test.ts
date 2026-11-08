import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import { createBuilderAuthBroker, type InheritedDescriptorStream } from "./BuilderAuthBroker.ts";

NodeTest.test(
  "foreign replies break the transport without certifying our unanswered open was cleaned",
  async () => {
    const frames: Array<{ method?: string }> = [];
    let receive: ((text: string) => void) | undefined;
    const stream: InheritedDescriptorStream = {
      write(text) {
        frames.push(JSON.parse(text));
      },
      subscribe(listener) {
        receive = listener;
        return () => {
          receive = undefined;
        };
      },
    };
    const broker = createBuilderAuthBroker({ stream });
    const opening = broker.open("https://example.test/owned", new AbortController().signal);
    receive!(
      JSON.stringify({
        kind: "result",
        id: "foreign-request",
        value: { status: "opened", targetId: "foreign-target" },
      }) + "\n",
    );
    NodeAssert.equal(broker.transportClosed(), true);
    NodeAssert.deepEqual(await opening, { status: "unavailable" });
    NodeAssert.deepEqual(
      frames.filter((frame) => frame.method === "target.close"),
      [],
    );
    const obligations = await broker.settleCleanup();
    NodeAssert.equal(obligations.length, 1);
    NodeAssert.match(obligations[0]!, /^unconfirmed-open-/);
    NodeAssert.equal(obligations.includes("foreign-target"), false);
    await broker.dispose();
    NodeAssert.deepEqual(await broker.settleCleanup(), obligations);
  },
);
