import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("server tracks usage but cannot switch accounts on retries", () => {
  const source = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /credential\.activate|session\.hook\("retry"|reason:\s*"auto"/);
  assert.match(source, /session\.hook\("model\.request"/);
  assert.match(source, /session\.hook\("http\.response"/);
});
