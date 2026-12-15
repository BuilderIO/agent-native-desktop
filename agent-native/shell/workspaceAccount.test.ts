import { describe, expect, it, vi } from "vite-plus/test";

import {
  forgetWorkspaceAccount,
  getWorkspaceAccount,
  reportWorkspaceAccount,
  resetWorkspaceAccountsForTest,
  subscribeWorkspaceAccountChanges,
  workspaceAccountKey,
  workspaceAccountReadScript,
} from "./workspaceAccount";

describe("workspace account tracking", () => {
  it("hashes normalized emails into opaque non-PII fingerprints", () => {
    const first = workspaceAccountKey("  Alice@Synthetic.Test ");
    const second = workspaceAccountKey("alice@synthetic.test");
    const other = workspaceAccountKey("bob@synthetic.test");
    expect(first).toBe(second);
    expect(first).toMatch(/^acct-[0-9a-f]{16}$/);
    expect(first).not.toBe(other);
    expect(first.toLowerCase()).not.toContain("alice");
  });

  it("tracks first observation, account switches, explicit sign-out, and disconnect cleanly", () => {
    resetWorkspaceAccountsForTest();
    const events: Array<{ origin: string; account: string | null; changed: boolean }> = [];
    const unsubscribe = subscribeWorkspaceAccountChanges((event) => events.push(event));
    const origin = "http://127.0.0.1:4444";
    try {
      expect(getWorkspaceAccount(origin)).toBeUndefined();
      expect(reportWorkspaceAccount(origin, "acct-1")).toBe(false);
      expect(getWorkspaceAccount(origin)).toBe("acct-1");
      // Repeating the same account is a no-op.
      expect(reportWorkspaceAccount(origin, "acct-1")).toBe(false);
      // Switching directly to another account marks `changed: true`.
      expect(reportWorkspaceAccount(origin, "acct-2")).toBe(true);
      // Explicit sign-out marks `changed: true` and stores `null`.
      expect(reportWorkspaceAccount(origin, null)).toBe(true);
      expect(getWorkspaceAccount(origin)).toBeNull();
      // Signing back in after explicit sign-out notifies without re-triggering switch reset.
      expect(reportWorkspaceAccount(origin, "acct-3")).toBe(false);
      expect(events).toEqual([
        { origin, account: "acct-1", changed: false },
        { origin, account: "acct-2", changed: true },
        { origin, account: null, changed: true },
        { origin, account: "acct-3", changed: false },
      ]);
      forgetWorkspaceAccount(origin);
      expect(getWorkspaceAccount(origin)).toBeUndefined();
    } finally {
      unsubscribe();
      resetWorkspaceAccountsForTest();
    }
  });

  it("classifies session responses without leaking email and treats offline/errors as unknown", async () => {
    const runScript = async (mockFetch: typeof fetch) => {
      const fn = new Function("fetch", `return (${workspaceAccountReadScript()});`) as (
        fetchImpl: typeof fetch,
      ) => Promise<unknown>;
      return fn(mockFetch);
    };
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });

    expect(await runScript(vi.fn(async () => json(200, { email: "User@Synthetic.Test" })))).toEqual(
      {
        status: "signed-in",
        account: workspaceAccountKey("user@synthetic.test"),
      },
    );
    expect(
      await runScript(vi.fn(async () => json(200, { user: { email: "Nested@Synthetic.Test" } }))),
    ).toEqual({
      status: "signed-in",
      account: workspaceAccountKey("nested@synthetic.test"),
    });
    expect(await runScript(vi.fn(async () => json(401, { error: "unauthorized" })))).toEqual({
      status: "signed-out",
    });
    expect(await runScript(vi.fn(async () => json(200, { authenticated: false })))).toEqual({
      status: "signed-out",
    });
    expect(await runScript(vi.fn(async () => json(200, { error: "Unauthenticated" })))).toEqual({
      status: "signed-out",
    });
    // Offline / 404 / 500 return null ("unknown") so offline reopen never false-logs-out.
    expect(await runScript(vi.fn(async () => json(404, {})))).toBeNull();
    expect(await runScript(vi.fn(async () => json(503, {})))).toBeNull();
    expect(await runScript(vi.fn(async () => Promise.reject(new Error("offline"))))).toBeNull();
  });
});
