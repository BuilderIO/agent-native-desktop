import type { IconProps, TablerIcon } from "@tabler/icons-react";

/** Dispatch MVP outline stroke for every Builder-owned Tabler icon (ENG-14724). */
export const ICON_STROKE = 1.25;

/** A Tabler icon at the MVP stroke. Sizes in the MVP are 16 (default), 14 and 12. */
export function ShellIcon({
  icon: Glyph,
  size = 16,
  stroke = ICON_STROKE,
  ...props
}: Omit<IconProps, "size" | "stroke" | "ref"> & {
  icon: TablerIcon;
  size?: number | undefined;
  stroke?: number | undefined;
}) {
  return <Glyph aria-hidden="true" size={size} stroke={stroke} {...props} />;
}
