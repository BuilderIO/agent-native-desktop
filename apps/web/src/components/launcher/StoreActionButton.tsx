import type * as React from "react";
import { Button } from "../ui/button";

export function StoreActionButton({
  installed,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "variant" | "size"> & { installed: boolean }) {
  return (
    <Button
      size="store-pill"
      variant={installed ? "store-open" : "store-get"}
      data-store-action={installed ? "open" : "get"}
      {...props}
    />
  );
}
