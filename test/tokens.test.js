import { test } from "node:test";
import assert from "node:assert/strict";
import { createTokenTracker, nativeTokens, totalTokens } from "../src/tokens.js";
import { blankState, recordTokenUsage, dayKey } from "../src/state.js";

const created = new Date(2026,11,26,12).getTime(), date=new Date(created);
const native = {input:10,output:3,reasoning:2,cache:{read:20,write:4}};
const event=(type,id,data)=>({type,id,created,data});
test("step tokens follow exact native credential, even with interleaved accounts",()=>{
 const state=blankState(),track=createTokenTracker((...args)=>recordTokenUsage(state,...args));
 track(event("session.step.started","start1",{sessionID:"s",assistantMessageID:"m1",credentialID:"a"}));
 track(event("session.step.started","start2",{sessionID:"s",assistantMessageID:"m2",credentialID:"b"}));
 track(event("session.step.ended","end2",{sessionID:"s",assistantMessageID:"m2",tokens:{...native,input:100}}));
 track(event("session.step.ended","end1",{sessionID:"s",assistantMessageID:"m1",tokens:native}));
 const accounts=state.days[dayKey(date)].accounts;
 assert.equal(totalTokens(accounts.a.tokens),39);
 assert.equal(totalTokens(accounts.b.tokens),129);
 assert.equal(accounts.a.tokens.reports,1);
});
test("ignore missing credential or missing token usage instead of guessing",()=>{
 const seen=[],track=createTokenTracker((...args)=>seen.push(args));
 track(event("session.step.ended","x",{sessionID:"s",assistantMessageID:"orphan",tokens:native}));
 track(event("session.step.started","s1",{sessionID:"s",assistantMessageID:"m"}));
 track(event("session.step.ended","e1",{sessionID:"s",assistantMessageID:"m",tokens:native}));
 track(event("session.step.started","s2",{sessionID:"s",assistantMessageID:"n",credentialID:"a"}));
 track(event("session.step.failed","e2",{sessionID:"s",assistantMessageID:"n"}));
 assert.equal(seen.length,0);
});
test("record compaction and failed step with reported tokens",()=>{
 const state=blankState(),track=createTokenTracker((...args)=>recordTokenUsage(state,...args));
 track(event("session.compaction.ended","compact",{sessionID:"s",credentialID:"a",tokens:native}));
 track(event("session.step.started","start",{sessionID:"s",assistantMessageID:"m",credentialID:"a"}));
 track(event("session.step.failed","fail",{sessionID:"s",assistantMessageID:"m",tokens:native}));
 assert.equal(totalTokens(state.days[dayKey(date)].accounts.a.tokens),78);
});
test("durable event duplicates are counted once across trackers and state reload",()=>{
 let state=blankState();
 recordTokenUsage(state,"a",nativeTokens(native),"same",date);
 state=JSON.parse(JSON.stringify(state));
 recordTokenUsage(state,"a",nativeTokens(native),"same",date);
 assert.equal(state.days[dayKey(date)].accounts.a.tokens.reports,1);
 assert.equal(totalTokens(state.days[dayKey(date)].accounts.a.tokens),39);
});
test("zero usage reported is distinct from no coverage",()=>{
 const zero=nativeTokens({input:0,output:0,reasoning:0,cache:{read:0,write:0}});
 assert.equal(zero.reports,1);assert.equal(totalTokens(zero),0);
 assert.equal(nativeTokens({input:10}),undefined);
});
