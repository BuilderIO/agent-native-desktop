import { cn } from "../../lib/utils.ts";
import { CubeLoader, type CubeLoaderProps } from "./cube-loader.tsx";

export function Spinner({ className, ...props }: CubeLoaderProps) {
  return <CubeLoader className={cn("size-4", className)} {...props} />;
}
