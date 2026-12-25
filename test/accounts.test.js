import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { install } from "../src/accounts.js";
import { update as updateState, recordRequest } from "../src/state.js";

// Keep the shared usage ledger out of the real config directory.
const STATE_FILE = path.join(os.tmpdir(), "account-switcher-tests", "state-" + process.pid + ".json");
process.env.OPENCODE_ACCOUNT_SWITCHER_STATE = STATE_FILE;

// The shipped V2 client unwraps `credential.list` (request().then(v => v.data)),
// so it answers with a plain array. The fixture mirrors that; a second test covers
// the enveloped shape the same client uses for other endpoints.
function fixture(entries) {
  fs.rmSync(STATE_FILE, { force: true });
  const f = { entries: entries ?? [
    {id:"a", integrationID:"openai", label:"alaminkhan", active:true, value:{type:"key", key:"SECRET_A"}},
    {id:"b", integrationID:"openai", label:"dev.alaminkhan", active:false, value:{type:"key", key:"SECRET_B"}},
  ], picks:[], prompts:[], calls:[], notices:[], dialogs:[], alerts:[], busy:false, confirm:true,
     provider:"openai" };
  const change = async (name, args) => {
    f.calls.push([name,args]);
    if(f.fail) throw Error("upstream said oc_sk_doNotLeakThisKey");
    // The server flips the per-integration `active` flag; a mock that ignores it
    // would hide a switch that never landed.
    if(name==="activate" && f.unresponsive!==true) {
      const target = f.entries.find(e=>e.id===args.credentialID);
      if(target) for(const e of f.entries) if(e.integrationID===target.integrationID) e.active = e===target;
    }
    if(name==="create") f.entries.push({id:"created",integrationID:args.integrationID,label:args.label,active:false,value:args.value});
  };
  const invalidate = () => {};
  f.context = {
    client: {
      credential: {
        list: async () => (f.envelope ? { data: f.entries } : f.entries),
        create: async arg => change("create",arg),
        activate: async arg => change("activate",arg),
        update: async arg => change("update",arg),
        remove: async arg => change("remove",arg),
      },
      location: {reload:async()=>{f.reloads=(f.reloads??0)+1;if(f.reloadFail)throw Error("reload failed");if(f.onReload)f.onReload();}},
      integration: {list:async()=>({data:[{id:"openai",name:"OpenAI",methods:[{type:"key"}]}]})},
    },
    ui: {
      dialog: {
        select:async options=>{ f.dialogs.push(options); if(f.onSelect) f.onSelect(); return f.picks.shift(); },
        prompt:async()=>f.prompts.shift(),
        confirm:async()=>f.confirm,
        alert:async options=>{ f.alerts.push(options); },
      },
      toast:{show:notice=>f.notices.push(notice)},
    },
    model:{current:()=>({providerID:f.provider, modelID:"glm"})},
    data: {
      session:{list:()=>[{id:"session"}],status:()=>f.busy?"running":"idle",permission:{list:()=>f.pendingPermission?[{}]:[]},form:{list:()=>f.pendingForm?[{}]:[]}},
      location:{default:()=>({directory:"C:/work"}),integration:{invalidate},provider:{invalidate},model:{invalidate}},
    },
    keymap:{layer:factory=>{f.commands=factory().commands;}},
  };
  install(f.context);
  f.run = name => f.commands.find(c=>c.slash.name===name).run();
  return f;
}
test("registers six UI commands",()=>assert.equal(fixture().commands.length,6));
test("registers one completion entry per command, with no aliases",()=>{
  const f=fixture();
  // The prompt autocomplete lists `slash.name` plus every `slash.aliases` entry,
  // so an alias is a second command in the picker, not another spelling of one.
  for(const command of f.commands) assert.equal(command.slash.aliases, undefined, `${command.slash.name} declares an alias`);
  const displays=f.commands.map(c=>c.slash.name);
  assert.deepEqual([...displays].sort(),["accountUsage","addAccount","removeAccount","renameAccount","switchAccount","usageDashboard"]);
  assert.equal(new Set(displays).size, displays.length);
  assert.deepEqual(f.commands.map(c=>c.title).sort(),["Account Usage","Add Account","Remove Account","Rename Account","Switch Account","Usage Dashboard"]);
});
test("reads the array the shipped client returns",async()=>{
  const f=fixture(); f.picks=["b"]; await f.run("switchAccount");
  assert.equal(f.dialogs.length,1, "the picker must open when list() answers with an array");
  assert.deepEqual(f.calls,[["activate",{credentialID:"b"}]]);
});
test("tolerates an enveloped list too",async()=>{
  const f=fixture(); f.envelope=true; f.picks=["b"]; await f.run("switchAccount");
  assert.equal(f.dialogs.length,1);
  assert.deepEqual(f.calls,[["activate",{credentialID:"b"}]]);
});
test("switch activates selected ID, never passes a key to UI",async()=>{
  const f=fixture(); f.picks=["b"]; await f.run("switchAccount");
  assert.deepEqual(f.calls,[["activate",{credentialID:"b"}]]);
  assert.doesNotMatch(JSON.stringify([f.dialogs,f.notices]),/SECRET/);
});
test("cancel does not mutate",async()=>{
  const f=fixture(); await f.run("switchAccount"); assert.equal(f.calls.length,0);
});
test("already active is a no-op",async()=>{
  const f=fixture(); f.picks=["a"]; await f.run("switchAccount"); assert.equal(f.calls.length,0);
});
test("blocks running sessions",async()=>{
  const f=fixture(); f.busy=true; await f.run("switchAccount"); assert.equal(f.dialogs.length,0);
});
test("rechecks busy state after picker",async()=>{
  const f=fixture(); f.picks=["b"]; f.onSelect=()=>{f.busy=true;};
  await f.run("switchAccount"); assert.equal(f.calls.length,0);
});
test("rechecks deletion after picker",async()=>{
  const f=fixture(); f.picks=["b"]; f.onSelect=()=>{f.entries=f.entries.filter(e=>e.id!=="b");};
  await f.run("switchAccount"); assert.equal(f.calls.length,0);
});
test("reports an activation the server never applied",async()=>{
  const f=fixture(); f.unresponsive=true; f.picks=["b"]; await f.run("switchAccount");
  assert.equal(f.calls.length,1);
  assert.match(JSON.stringify(f.notices),/did not activate/);
  assert.doesNotMatch(JSON.stringify(f.notices),/Switched/);
});
test("adds named key without activation",async()=>{
  const f=fixture(); f.picks=["openai"]; f.prompts=["third"," SECRET_C "];
  await f.run("addAccount");
  assert.deepEqual(f.calls,[["create",{integrationID:"openai",label:"third",value:{type:"key",key:"SECRET_C"},activate:false}]]);
  assert.doesNotMatch(JSON.stringify(f.notices),/SECRET/);
});
test("rejects duplicate names case-insensitively",async()=>{
  const f=fixture(); f.picks=["openai"]; f.prompts=["ALAMINKHAN","SECRET_C"];
  await f.run("addAccount"); assert.equal(f.calls.length,0); assert.equal(f.prompts.length,1);
});
test("refuses a second entry for an API key that is already saved",async()=>{
  const f=fixture(); f.picks=["openai"]; f.prompts=["duplicate","SECRET_A"];
  await f.run("addAccount");
  assert.equal(f.calls.length,0);
  assert.match(JSON.stringify(f.notices),/already saved as alaminkhan/);
});
test("marks accounts that share one API key",async()=>{
  const f=fixture([
    {id:"a",integrationID:"opencode",label:"opencode-jk",active:true,value:{type:"key",key:"SAME"}},
    {id:"b",integrationID:"opencode",label:"jannatun",active:false,value:{type:"key",key:"SAME"}},
    {id:"c",integrationID:"opencode",label:"fresh",active:false,value:{type:"key",key:"OTHER"}},
  ]);
  f.picks=["c"]; await f.run("switchAccount");
  const option = title => f.dialogs[0].options.find(item => item.title.startsWith(title));
  assert.match(option("opencode-jk").description,/same key as jannatun/);
  assert.match(option("jannatun").description,/same key as opencode-jk/);
  assert.equal(option("fresh").description,"other provider");
});
test("warns when switching to an account that shares its key",async()=>{
  const f=fixture([
    {id:"a",integrationID:"opencode",label:"opencode-jk",active:true,value:{type:"key",key:"SAME"}},
    {id:"b",integrationID:"opencode",label:"jannatun",active:false,value:{type:"key",key:"SAME"}},
  ]);
  f.picks=["b"]; await f.run("switchAccount");
  assert.deepEqual(f.calls,[["activate",{credentialID:"b"}]]);
  assert.match(JSON.stringify(f.notices),/shares its API key/);
});
test("cancel key input does not save",async()=>{
  const f=fixture(); f.picks=["openai"]; f.prompts=["third"];
  await f.run("addAccount"); assert.equal(f.calls.length,0);
});
test("rename updates only label",async()=>{
  const f=fixture(); f.picks=["b"]; f.prompts=["work"];
  await f.run("renameAccount"); assert.deepEqual(f.calls,[["update",{credentialID:"b",label:"work"}]]);
});
test("remove requires confirmation",async()=>{
  const f=fixture(); f.picks=["b"]; f.confirm=false;
  await f.run("removeAccount"); assert.equal(f.calls.length,0);
});
test("remove uses selected credential ID",async()=>{
  const f=fixture(); f.picks=["b"]; await f.run("removeAccount");
  assert.deepEqual(f.calls,[["remove",{credentialID:"b"}]]);
});
test("failures name the cause without leaking the key and release the lock",async()=>{
  const f=fixture(); f.fail=true; f.picks=["b"]; await f.run("switchAccount");
  const notices=JSON.stringify(f.notices);
  assert.doesNotMatch(notices,/doNotLeakThisKey/);
  assert.match(notices,/Account operation failed: Error: upstream said/);
  f.fail=false; f.picks=["b"]; await f.run("switchAccount"); assert.equal(f.calls.length,2);
});
test("filters OAuth credentials",async()=>{
  const f=fixture(); f.entries.push({id:"oauth",label:"oauth",integrationID:"openai",value:{type:"oauth"}});
  await f.run("switchAccount"); assert.equal(f.dialogs[0].options.length,2);
});
test("rejects incompatible host APIs",()=>{
  const f=fixture(); delete f.context.client.credential.create;
  assert.throws(()=>install(f.context),/requires OpenCode V2/);
});
test("labels accounts with today's requests and the reset countdown",async()=>{
  const f=fixture();
  updateState(state=>{
    recordRequest(state,"b"); recordRequest(state,"b"); recordRequest(state,"b");
    state.spent["a"]={until:Date.now()+90*60*1000,at:Date.now(),reason:"free-limit"};
    return state;
  });
  f.picks=["b"]; await f.run("switchAccount");
  const [first,second]=f.dialogs[0].options;
  assert.equal(first.title,"dev.alaminkhan","the busier account sorts first within one provider");
  assert.match(first.description,/3 requests today/);
  assert.match(second.description,/spent · resets in 1h 30m/);
});
test("puts the current model's provider first and marks the others",async()=>{
  const f=fixture([
    {id:"a",integrationID:"openrouter",label:"other-acct",active:true,value:{type:"key",key:"K1"}},
    {id:"b",integrationID:"openai",label:"current-acct",active:false,value:{type:"key",key:"K2"}},
  ]);
  f.provider="openai"; f.picks=["b"]; await f.run("switchAccount");
  const [first,second]=f.dialogs[0].options;
  assert.equal(first.title,"current-acct");
  assert.match(first.category,/current model/);
  assert.match(second.description,/other provider/);
});
test("records a manual switch in the shared ledger",async()=>{
  const f=fixture(); f.picks=["b"]; await f.run("switchAccount");
  const saved=JSON.parse(fs.readFileSync(STATE_FILE,"utf8"));
  assert.equal(saved.lastSwitch.credentialID,"b");
  assert.equal(saved.lastSwitch.reason,"manual");
});
test("reports per-account usage and the running totals",async()=>{
  const f=fixture();
  updateState(state=>{ recordRequest(state,"a"); recordRequest(state,"a"); recordRequest(state,"b"); return state; });
  await f.run("accountUsage");
  const message=f.alerts[0].message;
  assert.match(message,/alaminkhan\s+2 requests/);
  assert.match(message,/dev\.alaminkhan\s+1 request\b/);
  assert.match(message,/Today\s+3 requests · 0 limits/);
  assert.match(message,/All time\s+3 requests/);
});
test("serializes overlapping dialogs",async()=>{
  const f=fixture(); let resolve;
  f.context.ui.dialog.select=()=>new Promise(r=>{resolve=r;});
  const first=f.run("switchAccount"); await Promise.resolve(); await Promise.resolve();
  await f.run("addAccount"); resolve("b"); await first;
  assert.deepEqual(f.calls,[["activate",{credentialID:"b"}]]);
});

