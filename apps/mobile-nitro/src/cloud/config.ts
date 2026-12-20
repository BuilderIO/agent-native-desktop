// Fork builds keep upstream Clerk and Relay configuration out of source; supply via env when needed.
export const CLERK_PUBLISHABLE_KEY = process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY?.trim() ?? "";
export const CLERK_RELAY_JWT_TEMPLATE = "t3-relay";
export const RELAY_URL = process.env.T3CODE_RELAY_URL?.trim() ?? "";
