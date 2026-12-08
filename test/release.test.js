'use strict';

const assert = require("node:assert/strict");
const test = require("node:test");
const { releasedComponents, runRelease } = require("../release/release.js");

const ROOT_SHA = "a".repeat(40);
const API_SHA = "b".repeat(40);

test("no release gives an empty object", () => {
  assert.deepEqual(releasedComponents({ paths_released: "[]" }), {});
});

test("root only", () => {
  const outputs = { paths_released: '["."]', tag_name: "v1.0.0", sha: ROOT_SHA };
  assert.deepEqual(releasedComponents(outputs), { ".": { tag_name: "v1.0.0", sha: ROOT_SHA } });
});

test("one component", () => {
  const outputs = { paths_released: '["api"]', "api--tag_name": "api-v2.0.0", "api--sha": API_SHA };
  assert.deepEqual(releasedComponents(outputs), { api: { tag_name: "api-v2.0.0", sha: API_SHA } });
});

test("root and component", () => {
  const outputs = {
    paths_released: '[".","api"]',
    tag_name: "v1.0.0",
    sha: ROOT_SHA,
    "api--tag_name": "api-v2.0.0",
    "api--sha": API_SHA,
  };
  assert.deepEqual(releasedComponents(outputs), {
    ".": { tag_name: "v1.0.0", sha: ROOT_SHA },
    api: { tag_name: "api-v2.0.0", sha: API_SHA },
  });
});

test("refuses invalid paths_released", () => {
  for (const value of [undefined, "not json", "{}", "[1]", '[""]', 5]) {
    assert.throws(() => releasedComponents({ paths_released: value }), /paths_released/);
  }
});

test("refuses missing or invalid metadata", () => {
  assert.throws(() => releasedComponents({ paths_released: '["."]', sha: ROOT_SHA }), /metadata/);
  assert.throws(() => releasedComponents({ paths_released: '["."]', tag_name: "v1" }), /metadata/);
  assert.throws(() => releasedComponents({ paths_released: '["."]', tag_name: "v1", sha: "xyz" }), /metadata/);
  assert.throws(() => releasedComponents({ paths_released: '["api"]', tag_name: "v1", sha: ROOT_SHA }), /metadata/);
});

test("runRelease sets components and pull request number", () => {
  const set = {};
  const core = { setOutput: (name, value) => void (set[name] = value) };
  runRelease(core, {
    RELEASE_OUTPUTS: JSON.stringify({ paths_released: "[]" }),
    PULL_REQUEST: JSON.stringify({ number: 7 }),
  });
  assert.deepEqual(set, { components: "{}", number: "7" });
  runRelease(core, { RELEASE_OUTPUTS: JSON.stringify({ paths_released: "[]" }), PULL_REQUEST: "" });
  assert.equal(set.number, "");
});
