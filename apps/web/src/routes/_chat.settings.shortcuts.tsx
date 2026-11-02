import { createFileRoute } from "@tanstack/react-router";
import { AppShortcutsSettings } from "@agent-native/shell/settings/appShortcuts";
import { SettingsPageContainer } from "../components/settings/settingsLayout";

export const Route = createFileRoute("/_chat/settings/shortcuts")({ component: ShortcutsPage });
function ShortcutsPage() {
  return (
    <SettingsPageContainer>
      <AppShortcutsSettings bridge={window.desktopBridge?.appShortcuts} />
    </SettingsPageContainer>
  );
}
