import { expect, it } from "vite-plus/test";
import {
  isLocalWebEditable,
  isLocalWebId,
  LOCAL_WEB_EDITABLE,
  LOCAL_WEB_IDS,
} from "./localWebApps.ts";

it("lists each local web app once and only enables apps it lists", () => {
  expect(new Set(LOCAL_WEB_IDS).size).toBe(LOCAL_WEB_IDS.length);
  for (const id of LOCAL_WEB_EDITABLE) expect(LOCAL_WEB_IDS).toContain(id);
  expect(isLocalWebId("memos")).toBe(true);
  expect(isLocalWebId("syncthing")).toBe(true);
  expect(isLocalWebId("opencode")).toBe(false);
  expect(isLocalWebEditable("not-an-app")).toBe(false);
});
