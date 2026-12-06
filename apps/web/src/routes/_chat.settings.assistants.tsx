import { createFileRoute } from "@tanstack/react-router";

import { AssistantsSettings } from "../components/alwaysOn/AssistantsSettings";

export const Route = createFileRoute("/_chat/settings/assistants")({
  component: AssistantsSettings,
});
