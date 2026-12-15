import { describe, expect, it } from "vite-plus/test";
import { renderToStaticMarkup } from "react-dom/server";
import { SignInPage } from "./sign-in.tsx";

const noop = () => {};
const render = () =>
  renderToStaticMarkup(
    <SignInPage
      serverHost="clips.agent-native.com"
      serverReachable
      onChangeServer={noop}
      onPasswordSignIn={async () => "signed-in"}
      onVerifyCode={async () => {}}
      onSignedIn={noop}
      onUseBrowser={noop}
      onMagicLink={async () => {}}
      magicLinkSentEmail={null}
      onMagicLinkBack={noop}
    />,
  );

describe("Clips sign-in panel", () => {
  it("offers Continue with Google and Continue with ChatGPT, in that order, beside the email form", () => {
    const html = render();
    const google = html.indexOf("Continue with Google");
    const chatgpt = html.indexOf("Continue with ChatGPT");
    expect(google).toBeGreaterThan(-1);
    expect(chatgpt).toBeGreaterThan(google);
    expect(html).not.toContain("Sign in with Google");
    expect(html).toContain('type="email"');
  });

  it("keeps the provider buttons in one stack so the gap between them stays small", () => {
    const html = render();
    expect(html).toMatch(
      /class="signin-providers"[^>]*>.*Continue with Google.*Continue with ChatGPT/s,
    );
  });
});
