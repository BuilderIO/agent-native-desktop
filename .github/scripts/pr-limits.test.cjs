const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const { verifyOpenLimit } = require("./pr-limits.cjs");

function fixture(t) {
  t.mock.method(fs, "readFileSync", () => "github:maintainer\n");
  const inputs = { pr_number: "12", head_sha: "a".repeat(40), base_sha: "b".repeat(40) };
  const context = {
    repo: { owner: "example", repo: "desktop" },
    ref: "refs/heads/main",
    sha: inputs.base_sha,
    payload: { inputs, sender: { login: "maintainer" } },
  };
  const pr = {
    number: 12,
    state: "OPEN",
    baseRef: { name: "main", target: { oid: inputs.base_sha } },
    headRef: { target: { oid: inputs.head_sha } },
    headRefOid: inputs.head_sha,
    author: { login: "contributor", type: "User" },
    labels: { nodes: [], pageInfo: { hasNextPage: false } },
    timelineItems: { nodes: [] },
  };
  const repository = { pullRequest: pr };
  const search = { nodes: [{ number: 1 }, { number: 2 }] };
  const github = {
    graphql: async (_, variables) => (variables.q ? { search } : { repository }),
    rest: {
      repos: { getCollaboratorPermissionLevel: async () => ({ data: { permission: "read" } }) },
    },
  };
  const core = {
    info: t.mock.fn(),
    notice: t.mock.fn(),
    setFailed: t.mock.fn(),
    summary: { addRaw: t.mock.fn(() => ({ write: async () => {} })) },
  };
  return { github, context, core, pr, search };
}

test("an exempt bot produces a result bound to the PR, head and main", async (t) => {
  const data = fixture(t);
  data.pr.author.type = "Bot";
  assert.equal(await verifyOpenLimit(data), "exempt:bot");
  assert.equal(
    data.core.summary.addRaw.mock.calls[0].arguments[0],
    `PR #12 | head ${data.pr.headRefOid} | main ${data.pr.baseRef.target.oid} | exempt:bot`,
  );
});

test("allow a contributor with two older PRs", async (t) => {
  const data = fixture(t);
  assert.equal(await verifyOpenLimit(data), "allow");
  assert.equal(data.core.setFailed.mock.callCount(), 0);
});

test("would-close fails verification without closing or commenting", async (t) => {
  const data = fixture(t);
  data.search.nodes.push({ number: 3 });
  data.pr.timelineItems.nodes.push({ actor: data.pr.author });
  assert.equal(await verifyOpenLimit(data), "would-close");
  assert.equal(data.core.setFailed.mock.callCount(), 1);
});

test("honor a maintainer reopening the PR independently of the dispatcher", async (t) => {
  const data = fixture(t);
  data.search.nodes.push({ number: 3 });
  data.context.payload.sender = data.pr.author;
  data.pr.timelineItems.nodes.push({ actor: { login: "maintainer" } });
  assert.equal(await verifyOpenLimit(data), "allow");
});

for (const revision of ["head", "main"]) {
  test(`reject a moved ${revision} before recording a result`, async (t) => {
    const data = fixture(t);
    data.github.rest.repos.getCollaboratorPermissionLevel = async () => {
      if (revision === "head") data.pr.headRef.target.oid = "c".repeat(40);
      else data.pr.baseRef.target.oid = "c".repeat(40);
      return { data: { permission: "read" } };
    };
    await assert.rejects(verifyOpenLimit(data), /requested head and main/);
    assert.equal(data.core.summary.addRaw.mock.callCount(), 0);
  });
}
