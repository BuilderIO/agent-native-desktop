import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import {
  listNotificationApplications,
  isKnownNotificationApplicationId,
  notificationApplicationId,
  isDetectedNotificationSilenced,
} from "./notification-applications.ts";

NodeTest.test(
  "notification app catalog has stable IDs and does not expose mutable shared state",
  () => {
    const apps = listNotificationApplications();
    NodeAssert.equal(apps.length, 37);
    NodeAssert.equal(new Set(apps.map((app) => app.id)).size, apps.length);
    NodeAssert.deepEqual(
      apps.find((app) => app.id === "us.zoom.xos"),
      {
        id: "us.zoom.xos",
        label: "Zoom",
      },
    );
    NodeAssert.equal(apps.filter((app) => app.label === "Google Meet").length, 3);
    NodeAssert.equal(isKnownNotificationApplicationId("us.zoom.xos"), true);
    NodeAssert.equal(isKnownNotificationApplicationId("/Applications/custom.app"), false);
    NodeAssert.equal(isKnownNotificationApplicationId("unknown.application"), false);
    NodeAssert.equal(isKnownNotificationApplicationId(null), false);
    NodeAssert.throws(() => (apps as { id: string; label: string }[]).pop());
    NodeAssert.throws(() => {
      (apps[0] as { label: string }).label = "changed";
    });
    NodeAssert.equal(listNotificationApplications().length, 37);
  },
);

NodeTest.test(
  "muting identifies the detecting app rather than the browser meeting provider",
  () => {
    const browser = { source: "browser", platform: "zoom", browserBundleId: "com.google.Chrome" };
    NodeAssert.equal(notificationApplicationId(browser), "com.google.Chrome");
    NodeAssert.equal(isDetectedNotificationSilenced(["us.zoom.xos"], browser), false);
    NodeAssert.equal(isDetectedNotificationSilenced(["com.google.Chrome"], browser), true);
    NodeAssert.equal(
      notificationApplicationId({ ...browser, browserBundleId: "com.google.chrome" }),
      "com.google.Chrome",
    );
    NodeAssert.equal(
      notificationApplicationId({ ...browser, browserBundleId: "unknown.browser" }),
      undefined,
    );
    NodeAssert.equal(notificationApplicationId({ source: "browser", platform: "zoom" }), undefined);
    NodeAssert.equal(
      notificationApplicationId({ source: "native", platform: "zoom" }),
      "us.zoom.xos",
    );
    NodeAssert.equal(
      notificationApplicationId({ source: "native", platform: "teams" }),
      "com.microsoft.teams2",
    );
    NodeAssert.equal(
      isDetectedNotificationSilenced(["us.zoom.xos"], { source: "native", platform: "zoom" }),
      true,
    );
    NodeAssert.equal(
      notificationApplicationId({ source: "native", bundleId: "com.apple.FaceTime" }),
      "com.apple.FaceTime",
    );
    NodeAssert.equal(
      notificationApplicationId({
        source: "native",
        platform: "zoom",
        bundleId: "unknown.application",
      }),
      undefined,
    );
    NodeAssert.equal(notificationApplicationId({ source: "native", platform: "call" }), undefined);
    NodeAssert.equal(
      isDetectedNotificationSilenced(["us.zoom.xos"], { source: "calendar", platform: "zoom" }),
      false,
    );
  },
);
