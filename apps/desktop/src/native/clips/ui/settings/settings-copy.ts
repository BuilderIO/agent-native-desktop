// Clips update control copy, from the current app's renderUpdateControl (app.tsx ~7990-8040):
// the downloaded/ready state's button reads "Restart to install", otherwise "Check now".
export type UpdateAction = "check" | "install";

export function updateButtonLabel(action: UpdateAction): string {
  return action === "install" ? "Restart to install" : "Check now";
}

export function updateButtonEmphasis(action: UpdateAction): "primary" | "soft" {
  return action === "install" ? "primary" : "soft";
}
