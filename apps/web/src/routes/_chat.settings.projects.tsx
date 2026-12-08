import { IS_AGENT_NATIVE } from "../branding";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { ProjectsSettings } from "../components/settings/ProjectsSettings";

export const Route = createFileRoute("/_chat/settings/projects")({
  beforeLoad: () => {
    if (IS_AGENT_NATIVE) throw redirect({ to: "/settings/general", replace: true });
  },
  component: ProjectsSettings,
});
