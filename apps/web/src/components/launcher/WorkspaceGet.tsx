import { useStoreGet } from "./storeGet";
import type { ShellAppEntry } from "@agent-native/shell/appProfile";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { startAppInstall } from "./installChat";
import { acquireWorkspace, useLibrary } from "./library";
import { AppGetProgress } from "./AppGetProgress";
import { StoreActionButton } from "./StoreActionButton";

export function WorkspaceGet({
  app,
  installed,
  prominent,
  name,
  open,
}: {
  app: ShellAppEntry;
  installed: boolean;
  prominent: boolean;
  name: string;
  open: () => void | Promise<boolean | void>;
}) {
  const gt = useGT();
  const router = useRouter();
  const { getting, cancelEditorGet } = useLibrary();
  const id = app.catalogId ?? app.appId;
  const pending = getting.includes(id);
  const action = installed ? gt("Open") : gt("Get");
  function start() {
    if (pending) return;
    if (installed) return open();
    const location = router?.state.location;
    const install = startAppInstall(id, () => router?.state.location === location, {
      router,
      fromEditor: false,
      workspace: app,
      name,
    });
    void acquireWorkspace(app, install, open);
  }
  useStoreGet("workspace:" + app.profileId, !pending && !installed ? start : undefined);
  if (pending)
    return (
      <AppGetProgress
        appId={id}
        prominent={prominent}
        actionLabel={action}
        label={gt("Preparing…")}
        name={name}
        onCancel={cancelEditorGet.get(id)}
      />
    );
  return (
    <StoreActionButton
      installed={installed}
      prominent={prominent}
      aria-label={gt("{action} {name}", { action, name })}
      onClick={start}
    >
      {action}
    </StoreActionButton>
  );
}
