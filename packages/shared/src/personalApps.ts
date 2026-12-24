import * as Schema from "effect/Schema";

export const appDigest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const revision = Schema.String.check(Schema.isPattern(/^[a-f0-9-]{36}$/));
const app = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,79}$/));
export const portableMods = Schema.Array(
  Schema.Literals([
    "independent-theme",
    "match-theme",
    "original-tabs",
    "agent-mentions",
    "color-variants",
    "photo-copy",
    "photo-fill",
  ]),
).check(Schema.isMaxLength(6));
export const personalHead = Schema.Struct({
  app,
  revision,
  digest: appDigest,
  updatedAt: Schema.String,
});
export type PersonalHead = typeof personalHead.Type;
export const personalLibrary = Schema.Struct({
  owner: appDigest,
  items: Schema.Array(personalHead).check(Schema.isMaxLength(500)),
  removed: Schema.Array(Schema.Struct({ app, revision })).check(Schema.isMaxLength(500)),
});
export type PersonalLibrary = typeof personalLibrary.Type;

export const personalRequest = Schema.Struct({
  operation: Schema.Literals(["list", "inspect", "save", "restore", "remove"]),
  environment: Schema.String.check(Schema.isMaxLength(128)),
  owner: Schema.optionalKey(appDigest),
  app: Schema.optionalKey(app),
  expected: Schema.optionalKey(revision),
  local: Schema.optionalKey(appDigest),
  mods: Schema.optionalKey(portableMods),
});
export type PersonalRequest = typeof personalRequest.Type;
export type PersonalReply =
  | { status: "library"; library: PersonalLibrary }
  | { status: "local"; digest: string; customized: boolean }
  | { status: "saved"; item: PersonalHead }
  | { status: "restored"; item: PersonalHead; mods: readonly string[] }
  | {
      status:
        | "signed-out"
        | "offline"
        | "changed"
        | "private"
        | "incompatible"
        | "cancelled"
        | "removed"
        | "failed";
    };
