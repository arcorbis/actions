'use strict';

const assert = require("node:assert/strict");
const test = require("node:test");
const { mergeRelease, readOptions } = require("../merge-release/merge-release.js");

const HEAD = "1".repeat(40);
const OTHER = "2".repeat(40);

const validEnv = {
  GH_REPO: "o/r",
  PULL_REQUEST: "12",
  CHECKS_TOKEN: "c",
  MERGE_TOKEN: "m",
};

test("readOptions accepts valid input", () => {
  const options = readOptions({
    ...validEnv,
    MERGE_METHOD: "squash",
    START_TIMEOUT: "5",
    REQUIRED_CHECKS_TIMEOUT: "99999",
    REQUIRED_CHECKS_JSON: '["a","b"]',
  });
  assert.deepEqual(options, {
    repo: "o/r",
    pullRequest: "12",
    mergeMethod: "squash",
    checksToken: "c",
    mergeToken: "m",
    startTimeout: 5,
    requiredTimeout: 99999,
    requiredChecks: ["a", "b"],
  });
});

test("readOptions applies defaults", () => {
  const options = readOptions(validEnv);
  assert.equal(options.mergeMethod, "merge");
  assert.equal(options.startTimeout, 300);
  assert.equal(options.requiredTimeout, 1800);
  assert.deepEqual(options.requiredChecks, []);
});

test("readOptions refuses invalid input", () => {
  const bad = [
    [{ REQUIRED_CHECKS_JSON: '{"a":1}' }, /required-checks/],
    [{ REQUIRED_CHECKS_JSON: "[1]" }, /required-checks/],
    [{ REQUIRED_CHECKS_JSON: '["  "]' }, /required-checks/],
    [{ REQUIRED_CHECKS_JSON: "not json" }, /JSON|token/i],
    [{ START_TIMEOUT: "-1" }, /timeouts/],
    [{ START_TIMEOUT: "1.5" }, /timeouts/],
    [{ START_TIMEOUT: "100000" }, /timeouts/],
    [{ REQUIRED_CHECKS_TIMEOUT: "abc" }, /timeouts/],
    [{ MERGE_METHOD: "fast-forward" }, /merge-method/],
    [{ PULL_REQUEST: "0" }, /pull-request-number/],
    [{ PULL_REQUEST: "01" }, /pull-request-number/],
    [{ PULL_REQUEST: "" }, /pull-request-number/],
    [{ PULL_REQUEST: "1a" }, /pull-request-number/],
  ];
  for (const [override, message] of bad) {
    assert.throws(() => readOptions({ ...validEnv, ...override }), message, JSON.stringify(override));
  }
});

const run = (id, name, conclusion = "success", extra = {}) => ({
  id,
  name,
  head_sha: HEAD,
  app: { slug: "github-actions" },
  status: conclusion === null ? "in_progress" : "completed",
  conclusion,
  ...extra,
});


function harness(scenario) {
  const calls = [];
  let time = 0;
  let sleeps = 0;
  let headReads = 0;
  let polls = 0;
  const clock = {
    now: () => time,
    sleep: async (ms) => {
      sleeps++;
      time += ms;
    },
  };
  const gh = async (args, token) => {
    calls.push({ args, token });
    if (args[0] === "pr" && args[1] === "view") {
      const heads = scenario.heads ?? [HEAD];
      return `${heads[Math.min(headReads++, heads.length - 1)]}\n`;
    }
    if (args[0] === "pr" && args[1] === "checks") {
      return args.includes("--watch") ? "" : "build\n";
    }
    if (args[0] === "pr" && args[1] === "merge") return "";
    if (args[0] === "api" && args.includes("--paginate")) {
      return JSON.stringify([{ check_runs: scenario.checkRuns?.(polls++) ?? [] }]);
    }
    if (args[0] === "api" && args.includes("PUT")) {
      return JSON.stringify(scenario.mergeResponse ?? { merged: true });
    }
    throw new Error(`unexpected gh call ${args.join(" ")}`);
  };
  return { gh, clock, calls, sleeps: () => sleeps, polls: () => polls };
}

const options = (extra = {}) => ({
  repo: "o/r",
  pullRequest: "12",
  mergeMethod: "merge",
  checksToken: "checks-token",
  mergeToken: "merge-token",
  startTimeout: 300,
  requiredTimeout: 1800,
  requiredChecks: ["api", "web"],
  ...extra,
});

const mergeCall = (calls) => calls.find((c) => c.args.includes("PUT"));

test("merges when every required check succeeded on the head", async () => {
  const h = harness({ checkRuns: () => [run(1, "api"), run(2, "web"), run(3, "other", "failure")] });
  await mergeRelease(options(), h.gh, h.clock);
  const merge = mergeCall(h.calls);
  assert.ok(merge);
  assert.equal(merge.token, "merge-token");
  assert.deepEqual(merge.args, [
    "api", "--method", "PUT", "repos/o/r/pulls/12/merge", "-f", `sha=${HEAD}`, "-f", "merge_method=merge",
  ]);
  assert.equal(h.sleeps(), 0);
  assert.ok(h.calls.some((c) => c.args.includes("--watch")));
  assert.ok(h.calls.filter((c) => c.args.includes("--paginate")).every((c) => c.token === "checks-token"));
});

test("fails when a required check fails", async () => {
  const h = harness({ checkRuns: () => [run(1, "api"), run(2, "web", "failure")] });
  await assert.rejects(mergeRelease(options(), h.gh, h.clock), /failed/);
  assert.equal(mergeCall(h.calls), undefined);
});

