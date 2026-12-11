const MEETINGS_LAB = "clips.meetings";
const VOICE_LAB = "clips.wisprflow";

export type NativeLabs = { readonly meetings: boolean; readonly voice: boolean };
export const nativeLabsOff: NativeLabs = { meetings: false, voice: false };

// A lab's server default does not count: meeting notes and dictation run only after the person turns them on.
const explicitlyOn = (state: unknown) =>
  typeof state === "object" &&
  state !== null &&
  "enabled" in state &&
  state.enabled === true &&
  "source" in state &&
  state.source !== "default";

export async function readNativeLabs(
  session: Pick<Electron.Session, "fetch">,
  baseUrl: string,
): Promise<NativeLabs> {
  try {
    const response = await session.fetch(
      `${baseUrl.replace(/\/+$/, "")}/_agent-native/actions/get-lab-states`,
      { credentials: "include", redirect: "error" },
    );
    if (!response.ok) return nativeLabsOff;
    const body: unknown = await response.json();
    if (typeof body !== "object" || body === null) return nativeLabsOff;
    const states: Record<string, unknown> =
      "result" in body && typeof body.result === "object" && body.result !== null
        ? (body.result as Record<string, unknown>)
        : (body as Record<string, unknown>);
    return { meetings: explicitlyOn(states[MEETINGS_LAB]), voice: explicitlyOn(states[VOICE_LAB]) };
  } catch {
    return nativeLabsOff;
  }
}
