import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
const require = createRequire(import.meta.url);
test("local directory discovery resolves root server and TUI entries", () => {
  for (const name of ["index", "tui"]) {
    const entry = require.resolve("../" + name);
    assert.match(readFileSync(entry, "utf8"), new RegExp('src/' + name + '\\.js'));
    assert.doesNotThrow(() => require.resolve("../src/" + name + ".js"));
  }
});
