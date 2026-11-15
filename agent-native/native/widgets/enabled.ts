/**
 * Per-product desktop widget enablement (Steve 11/4: each product's widget is independent and runs
 * standalone; the shell owns no product widget). Design is still deciding the settings UI, so this
 * is a simple flag each product reads - no UI yet - defaulting to on. Keep ids stable: products and
 * the future Settings screen key off them.
 */
export const PRODUCT_WIDGET_IDS = ["meeting-notes", "voice", "clips"] as const;
export type ProductWidgetId = (typeof PRODUCT_WIDGET_IDS)[number];

const ENABLED_BY_DEFAULT: Readonly<Record<ProductWidgetId, boolean>> = {
  "meeting-notes": true,
  voice: true,
  clips: true,
};

/** Values an operator or a future Settings screen can set; anything absent falls back to on. */
let overrides: Partial<Record<ProductWidgetId, boolean>> = {};

export function isProductWidgetEnabled(id: ProductWidgetId): boolean {
  return overrides[id] ?? ENABLED_BY_DEFAULT[id];
}

/** No UI ships yet; this is the seam the future per-widget Settings toggles will call. */
export function setProductWidgetEnabled(id: ProductWidgetId, enabled: boolean): void {
  overrides = { ...overrides, [id]: enabled };
}
