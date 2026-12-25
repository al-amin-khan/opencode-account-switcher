import { test } from "node:test";
import assert from "node:assert/strict";
import { describeAccount, formatEta, usageReport } from "../src/usage.js";

const now = 1_800_000_000_000;

test("formatEta counts down in minutes and hours", () => {
  assert.equal(formatEta(now + 45 * 60_000, now), "45m");
  assert.equal(formatEta(now + 90 * 60_000, now), "1h 30m");
  assert.equal(formatEta(now + 2 * 3600_000, now), "2h");
  assert.equal(formatEta(now - 1, now), "now");
});
test("describeAccount names the provider, the counter and the reset", () => {
  const account = { id: "a", integrationID: "opencode", label: "alaminkhan2010" };
  assert.equal(describeAccount(account, { requests: 0 }), "opencode");
  assert.equal(describeAccount(account, { requests: 3 }), "3 requests today");
  assert.equal(describeAccount(account, { requests: 1 }), "1 request today");
  assert.match(describeAccount(account, { spentUntil: now + 3600_000, now }), /spent · resets in 1h/);
  assert.match(describeAccount(account, { currentIntegration: "openrouter" }), /^other provider/);
  assert.match(describeAccount(account, { twin: "jannatun" }), /same key as jannatun/);
});
test("usageReport lists each account under its provider, then the totals", () => {
  const report = usageReport({
    day: "2026-11-14",
    accounts: [
      { id: "a", requests: 5, limited: 0 },
      { id: "b", requests: 2, limited: 1, spentUntil: now + 3600_000 },
      { id: "c", requests: 1, limited: 0 },
    ],
    today: { requests: 8, limited: 1 },
    week: { requests: 40, limited: 3 },
    allTime: { requests: 402, limited: 9 },
    lastSwitch: { label: "jannatun-opencode", reason: "auto" },
  }, {
    a: { label: "alaminkhan2010", integrationID: "opencode" },
    b: { label: "jannatun-opencode", integrationID: "opencode" },
    c: { label: "API key", integrationID: "openrouter" },
  }, now);

  assert.match(report, /Today · 2026-11-14/);
  assert.match(report, /opencode/);
  assert.match(report, /alaminkhan2010\s+5 requests/);
  assert.match(report, /jannatun-opencode\s+spent · resets in 1h/);
  assert.match(report, /openrouter\n\s+API key\s+1 request\b/);
  assert.match(report, /Today\s+8 requests · 1 limit\b/);
  assert.match(report, /Last 7 days\s+40 requests · 3 limits/);
  assert.match(report, /All time\s+402 requests · 9 limits/);
  assert.match(report, /Last switch\s+jannatun-opencode \(automatic\)/);
});
test("an empty ledger still renders", () => {
  const report = usageReport({ day: "2026-11-14", accounts: [], today: { requests: 0, limited: 0 }, week: { requests: 0, limited: 0 }, allTime: { requests: 0, limited: 0 } });
  assert.match(report, /no requests recorded yet/);
  assert.match(report, /Today\s+0 requests · 0 limits/);
});
test("an account missing from the label map still appears", () => {
  const report = usageReport({ day: "2026-11-14", accounts: [{ id: "ghost", requests: 1, limited: 0 }], today: { requests: 1, limited: 0 }, week: { requests: 1, limited: 0 }, allTime: { requests: 1, limited: 0 } });
  assert.match(report, /ghost\s+1 request\b/);
});
