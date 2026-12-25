import { test } from "node:test";
import assert from "node:assert/strict";
import { dashboardSnapshot, createUsageDashboard } from "../src/dashboard.js";
import { dayKey } from "../src/state.js";

test("snapshot includes zero-use saved accounts, separates counters, omits secrets", () => {
  const now = new Date(2026, 11, 25, 12);
  const today = dayKey(now);
  const state = { days: {[today]: {accounts:{a:{requests:4,limited:2,tokens:{input:10,output:3,reasoning:2,cacheRead:20,cacheWrite:4,reports:1}},gone:{requests:99,limited:0}}}},spent:{a:{until:now.getTime()+30000}} };
  const data = dashboardSnapshot([
    {id:"a",label:"work",integrationID:"opencode",active:true,keyID:"PRIVATE_HASH",value:{key:"PRIVATE_KEY"}},
    {id:"b",label:"personal",integrationID:"opencode",active:false},
  ],state,now);
  assert.equal(data.accounts.length,2);
  assert.equal(data.accounts[0].today.requests,4);assert.equal(data.accounts[0].today.limited,2);assert.equal(data.accounts[0].today.tokens.total,39);assert.equal(data.accounts[0].today.tokens.reports,1);
  assert.equal(data.accounts[0].week.tokens.total,39);
  assert.equal(data.accounts[1].month.tokens.reports,0);assert.equal(data.accounts[1].month.tokens.total,0);
  assert.equal(data.accounts[0].active,true);
  assert.equal(data.accounts[0].limitedUntil, now.getTime()+30000);
  assert.equal(data.dates.length,30);
  assert.doesNotMatch(JSON.stringify(data),/PRIVATE_KEY|PRIVATE_HASH|"id":|gone/);
});
test("local dashboard serves read-only data and blocks other routes", async () => {
  const snapshot = {updatedAt:0,dates:[],accounts:[]};
  const dashboard = await createUsageDashboard(async()=>snapshot);
  try {
    const page = await fetch(dashboard.url);
    assert.equal(page.status,200);
    assert.match(await page.text(),/Usage overview/);
    assert.match(page.headers.get("content-security-policy"),/frame-ancestors 'none'/);
    assert.equal(page.headers.get("cache-control"),"no-store");
    assert.deepEqual(await (await fetch(dashboard.url+"data")).json(),snapshot);
    assert.equal((await fetch(new URL("/wrong/data",dashboard.url))).status,404);
    assert.equal((await fetch(dashboard.url+"data",{method:"POST"})).status,404);
  } finally {dashboard.close()}
});
