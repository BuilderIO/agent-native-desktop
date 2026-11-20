import { describe, expect, it } from "vite-plus/test";
import { allApps, phoneApps } from "../workspace-apps/mobileApps";
import { hostedAppTarget, hostedMessageText } from "./hostedAppPane";

const base = "https://labs.agent-native.com/mail-2";
const teamChatBase = "https://labs.agent-native.com/slack-2";

describe("hosted app routes", () => {
  it("keeps live app context out of the visible user message", () => {
    const text = "Read my draft";
    expect(
      hostedMessageText(
        `${text}\n\n<mobile_app_context>\n{"screen":"hand edited draft"}\n</mobile_app_context>`,
      ),
    ).toBe(text);
    expect(hostedMessageText(text)).toBe(text);
    expect(hostedMessageText("Explain <mobile_app_context>")).toBe("Explain <mobile_app_context>");
  });
  it("opens registered app routes returned by the hosted agent", () => {
    const url = `${base}/_agent-native/open?app=mail-2&view=inbox`;
    expect(hostedAppTarget(JSON.stringify({ app: "mail-2", url }))).toMatchObject({
      app: "mail",
      name: "Mail",
      baseUrl: base,
      url,
    });
    expect(hostedAppTarget({ url: `${base}/thread/one` })).toMatchObject({
      url: `${base}/thread/one`,
    });
    expect(hostedAppTarget({ url: `${teamChatBase}/home` })).toMatchObject({
      app: "team-chat",
      name: "Team Chat",
      baseUrl: teamChatBase,
      url: `${teamChatBase}/home`,
      icon: "messages",
    });
    expect(phoneApps.some((app) => app.app === "team-chat")).toBe(true);
    expect(allApps.find((app) => app.app === "team-chat")).toMatchObject({
      app: "team-chat",
      name: "Team Chat",
      baseUrl: teamChatBase,
      icon: "messages",
      ready: true,
    });
  });

  it("refuses malformed results and routes outside a registered app", () => {
    for (const result of [
      null,
      "not json",
      {},
      { url: `${base}-evil/home` },
      { url: "https://evil.example/mail-2/home" },
      { url: "javascript:alert(1)" },
      { url: "https://labs.agent-native.com/not-an-app" },
    ]) {
      expect(hostedAppTarget(result)).toBeNull();
    }
  });
});
