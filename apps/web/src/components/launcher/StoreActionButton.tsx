import type * as React from "react";
import { Button } from "../ui/button";

export function StoreActionButton({
  installed,
  prominent = false,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "variant" | "size"> & {
  installed: boolean;
  // A detail page's Open is the bright primary action, like Get.
  prominent?: boolean;
}) {
  return (
    <Button
      size="store-pill"
      variant={installed && !prominent ? "store-open" : "store-get"}
      data-store-action={installed ? "open" : "get"}
      {...props}
    />
  );
}
