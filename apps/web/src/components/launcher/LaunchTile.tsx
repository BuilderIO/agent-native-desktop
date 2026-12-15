import type { ShellAppEntry } from "@agent-native/shell";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { Spinner } from "../ui/spinner";
import { AppTile } from "./StoreArt";

export function LaunchTile({
  app,
  pending,
}: {
  app: ShellAppEntry | ArtcraftApp;
  pending: boolean;
}) {
  return (
    <span className="relative grid place-items-center">
      <AppTile app={app} />
      {pending && (
        <span className="absolute inset-0 grid place-items-center rounded-xl bg-background/75">
          <Spinner size="lg" />
        </span>
      )}
    </span>
  );
}
