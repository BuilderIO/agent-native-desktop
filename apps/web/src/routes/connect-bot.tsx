import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/connect-bot")({
  beforeLoad: ({ location }) => {
    throw redirect({ href: `/settings/assistants/connect${location.searchStr}`, replace: true });
  },
});