test("fails on cancelled, skipped and neutral conclusions", async () => {
  for (const conclusion of ["cancelled", "skipped", "neutral", "timed_out"]) {
    const h = harness({ checkRuns: () => [run(1, "api"), run(2, "web", conclusion)] });
    await assert.rejects(mergeRelease(options(), h.gh, h.clock), /failed/, conclusion);
    assert.equal(mergeCall(h.calls), undefined);
  }
});

test("waits when a check appears late", async () => {
  const h = harness({
    checkRuns: (poll) => (poll < 2 ? [run(1, "api")] : [run(1, "api"), run(2, "web")]),
  });
  await mergeRelease(options(), h.gh, h.clock);
  assert.equal(h.sleeps(), 2);
  assert.ok(mergeCall(h.calls));
});

test("waits while a check is in progress", async () => {
  const h = harness({
    checkRuns: (poll) => [run(1, "api"), run(2, "web", poll < 1 ? null : "success")],
  });
  await mergeRelease(options(), h.gh, h.clock);
  assert.equal(h.sleeps(), 1);
  assert.ok(mergeCall(h.calls));
});

test("times out when a check never appears", async () => {
  const h = harness({ checkRuns: () => [run(1, "api")] });
  await assert.rejects(mergeRelease(options({ requiredTimeout: 30 }), h.gh, h.clock), /Timed out/);
  assert.equal(mergeCall(h.calls), undefined);
});

test("fails when the head changes during the wait", async () => {
  const h = harness({
    heads: [HEAD, HEAD, OTHER],
    checkRuns: (poll) => (poll < 1 ? [run(1, "api")] : [run(1, "api"), run(2, "web")]),
  });
  await assert.rejects(mergeRelease(options(), h.gh, h.clock), /head changed/);
  assert.equal(mergeCall(h.calls), undefined);
});

test("fails when the head changes after the checks watch", async () => {
  // reads: initial, first wait, second wait
  const h = harness({ heads: [HEAD, HEAD, OTHER], checkRuns: () => [run(1, "api"), run(2, "web")] });
  await assert.rejects(mergeRelease(options(), h.gh, h.clock), /head changed/);
  assert.equal(mergeCall(h.calls), undefined);
});

test("refuses an invalid head", async () => {
  const h = harness({ heads: ["nope"] });
  await assert.rejects(mergeRelease(options(), h.gh, h.clock), /invalid release pull request head/);
});

test("uses the latest run per check name", async () => {
  const later = harness({ checkRuns: () => [run(1, "api", "failure"), run(5, "api"), run(2, "web")] });
  await mergeRelease(options(), later.gh, later.clock);
  assert.ok(mergeCall(later.calls));

  const earlier = harness({ checkRuns: () => [run(5, "api", "failure"), run(1, "api"), run(2, "web")] });
  await assert.rejects(mergeRelease(options(), earlier.gh, earlier.clock), /failed/);
  assert.equal(mergeCall(earlier.calls), undefined);
});

test("counts only runs from github-actions on the head", async () => {
  const foreign = harness({
    checkRuns: () => [run(1, "api"), run(2, "web", "success", { app: { slug: "other-app" } })],
  });
  await assert.rejects(mergeRelease(options({ requiredTimeout: 30 }), foreign.gh, foreign.clock), /Timed out/);
  assert.equal(mergeCall(foreign.calls), undefined);

  const noApp = harness({ checkRuns: () => [run(1, "api"), run(2, "web", "success", { app: null })] });
  await assert.rejects(mergeRelease(options({ requiredTimeout: 30 }), noApp.gh, noApp.clock), /Timed out/);

  const staleHead = harness({
    checkRuns: () => [run(1, "api"), run(2, "web", "success", { head_sha: OTHER })],
  });
  await assert.rejects(mergeRelease(options({ requiredTimeout: 30 }), staleHead.gh, staleHead.clock), /Timed out/);

  const ignored = harness({
    checkRuns: () => [run(1, "api"), run(2, "web"), run(9, "api", "failure", { app: { slug: "other-app" } })],
  });
  await mergeRelease(options(), ignored.gh, ignored.clock);
  assert.ok(mergeCall(ignored.calls));
});

test("fails when GitHub does not merge", async () => {
  const h = harness({
    checkRuns: () => [run(1, "api"), run(2, "web")],
    mergeResponse: { merged: false, message: "blocked" },
  });
  await assert.rejects(mergeRelease(options(), h.gh, h.clock), /blocked/);
});

test("without required-checks keeps the administrator merge", async () => {
  const h = harness({});
  await mergeRelease(options({ requiredChecks: [], mergeMethod: "squash" }), h.gh, h.clock);
  const merge = h.calls.at(-1);
  assert.ok(merge);
  assert.equal(merge.token, "merge-token");
  assert.deepEqual(merge.args, ["pr", "merge", "12", "--squash", "--admin", "--match-head-commit", HEAD]);
  assert.ok(h.calls.some((c) => c.args.includes("--watch")));
  assert.ok(!h.calls.some((c) => c.args.includes("--paginate")));
});

test("without required-checks fails when no check starts", async () => {
  const calls = [];
  let time = 0;
  const gh = async (args) => {
    calls.push(args);
    return args[1] === "view" ? HEAD : "";
  };
  const clock = { now: () => time, sleep: async (ms) => void (time += ms) };
  await assert.rejects(mergeRelease(options({ requiredChecks: [], startTimeout: 30 }), gh, clock), /No check started/);
  assert.ok(!calls.some((args) => args.includes("merge")));
});
