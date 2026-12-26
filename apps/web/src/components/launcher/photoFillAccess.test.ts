import type { ImageEditRequest, ImageEditResponse } from "@t3tools/contracts/environmentHttp";
import { expect, it, vi } from "vite-plus/test";
import { createPhotoFillAccess, isPhotoFillCommand, offline } from "./photoFillAccess";
import { defaultMods, runtimeModEnabled, runtimeMods } from "./runtimeMods";

function preferences() {
  const saved = new Map<string, string>();
  return () => ({
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
    removeItem: (key: string) => saved.delete(key),
  });
}

const local = { ready: false, connected: true };

it("keeps AI Fill off by default and reserves permission changes for Desktop", () => {
  const fill = runtimeMods.photoFill;
  expect(fill.supports("photocraft")).toBe(true);
  expect(fill.supports("figcraft")).toBe(false);
  expect(runtimeModEnabled(fill, defaultMods("photocraft"))).toBe(false);
  expect(runtimeModEnabled(fill, [fill.id])).toBe(true);
  for (const action of ["enable", "allow", "revoke", "status", { action: "enable" }])
    expect(isPhotoFillCommand(action)).toBe(false);
  for (const action of ["configure", "edit", "cancel"])
    expect(isPhotoFillCommand(action)).toBe(true);
});

it("revokes without a tab and blocks a new session until an interrupted revoke finishes", async () => {
  const storage = preferences();
  const send =
    vi.fn<(payload: ImageEditRequest, signal?: AbortSignal) => Promise<ImageEditResponse>>();
  send.mockResolvedValueOnce(local).mockResolvedValueOnce(offline);
  const first = createPhotoFillAccess(send, storage, vi.fn());
  await first.activate();
  expect(send).not.toHaveBeenCalled();
  first.setEnabled(true);
  await first.activate();
  expect(send).toHaveBeenCalledExactlyOnceWith({ action: "enable" }, undefined);
  first.setEnabled(false);
  expect(send).toHaveBeenLastCalledWith({ action: "revoke" });
  await first.revoke();

  const second = createPhotoFillAccess(send, storage, vi.fn());
  second.setEnabled(true);
  send.mockResolvedValueOnce(offline);
  expect(await second.activate()).toEqual(offline);
  expect(send).toHaveBeenLastCalledWith({ action: "revoke" });
  const pending = Promise.withResolvers<ImageEditResponse>();
  send.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(local);
  const activating = second.activate();
  expect(send).toHaveBeenLastCalledWith({ action: "revoke" });
  pending.resolve(local);
  expect(await activating).toEqual(local);
  expect(send.mock.calls.map(([payload]) => payload.action)).toEqual([
    "enable",
    "revoke",
    "revoke",
    "revoke",
    "enable",
  ]);
});
