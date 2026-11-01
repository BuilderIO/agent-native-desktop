/** Local builds never discover or unlock a real signing identity. */
export function configureAdHocSigningEnvironment(env: Record<string, string | undefined>) {
  for (const key of Object.keys(env)) {
    if (key.startsWith("CSC_") || key.startsWith("APPLE_") || key === "CODESIGN_IDENTITY")
      delete env[key];
  }
  env.CSC_IDENTITY_AUTO_DISCOVERY = "false";
  return env;
}
