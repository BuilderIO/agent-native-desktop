import { createFileRoute, redirect } from "@tanstack/react-router";

// Setup no longer has its own screen; old links to it land on the home route.
export const Route = createFileRoute("/welcome")({
  beforeLoad: () => {
    throw redirect({ to: "/", replace: true });
  },
});
