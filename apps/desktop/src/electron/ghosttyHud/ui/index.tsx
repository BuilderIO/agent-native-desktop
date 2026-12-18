import "./hud.css";
import { createRoot } from "react-dom/client";
import { GhosttyHudApp } from "./GhosttyHudApp.tsx";

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(<GhosttyHudApp />);
}
