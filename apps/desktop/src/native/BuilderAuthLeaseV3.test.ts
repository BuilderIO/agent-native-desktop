import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import {
  BUILDER_AUTH_LEASE_ID_FLAG,
  builderAuthLeaseCommitment,
  builderAuthLeaseId,
} from "./BuilderAuthLeaseV3.ts";

const flag = (id: string) => `${BUILDER_AUTH_LEASE_ID_FLAG}${id}`;

NodeTest.test("a single well-formed lease id is the immutable commitment", () => {
  NodeAssert.equal(builderAuthLeaseId([flag("lease_owner_gen_0001")]), "lease_owner_gen_0001");
  NodeAssert.equal(builderAuthLeaseId(["--other-flag", flag("abcdefgh")]), "abcdefgh");
  const commitment = builderAuthLeaseCommitment([flag("lease_owner_gen_0001")]);
  NodeAssert.deepEqual(commitment, { leaseId: "lease_owner_gen_0001" });
  NodeAssert.equal(Object.isFrozen(commitment), true);
  NodeAssert.deepEqual(Object.keys(commitment!), ["leaseId"]);
});

NodeTest.test("absence, duplication and malformed ids yield no commitment", () => {
  const refused: string[][] = [
    [],
    ["--agent-native-proof-profile=qa-builder-auth"],
    [flag("short")],
    [flag("has space here")],
    [flag("has/slash")],
    [flag("has.dot.value")],
    [flag("https://builder.io/cli-auth")],
    [flag("a".repeat(129))],
    [flag("lease_owner_gen_0001"), flag("lease_owner_gen_0002")],
    [flag("lease_owner_gen_0001"), flag("lease_owner_gen_0001")],
  ];
  for (const argv of refused) {
    NodeAssert.equal(builderAuthLeaseId(argv), undefined, argv.join(" "));
    NodeAssert.equal(builderAuthLeaseCommitment(argv), undefined, argv.join(" "));
  }
});
