import { useNavigation } from "@react-navigation/native";
import { usesPhoneChatShell } from "../agent-native-chat/chatBackend";
import { editorApp, type EditorTarget } from "./editorCompanion";
import { useOpenWorkspaceApp } from "./useOpenWorkspaceApp";

export function useOpenEditor() {
  const navigation = useNavigation();
  const open = useOpenWorkspaceApp();
  return (target: EditorTarget) => {
    if (
      usesPhoneChatShell() &&
      (target.id === "t3" ||
        (target.macApp && target.id !== "excalidraw" && target.id !== "jspaint"))
    ) {
      open(editorApp(target));
    } else navigation.navigate("LauncherEditor", target);
  };
}
