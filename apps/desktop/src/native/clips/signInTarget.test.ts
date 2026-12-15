import { expect, it } from "vite-plus/test";
import { clipsSignInTarget } from "./signInTarget.ts";

it("opens the app itself when no provider was chosen", () => {
  expect(clipsSignInTarget("https://clips.agent-native.com/").href).toBe(
    "https://clips.agent-native.com/",
  );
});

it("opens the sign-in page with the chosen provider", () => {
  expect(clipsSignInTarget("https://clips.agent-native.com/", "chatgpt").href).toBe(
    "https://clips.agent-native.com/sign-in?signin_provider=chatgpt",
  );
  expect(
    clipsSignInTarget("https://clips.agent-native.com/", "google").searchParams.get(
      "signin_provider",
    ),
  ).toBe("google");
});
