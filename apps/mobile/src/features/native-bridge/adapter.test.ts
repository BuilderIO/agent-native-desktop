import { expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({
  Alert: { alert: vi.fn() },
  AppState: { currentState: "active", addEventListener: vi.fn(() => ({ remove: vi.fn() })) },
  Platform: { OS: "ios" },
}));
vi.mock("expo-haptics", () => ({}));
vi.mock("expo-network", () => ({}));
vi.mock("expo-notifications", () => ({
  getPermissionsAsync: vi.fn(),
  requestPermissionsAsync: vi.fn(),
  scheduleNotificationAsync: vi.fn(),
  cancelScheduledNotificationAsync: vi.fn(),
  SchedulableTriggerInputTypes: { TIME_INTERVAL: "timeInterval" },
}));
vi.mock("./native", () => ({
  nativeBridgeModule: {
    capabilities: vi.fn(),
    requestMicrophone: vi.fn(),
    audioStart: vi.fn(),
    audioStatus: vi.fn(),
    audioCommand: vi.fn(),
    liveEnd: vi.fn(),
  },
  validateUpload: vi.fn(() => true),
}));

import { Alert } from "react-native";
import * as Notifications from "expo-notifications";
import { nativeBridgeModule } from "./native";
import { createMobileBridgeAdapter } from "./adapter";

function setup() {
  vi.clearAllMocks();
  vi.mocked(nativeBridgeModule!.capabilities).mockResolvedValue({
    audio: true,
    liveActivity: true,
    liveActivityAllowed: true,
    microphoneDenied: false,
  });
  vi.mocked(Notifications.getPermissionsAsync).mockResolvedValue({
    status: "undetermined",
  } as Notifications.NotificationPermissionsStatus);
  vi.mocked(nativeBridgeModule!.requestMicrophone).mockResolvedValue(true);
  return createMobileBridgeAdapter(
    "https://labs.agent-native.com/meeting-notes-2",
    "/threads/env/thread",
  );
}

it("does not start a recording or request OS permission when the document leaves during consent", async () => {
  const adapter = setup();
  const shown = Promise.withResolvers<() => void>();
  vi.mocked(Alert.alert).mockImplementation((_title, _copy, buttons) =>
    shown.resolve(() => buttons![1]!.onPress!()),
  );
  const result = expect(
    adapter.execute({
      method: "audio.start",
      params: { sampleRate: 16000, channels: 1, chunkSeconds: 2 },
    }),
  ).rejects.toMatchObject({ code: "CANCELLED" });
  const allow = await shown.promise;
  adapter.reset();
  allow();
  await result;
  expect(nativeBridgeModule!.requestMicrophone).not.toHaveBeenCalled();
  expect(nativeBridgeModule!.audioStart).not.toHaveBeenCalled();
});

it("shares one consent prompt across concurrent permission requests and revokes active capture", async () => {
  const adapter = setup();
  const shown = Promise.withResolvers<() => void>();
  vi.mocked(Alert.alert).mockImplementation((_title, _copy, buttons) =>
    shown.resolve(() => buttons![1]!.onPress!()),
  );
  const first = adapter.execute({ method: "permissions.request", params: { capability: "audio" } });
  const second = adapter.execute({
    method: "permissions.request",
    params: { capability: "audio" },
  });
  (await shown.promise)();
  await expect(first).resolves.toEqual({ permission: "granted" });
  await expect(second).resolves.toEqual({ permission: "granted" });
  expect(Alert.alert).toHaveBeenCalledTimes(1);
  expect((await adapter.capabilities()).capabilities.audio.permission).toBe("granted");
  vi.mocked(nativeBridgeModule!.audioStatus).mockResolvedValue({
    id: "recording",
    state: "recording",
    chunks: [],
    sampleRate: 16000,
    channels: 1,
  });
  await adapter.execute({ method: "permissions.revoke", params: { capability: "audio" } });
  expect(nativeBridgeModule!.audioCommand).toHaveBeenCalledWith(
    "https://labs.agent-native.com/meeting-notes-2",
    "stop",
    "recording",
  );
  expect((await adapter.capabilities()).capabilities.audio.permission).toBe("prompt");
});

it("reports build support separately from OS denial and omits reserved methods", async () => {
  const adapter = setup();
  vi.mocked(nativeBridgeModule!.capabilities).mockResolvedValue({
    audio: true,
    liveActivity: false,
    liveActivityAllowed: false,
    microphoneDenied: true,
  });
  const caps = await adapter.capabilities();
  expect(caps.capabilities.audio).toEqual({ supported: true, permission: "denied" });
  expect(caps.capabilities.liveActivity).toEqual({ supported: false, permission: "unavailable" });
  expect(caps.methods).not.toContain("liveActivity.start");
  expect(caps.methods).not.toContain("notifications.registerPush");
  await expect(
    adapter.execute({ method: "permissions.request", params: { capability: "audio" } }),
  ).resolves.toEqual({ permission: "denied" });
  expect(Alert.alert).not.toHaveBeenCalled();
});
