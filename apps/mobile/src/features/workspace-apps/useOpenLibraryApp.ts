import { useGT } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import type { LibraryApp, MacCopy } from "./macLibrary";
import { useLibrary } from "./useLibrary";
import { useOpenEditor } from "./useOpenEditor";

/** Opens the copy of an app a tap stands for. With two Macs and no choice yet, asks once. */
export function useOpenLibraryApp() {
  const gt = useGT();
  const openEditor = useOpenEditor();
  const { pick } = useLibrary();
  return (app: LibraryApp) => {
    const openCopy = (copy: MacCopy) =>
      openEditor({ id: app.id, macId: copy.environmentId, macApp: copy.app });
    if (app.source.kind === "mac") return openCopy(app.source);
    if (app.source.kind !== "choose") return openEditor({ id: app.id });
    Dialog.alert(app.name, gt`Which Mac?`, [
      ...app.copies.map((copy) => ({
        text: copy.macName,
        onPress: () => {
          void pick(app.id, copy.environmentId);
          openCopy(copy);
        },
      })),
      { text: gt`Cancel`, style: "cancel" as const },
    ]);
  };
}
