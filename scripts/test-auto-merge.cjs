const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");

const workflow = readFileSync(".github/workflows/auto-merge-dependabot.yml", "utf8")
  .replace(/\r\n/g, "\n");
const script = workflow.split("          script: |\n")[1]
  .split("\n")
  .map((line) => line.replace(/^            /, ""))
  .join("\n");
const runScript = new (Object.getPrototypeOf(async function () {}).constructor)(
  "context",
  "github",
  script,
);

function fixture() {
  const calls = [];
  const context = {
    repo: { owner: "owner", repo: "repo" },
    payload: {
      workflow_run: {
        head_repository: { full_name: "owner/repo" },
        head_branch: "dependabot/example",
        head_sha: "validated-sha",
      },
    },
  };
  const pullRequest = {
    number: 42,
    node_id: "pr-id",
    user: { login: "dependabot[bot]" },
    base: { ref: "main" },
    head: { sha: "validated-sha" },
  };
  const github = {
    graphql: async (...args) => calls.push(["graphql", ...args]),
    rest: {
      pulls: {
        list: async () => ({ data: [pullRequest] }),
        merge: async (args) => calls.push(["merge", args]),
      },
    },
  };
  return { calls, context, github, pullRequest };
}

test("enables auto-merge for the validated head", async () => {
  const { calls, context, github } = fixture();
  await runScript(context, github);
  assert.equal(calls.length, 1);
  assert.match(calls[0][1], /expectedHeadOid: \$headSha/);
  assert.deepEqual(calls[0][2], { pullRequestId: "pr-id", headSha: "validated-sha" });
});

test("merges the validated head if GitHub reports a clean PR", async () => {
  const { calls, context, github } = fixture();
  github.graphql = async () => {
    throw {
      errors: [{ type: "UNPROCESSABLE", message: "Pull request Pull request is in clean status" }],
    };
  };
  await runScript(context, github);
  assert.deepEqual(calls, [
    ["merge", {
      owner: "owner",
      repo: "repo",
      pull_number: 42,
      sha: "validated-sha",
      merge_method: "squash",
    }],
  ]);
});

test("does not fall back on unrelated errors", async () => {
  const { calls, context, github } = fixture();
  const error = { errors: [{ type: "FORBIDDEN", message: "Not permitted" }] };
  github.graphql = async () => { throw error; };
  await assert.rejects(runScript(context, github), (actual) => actual === error);
  assert.deepEqual(calls, []);
});

test("ignores changed heads, non-Dependabot authors, other bases and forks", async () => {
  for (const change of [
    ({ pullRequest }) => { pullRequest.head.sha = "new-sha"; },
    ({ pullRequest }) => { pullRequest.user.login = "someone-else"; },
    ({ pullRequest }) => { pullRequest.base.ref = "other"; },
    ({ context }) => { context.payload.workflow_run.head_repository.full_name = "fork/repo"; },
  ]) {
    const data = fixture();
    change(data);
    await runScript(data.context, data.github);
    assert.deepEqual(data.calls, []);
  }
});
