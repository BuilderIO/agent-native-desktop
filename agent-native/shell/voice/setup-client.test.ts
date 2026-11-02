import { expect, it, vi } from "vite-plus/test";
import type { DesktopBridge } from "@t3tools/contracts";
import { createVoiceSetupClient } from "./setup-client";

it("propagates native failures and cancels the exact request without accepting a late response", async () => {
  let finish!: (value: { status: "ok" }) => void;
  const response = new Promise<{ status: "ok" }>((resolve) => {
    finish = resolve;
  });
  const api: Pick<DesktopBridge["native"], "voiceSetup" | "abortVoiceSetup" | "onVoiceSetupEvent"> =
    {
      voiceSetup: vi.fn(async () => ({ status: "error" as const, message: "Preparation failed" })),
      abortVoiceSetup: vi.fn(async () => ({ status: "ok" as const })),
      onVoiceSetupEvent: () => () => {},
    };
  const client = createVoiceSetupClient(api);
  await expect(client.open()).rejects.toThrow("Preparation failed");
  vi.mocked(api.voiceSetup).mockReturnValueOnce(response);
  const abort = new AbortController();
  const pending = client.host.preparePractice("fn", abort.signal);
  const id = vi.mocked(api.voiceSetup).mock.calls.at(-1)![1];
  abort.abort(new Error("Setup closed"));
  expect(api.abortVoiceSetup).toHaveBeenCalledExactlyOnceWith(id);
  finish({ status: "ok" });
  await expect(pending).rejects.toThrow("Setup closed");
  vi.mocked(api.voiceSetup).mockResolvedValueOnce({ status: "ok" });
  await expect(client.open()).resolves.toEqual({ status: "ok" });
});
