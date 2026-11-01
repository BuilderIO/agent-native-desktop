import { createFileRoute } from "@tanstack/react-router";
import { NativeSettings } from "../components/settings/native/NativeSettings";

export const Route = createFileRoute("/_chat/settings/native")({ component: NativeSettings });
