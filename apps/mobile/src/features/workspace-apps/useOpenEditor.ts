import { useNavigation } from "@react-navigation/native";
import { usesPhoneChatShell } from "../agent-native-chat/chatBackend";
import { editorApp, type EditorTarget } from "./editorCompanion";
import { useOpenWorkspaceApp } from "./useOpenWorkspaceApp";

export function useOpenEditor() {
  const navigation = useNavigation();
  const open = useOpenWorkspaceApp();
  return (target: EditorTarget) => {
    if (usesPhoneChatShell()) {
      open(editorApp(target));
    } else navigation.navigate("LauncherEditor", target);
  };
}
