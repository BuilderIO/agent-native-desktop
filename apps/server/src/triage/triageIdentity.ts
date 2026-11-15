/**
 * Product identity for in-app triage, in one place: a triage prompt is behaviour, so no other project's name or repo may
 * reach one. triageIdentity.test.ts fails on either.
 */
export const TRIAGE_PRODUCT_NAME = "Agent-Native";

/** Our own repository. It is private, so a prompt must never assume a user can read or post to it. */
export const TRIAGE_REPO_SLUG = "BuilderIO/agent-native-desktop";

export const TRIAGE_REPO_URL = `https://github.com/${TRIAGE_REPO_SLUG}`;
