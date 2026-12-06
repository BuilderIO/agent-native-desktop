import { createFileRoute } from "@tanstack/react-router";

import { AssistantConnectionsSettings } from "../components/alwaysOn/AssistantConnectionsSettings";

export const Route = createFileRoute("/_chat/settings/assistants")({
  component: AssistantConnectionsSettings,
});
