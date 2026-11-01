import * as NodeAssert from "node:assert";
import * as NodeTest from "node:test";
import { DesktopExchangeBroker, type ExchangeSession } from "./desktopExchange.ts";
import { connectionKey } from "./index.ts";

NodeTest.test("exchange isolates authorities, account changes and logout", async () => {
  const requests: string[] = [];
  const accounts = new Map([
    ["https://a.test", "one"],
    ["https://b.test", "one"],
  ]);
  const cleared: string[] = [];
  const broker = new DesktopExchangeBroker((authority, serverWorkspaceId): ExchangeSession => ({
    fetch: async (url, init) => {
      requests.push(url);
      NodeAssert.strict.equal(init.headers["X-Agent-Native-Desktop-Verifier"], "verifier");
      return { ok: true, json: async () => ({ token: "ignored", email: "same@example.test" }) };
    },
    verifyWorkspace: async () => ({
      authority,
      serverWorkspaceId,
      accountId: accounts.get(authority)!,
      accountEpoch: accounts.get(authority)!,
      revocation: "1",
    }),
    clear: async () => {
      cleared.push(authority);
    },
  }));
  const a = connectionKey("https://a.test", "default"),
    b = connectionKey("https://b.test", "default");
  NodeAssert.strict.equal(
    await broker.exchange("https://a.test", "default", "flow", "verifier"),
    "verified",
  );
  NodeAssert.strict.equal(
    await broker.exchange("https://b.test", "default", "flow", "verifier"),
    "verified",
  );
  accounts.set("https://a.test", "two");
  NodeAssert.strict.equal(
    await broker.exchange("https://a.test", "default", "flow2", "verifier"),
    "verified",
  );
  NodeAssert.strict.equal(broker.current(a)?.accountId, "two");
  NodeAssert.strict.equal(broker.current(b)?.accountId, "one");
  await broker.logout("https://a.test", "default");
  NodeAssert.strict.equal(broker.current(a), null);
  NodeAssert.strict.equal(broker.current(b)?.accountId, "one");
  NodeAssert.strict.deepEqual(cleared, ["https://a.test"]);
  NodeAssert.strict.equal(requests.length, 3);
});

NodeTest.test("exchange cannot grant authority without verified workspace identity", async () => {
  const broker = new DesktopExchangeBroker(() => ({
    fetch: async () => ({ ok: true, json: async () => ({ token: "ignored" }) }),
    verifyWorkspace: async () => null,
    clear: async () => {},
  }));
  NodeAssert.strict.equal(
    await broker.exchange("https://a.test", "default", "flow", "verifier"),
    "unavailable",
  );
  NodeAssert.strict.equal(broker.current(connectionKey("https://a.test", "default")), null);
});

NodeTest.test(
  "logout revokes an in-flight exchange and blocks sign-in until clearing finishes",
  async () => {
    let finishFetch!: (value: { ok: boolean; json(): Promise<unknown> }) => void;
    let finishClear!: () => void;
    const broker = new DesktopExchangeBroker((authority, serverWorkspaceId) => ({
      fetch: async () =>
        new Promise((resolve) => {
          finishFetch = resolve;
        }),
      verifyWorkspace: async () => ({
        authority,
        serverWorkspaceId,
        accountId: "a",
        accountEpoch: "1",
        revocation: "1",
      }),
      clear: async () =>
        new Promise<void>((resolve) => {
          finishClear = resolve;
        }),
    }));
    const pending = broker.exchange("https://a.test", "default", "flow", "verifier");
    const logout = broker.logout("https://a.test", "default");
    NodeAssert.strict.equal(
      await broker.exchange("https://a.test", "default", "flow2", "verifier"),
      "unavailable",
    );
    finishFetch({ ok: true, json: async () => ({ token: "ignored" }) });
    NodeAssert.strict.equal(await pending, "unavailable");
    finishClear();
    await logout;
    NodeAssert.strict.equal(broker.current(connectionKey("https://a.test", "default")), null);
  },
);
