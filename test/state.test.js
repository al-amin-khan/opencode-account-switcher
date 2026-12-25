import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_LIMIT_COOLDOWN_MS, blankState, dayKey, isSpent, load, prune, recordLimit,
  recordRequest, retryUntil, save, summary, update,
} from "../src/state.js";

const dir = path.join(os.tmpdir(), "account-switcher-tests");
const temp = () => {
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `state-${Math.random().toString(16).slice(2)}.json`);
};

test("a missing file reads as an empty ledger", () => {
  assert.deepEqual(load(path.join(dir, "nope.json")), blankState());
});
test("round-trips through disk", () => {
  const file = temp();
  const state = blankState();
  recordRequest(state, "a");
  save(state, file);
  assert.equal(load(file).days[dayKey()].accounts.a.requests, 1);
});
test("counts requests per account and day", () => {
  const state = blankState();
  const monday = new Date(2026, 10, 16, 10, 0, 0);
  const tuesday = new Date(2026, 10, 17, 10, 0, 0);
  recordRequest(state, "a", monday);
  recordRequest(state, "a", monday);
  recordRequest(state, "b", monday);
  recordRequest(state, "a", tuesday);
  assert.equal(state.days["2026-11-16"].accounts.a.requests, 2);
  assert.equal(state.days["2026-11-16"].accounts.b.requests, 1);
  assert.equal(state.days["2026-11-17"].accounts.a.requests, 1);
});
test("a limit marks the account spent with the provider's reset", () => {
  const state = blankState();
  const now = 1_800_000_000_000;
  recordLimit(state, "a", { until: now + 9 * 3600_000, reason: "free-limit", at: now });
  assert.equal(state.spent.a.until, now + 9 * 3600_000);
  assert.equal(isSpent(state, "a", now), true);
  assert.equal(isSpent(state, "a", now + 10 * 3600_000), false);
  assert.equal(state.days[dayKey(new Date(now))].accounts.a.limited, 1);
});
test("a limit without a reset falls back to the default cooldown", () => {
  const state = blankState();
  const now = 1_800_000_000_000;
  recordLimit(state, "a", { at: now });
  assert.equal(state.spent.a.until, now + DEFAULT_LIMIT_COOLDOWN_MS);
});
test("pruning drops expired limits but keeps live ones", () => {
  const state = blankState();
  state.spent.a = { until: Date.now() - 1000 };
  state.spent.b = { until: Date.now() + 100000 };
  prune(state);
  assert.equal(state.spent.a, undefined);
  assert.ok(state.spent.b);
});
test("pruning keeps the most recent KEEP_DAYS days", () => {
  const state = blankState();
  const now = new Date(2026, 5, 1);
  for (let index = 0; index < 95; index++) {
    const day = new Date(now);
    day.setDate(day.getDate() - index);
    state.days[dayKey(day)] = { accounts: { a: { requests: 1, limited: 0 } } };
  }
  prune(state, now.getTime());
  assert.equal(Object.keys(state.days).length, 90);
  assert.ok(state.days[dayKey(now)]);
  assert.equal(state.days[dayKey(new Date(2026, 2, 1))], undefined);
});
test("summary reports today, the last week and everything kept", () => {
  const state = blankState();
  const today = new Date(2026, 10, 14, 12, 0, 0);
  const yesterday = new Date(2026, 10, 13, 12, 0, 0);
  const longAgo = new Date(2026, 9, 1, 12, 0, 0);
  recordRequest(state, "a", today);
  recordRequest(state, "a", today);
  recordRequest(state, "b", today);
  recordRequest(state, "a", yesterday);
  recordRequest(state, "a", longAgo);
  recordLimit(state, "b", { at: today, until: today.getTime() + 3600_000, reason: "free-limit" });
  const report = summary(state, today);
  assert.equal(report.day, "2026-11-14");
  assert.deepEqual(report.accounts.map(a => [a.id, a.requests]), [["a", 2], ["b", 1]]);
  assert.deepEqual(report.today, { requests: 3, limited: 1 });
  assert.deepEqual(report.week, { requests: 4, limited: 1 });
  assert.deepEqual(report.allTime, { requests: 5, limited: 1 });
  assert.ok(report.accounts.find(a => a.id === "b").spentUntil);
});
test("summary of an empty ledger is zeroed", () => {
  const report = summary(blankState(), new Date(2026, 10, 14));
  assert.deepEqual(report.today, { requests: 0, limited: 0 });
  assert.deepEqual(report.accounts, []);
});
test("retryUntil prefers milliseconds, then seconds, then a date", () => {
  const now = 1_800_000_000_000;
  const headers = values => ({ get: name => values[name] });
  assert.equal(retryUntil(headers({ "retry-after-ms": "5000" }), now), now + 5000);
  assert.equal(retryUntil(headers({ "retry-after": "120" }), now), now + 120_000);
  assert.equal(retryUntil(headers({ "retry-after": new Date(now + 60_000).toUTCString() }), now), now + 60_000);
});
test("retryUntil caps absurd waits and defaults when headers are missing", () => {
  const now = 1_800_000_000_000;
  const headers = values => ({ get: name => values[name] });
  assert.equal(retryUntil(headers({ "retry-after": "999999" }), now), now + 24 * 3600_000);
  assert.equal(retryUntil(headers({}), now), now + DEFAULT_LIMIT_COOLDOWN_MS);
  assert.equal(retryUntil(undefined, now), now + DEFAULT_LIMIT_COOLDOWN_MS);
});
test("update writes through and tolerates an unreadable file", () => {
  const file = temp();
  fs.writeFileSync(file, "not json");
  update(state => { recordRequest(state, "a"); return state; }, file);
  assert.equal(load(file).days[dayKey()].accounts.a.requests, 1);
});
