import { expect, it } from "vite-plus/test";
import { applyGuestSurface } from "./guestSurface";

function element() {
  const attributes = new Map<string, string>();
  const properties = new Map<string, string>();
  return {
    attributes,
    properties,
    setAttribute: (name: string, value: string) => attributes.set(name, value),
    removeAttribute: (name: string) => attributes.delete(name),
    style: {
      setProperty: (name: string, value: string) => properties.set(name, value),
      removeProperty: (name: string) => properties.delete(name),
    },
  };
}

it("sets the adopted colour on body as well, because the bootstrap style there is unlayered", async () => {
  // apps/web/index.html has an inline `body { background: #ffffff }` (and `html.dark body { #000000 }`) for the first
  // paint; an unlayered inline rule beats the bundled CSS, so painting only the root left body white.
  const root = element();
  const body = element();
  applyGuestSurface("rgb(10, 10, 10)", root, body);
  expect(root.attributes.get("data-guest-surface")).toBe("rgb(10, 10, 10)");
  expect(root.properties.get("--shell-app-surface")).toBe("rgb(10, 10, 10)");
  expect(body.properties.get("background-color")).toBe("rgb(10, 10, 10)");

  applyGuestSurface(null, root, body);
  expect(body.properties.has("background-color")).toBe(false);
});
