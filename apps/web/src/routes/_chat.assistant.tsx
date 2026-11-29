import { createFileRoute } from "@tanstack/react-router";

import { AlwaysOnFeedPage } from "../components/alwaysOn/AlwaysOnFeedPage";

export const Route = createFileRoute("/_chat/assistant")({
  component: AlwaysOnFeedPage,
});