test("manual switch reloads provider services after activation", async()=>{
  const f=fixture(); f.picks=["b"];
  f.onReload=()=>assert.equal(f.entries.find(e=>e.id==="b").active,true);
  await f.run("switchAccount");
  assert.equal(f.reloads,1);
  assert.match(JSON.stringify(f.notices),/Server configuration refreshed/);
});
test("reload failure reports activated account without false success", async()=>{
  const f=fixture(); f.picks=["b"]; f.reloadFail=true;
  await f.run("switchAccount");
  assert.equal(f.entries.find(e=>e.id==="b").active,true);
  assert.equal(f.reloads,1);
  assert.match(JSON.stringify(f.notices),/server refresh could not be confirmed/);
  assert.doesNotMatch(JSON.stringify(f.notices),/Server configuration refreshed/);
});
test("older client lacking reload warns rather than claiming fresh provider state", async()=>{
  const f=fixture(); delete f.context.client.location; f.picks=["b"];
  await f.run("switchAccount");
  assert.match(JSON.stringify(f.notices),/server reload is unavailable/);
  assert.equal(f.entries.find(e=>e.id==="b").active,true);
});
test("reload never runs while permission or form is pending", async()=>{
  for(const field of ["pendingPermission","pendingForm"]){
    const f=fixture();f[field]=true;f.picks=["b"];await f.run("switchAccount");
    assert.equal(f.calls.length,0);assert.equal(f.reloads,undefined);
  }
});
test("reload rechecks the active credential after rebuilding services", async()=>{
  const f=fixture();f.picks=["b"];
  f.onReload=()=>{f.entries[0].active=true;f.entries[1].active=false;};
  await f.run("switchAccount");
  assert.match(JSON.stringify(f.notices),/account changed during server reload/);
  assert.doesNotMatch(JSON.stringify(f.notices),/Server configuration refreshed/);
});