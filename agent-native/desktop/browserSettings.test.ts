import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { createBrowserSettingsHost } from "./browserSettings.ts";
NodeTest.test("one setting requires both owners and disabling revokes both", async () => {
  let extension = false;
  let normal: "off" | "enabling" | "on" = "off";
  const state = () => ({
    status: "available" as const,
    enabled: extension,
    extensionStatus: extension ? ("connected" as const) : ("read-only" as const),
  });
  const host = createBrowserSettingsHost(
    {
      getState: async () => state(),
      setEnabled: async (value) => {
        extension = value;
        return state();
      },
      subscribe: () => () => {},
    },
    {
      state: () => normal,
      setEnabled: async (value) => {
        normal = value ? "on" : "off";
        return true;
      },
      subscribe: () => () => {},
    },
  );
  NodeAssert.deepEqual(await createBrowserSettingsHost().getState(), { status: "unavailable" });
  NodeAssert.equal(((await host.getState()) as any).enabled, false);
  NodeAssert.equal(((await host.setEnabled(true)) as any).enabled, true);
  NodeAssert.equal(((await host.setEnabled(false)) as any).extensionStatus, "read-only");
  NodeAssert.equal(extension, false);
  NodeAssert.equal(normal, "off");
});
NodeTest.test(
  "failed normal registration acknowledgement never enables the extension",
  async () => {
    let extension = false;
    const host = createBrowserSettingsHost(
      {
        getState: async () => ({
          status: "available",
          enabled: extension,
          extensionStatus: "read-only",
        }),
        setEnabled: async (value) => {
          extension = value;
          return { status: "available", enabled: value, extensionStatus: "read-only" };
        },
        subscribe: () => () => {},
      },
      { state: () => "off", setEnabled: async () => false, subscribe: () => () => {} },
    );
    await NodeAssert.rejects(host.setEnabled(true));
    NodeAssert.equal(extension, false);
  },
);
NodeTest.test(
  "off revokes immediately while an older enable acknowledgement is pending",
  async () => {
    let extension = false;
    let release!: (value: boolean) => void;
    const host = createBrowserSettingsHost(
      {
        getState: async () => ({
          status: "available",
          enabled: extension,
          extensionStatus: "read-only",
        }),
        setEnabled: async (value) => {
          extension = value;
          return { status: "available", enabled: value, extensionStatus: "read-only" };
        },
        subscribe: () => () => {},
      },
      {
        state: () => "off",
        setEnabled: async (value) =>
          value
            ? new Promise<boolean>((resolve) => {
                release = resolve;
              })
            : true,
        subscribe: () => () => {},
      },
    );
    const pending = host.setEnabled(true);
    await host.setEnabled(false);
    NodeAssert.equal(extension, false);
    release(true);
    await pending;
    NodeAssert.equal(extension, false);
  },
);
