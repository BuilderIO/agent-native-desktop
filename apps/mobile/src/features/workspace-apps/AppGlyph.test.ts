import * as NodeFS from "node:fs";
import { expect, it } from "vite-plus/test";

import { APP_ICON_KEYS } from "@agent-native/shell/appIconKeys";

const source = NodeFS.readFileSync(new URL("./AppGlyph.tsx", import.meta.url), "utf8");

it("maps every shared icon key to a glyph", () => {
  for (const key of APP_ICON_KEYS) {
    const name = `Icon${key
      .split("-")
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join("")}`;
    expect(source).toContain(`from "@tabler/icons-react-native/${name}"`);
    expect(source).toMatch(new RegExp(`"?${key}"?: ${name},`));
  }
});
