import { createFileRoute } from "@tanstack/react-router";

import { ProactiveFeedPage } from "../components/appCards/ProactiveFeedPage";

export const Route = createFileRoute("/_chat/assistant")({
  component: ProactiveFeedPage,
});
