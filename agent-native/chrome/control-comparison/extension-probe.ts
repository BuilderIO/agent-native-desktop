// Bundled into an ignored test artifact by native-host/proof.ts; never a shipping entrypoint.
import { LeaseBoundControl } from "../control/index";

(globalThis as any).runControlProbe = async (tabId: number, origin: string) => {
  const control = new LeaseBoundControl();
  const taskId = crypto.randomUUID();
  control.grant(taskId, tabId, [origin]);
  let sequence = 0;
  const rows: Array<{ task: string; status: string }> = [];
  const call = (command: any) => control.execute({ id: String(++sequence), taskId, command });
  try {
    await call({ type: "attach", tabId, allowedOrigins: [origin] });
    rows.push({ task: "actual-debugger-attach", status: "pass" });
    const observation: any = await call({
      type: "observe",
      includeScreenshot: false,
      maxNodes: 100,
    });
    const target = (name: string, role?: string) => ({
      observationId: observation.observationId,
      backendNodeId: observation.nodes.find(
        (n: any) => n.name === name && (!role || n.role === role),
      ).backendNodeId,
    });
    await call({ type: "click", target: target("Press") });
    rows.push({ task: "actual-debugger-click", status: "pass" });
    const next: any = await call({ type: "observe", includeScreenshot: false, maxNodes: 100 });
    const input = next.nodes.find((n: any) => n.name === "Input" && n.role === "textbox");
    await call({
      type: "type",
      target: { observationId: next.observationId, backendNodeId: input.backendNodeId },
      text: "QA test typed",
    });
    rows.push({ task: "actual-debugger-type", status: "pass" });
    await call({ type: "scroll", deltaX: 0, deltaY: 500, x: 100, y: 100 });
    rows.push({ task: "actual-debugger-scroll", status: "pass" });
    try {
      await call({ type: "navigate", url: "https://ungranted.invalid/" });
      throw new Error("Origin veto missing");
    } catch (error) {
      if (error instanceof Error && error.message === "Origin veto missing") throw error;
    }
    rows.push({ task: "actual-debugger-origin-veto", status: "pass" });
    const bounds: any = await call({ type: "observe", includeScreenshot: false, maxNodes: 1 });
    if (bounds.nodes.length > 1) throw new Error("Unbounded observation");
    rows.push({ task: "actual-debugger-bounds", status: "pass" });
    await control.revoke(taskId);
    try {
      await call({ type: "observe" });
      throw new Error("Revoke missing");
    } catch (error) {
      if (error instanceof Error && error.message === "Revoke missing") throw error;
    }
    rows.push({ task: "actual-debugger-revoke", status: "pass" });
    return rows;
  } finally {
    await control.emergencyStopAll();
  }
};
