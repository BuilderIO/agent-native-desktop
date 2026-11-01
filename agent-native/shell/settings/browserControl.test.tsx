import { describe, expect, it, vi } from "vite-plus/test";
import { createBrowserControlModel } from "./browserControl";

describe("browser control settings", () => {
  it("stays unavailable without a trusted host", async () => {
    const model = createBrowserControlModel();
    await model.refresh();
    await model.setEnabled(true);
    expect(model.getSnapshot()).toMatchObject({ status: "unavailable" });
  });

  it("waits for host acknowledgement and preserves the last state on failure, allowing retry", async () => {
    let resolve!: (state: {
      status: "available";
      enabled: boolean;
      extensionStatus: "connected" | "read-only" | "unavailable";
    }) => void;
    const setEnabled = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((done) => {
            resolve = done;
          }),
      )
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ status: "available", enabled: false, extensionStatus: "read-only" });
    const model = createBrowserControlModel({
      getState: async () => ({ status: "available", enabled: false, extensionStatus: "read-only" }),
      setEnabled,
    });
    await model.refresh();
    const pending = model.setEnabled(true);
    expect(model.getSnapshot()).toMatchObject({
      status: "available",
      enabled: false,
      pending: true,
    });
    resolve({ status: "available", enabled: true, extensionStatus: "connected" });
    await pending;
    expect(model.getSnapshot()).toMatchObject({
      status: "available",
      enabled: true,
      pending: false,
    });
    await model.setEnabled(false);
    expect(model.getSnapshot()).toMatchObject({
      status: "available",
      enabled: true,
      pending: false,
      error: expect.any(String),
    });
    await model.setEnabled(false);
    expect(model.getSnapshot()).toMatchObject({
      status: "available",
      enabled: false,
      pending: false,
      error: null,
    });
  });

  it("honors unavailable acknowledgement and never sends concurrent changes", async () => {
    let resolve!: (state: { status: "unavailable" }) => void;
    const setEnabled = vi.fn(
      () =>
        new Promise<{ status: "unavailable" }>((done) => {
          resolve = done;
        }),
    );
    const model = createBrowserControlModel({
      getState: async () => ({ status: "available", enabled: false, extensionStatus: "read-only" }),
      setEnabled,
    });
    await model.refresh();
    const pending = model.setEnabled(true);
    await model.setEnabled(true);
    expect(setEnabled).toHaveBeenCalledTimes(1);
    resolve({ status: "unavailable" });
    await pending;
    expect(model.getSnapshot().status).toBe("unavailable");
  });
});
