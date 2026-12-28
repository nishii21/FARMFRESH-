import test from "node:test";
import assert from "node:assert/strict";
import { replicateShadowPage, compareShadowDocuments } from "../worker/shadow-replication.js";
function fakeDb(state) {
  const calls = [];
  return { calls, prepare(sql) { return { sql, bind(...values) { this.values=values; return this; }, async first() { return this.sql.includes("SELECT run_id") ? { run_id: "run-1" } : state; } }; }, async batch(items) { calls.push(...items); } };
}
test("resumes a bounded page and stores generation marker/checkpoint", async () => {
  const db=fakeDb({active_generation:2,scan_status:"scanning",next_page_token:"cursor"});
  const result=await replicateShadowPage({db,collection:"orders",listPage:async(token,size)=>{assert.equal(token,"cursor");assert.equal(size,100);return {documents:[{name:"orders/o1",updateTime:"t1",fields:{}}],nextPageToken:"next"};},decodeDocument:()=>({id:"o1",updateTime:"t1",data:{status:"delivered"}}),now:"2026-12-27T01:00:00Z"});
  assert.equal(result.generation,2);assert.equal(result.documentsCopiedThisPage,1);assert.equal(result.hasMore,true);assert.equal(result.fallbackEligible,false);
  assert.ok(db.calls.some(x=>x.sql.includes("last_seen_generation")));assert.ok(db.calls.some(x=>x.sql.includes("next_page_token")));
});
test("completed scan remains explicitly ineligible for fallback", async () => {
  const db=fakeDb({active_generation:1,scan_status:"scanning",next_page_token:"last"});
  const result=await replicateShadowPage({db,collection:"products",listPage:async()=>({documents:[],nextPageToken:""}),decodeDocument:()=>({}),now:"2026-12-27T01:00:00Z"});
  assert.equal(result.scanComplete,true);assert.equal(result.status,"copied_unverified");assert.match(result.message,/snapshot consistency and deletion reconciliation are not verified/);assert.equal(result.fallbackEligible,false);
  const runUpdate=db.calls.find(x=>x.sql.includes("UPDATE firestore_shadow_replication_runs"));
  assert.equal(runUpdate.values[2],"failed");
  assert.match(runUpdate.values[4],/snapshot consistency and deletion reconciliation are not verified/);
  assert.ok(db.calls.some(x=>x.values?.some(value => String(value).includes("deletion reconciliation"))));
  assert.equal(db.calls.some(x=>/DELETE FROM firestore_shadow_documents/i.test(x.sql)),false);
});
test("rejects invalid collection identifiers", async () => {
  const db=fakeDb(null);
  await assert.rejects(()=>replicateShadowPage({db,collection:"orders; DROP",listPage:async()=>({}),decodeDocument:()=>({})}),/Invalid collection/);
  assert.equal(db.calls.length,0);
});

test("rejects an upstream page larger than the 100-document safety limit", async () => {
  const db=fakeDb({active_generation:3,scan_status:"scanning",next_page_token:"cursor"});
  const documents=Array.from({length:101},(_,i)=>({name:"orders/o"+i,fields:{}}));
  await assert.rejects(
    ()=>replicateShadowPage({db,collection:"orders",listPage:async()=>({documents,nextPageToken:"next"}),decodeDocument:()=>({id:"x",data:{}})}),
    /100-document safety limit/
  );
  assert.equal(db.calls.length,0,"oversized page must not be committed to D1");
});

test("sample comparison is read-only and reports stale/missing documents", async () => {
  const rows = new Map([["a",{source_update_time:"v1",payload_json:'{"x":1,"y":2}'}],["b",{source_update_time:"old",payload_json:'{"state":"old"}'}]]);
  const queries=[];
  const db={prepare(sql){return {sql,values:[],bind(...v){this.values=v;return this;},async first(){queries.push(this.sql);return rows.get(this.values[1])||null;}};}};
  const result=await compareShadowDocuments({db,collection:"orders",documentIds:["a","b","c","d"],readPrimaryDocument:async id=>({a:{updateTime:"v1",data:{y:2,x:1}},b:{updateTime:"new",data:{state:"new"}}})[id]|| (id==="d"?{updateTime:"v1",data:{newer:true}}:null)});
  assert.equal(result.checked,4); assert.equal(result.matched,1); assert.equal(result.missingInShadow,1); assert.equal(result.missingInPrimary,1);
  assert.equal(result.mismatchCount,3); assert.equal(result.readOnly,true); assert.equal(result.fallbackEligible,false);
  assert.equal(queries.length,4); assert.ok(queries.every(q=>q.startsWith("SELECT")));
});
test("sample comparison bounds and validates document IDs", async () => {
  const db={prepare(){throw new Error("unexpected query");}};
  await assert.rejects(()=>compareShadowDocuments({db,collection:"orders",documentIds:Array(26).fill("x"),readPrimaryDocument:async()=>null}),/between 1 and 25/);
  await assert.rejects(()=>compareShadowDocuments({db,collection:"orders",documentIds:["x","x"],readPrimaryDocument:async()=>null}),/unique/);
});

test("does not checkpoint a page when Firestore pagination fails", async () => {
  const db=fakeDb({active_generation:4,scan_status:"scanning",next_page_token:"cursor"});
  await assert.rejects(
    ()=>replicateShadowPage({db,collection:"orders",listPage:async()=>{throw new Error("upstream unavailable");},decodeDocument:()=>({})}),
    /upstream unavailable/
  );
  assert.equal(db.calls.length,0,"no D1 writes or cursor advance after upstream failure");
});

test("does not checkpoint a page when a document cannot be decoded", async () => {
  const db=fakeDb({active_generation:4,scan_status:"scanning",next_page_token:"cursor"});
  await assert.rejects(
    ()=>replicateShadowPage({db,collection:"orders",listPage:async()=>({documents:[{name:"orders/o1"}],nextPageToken:"next"}),decodeDocument:()=>{throw new Error("decode failed");}}),
    /decode failed/
  );
  assert.equal(db.calls.length,0,"no partial page writes or cursor advance after decode failure");
});

test("surfaces D1 batch failure instead of reporting a successful page", async () => {
  const db=fakeDb({active_generation:4,scan_status:"scanning",next_page_token:"cursor"});
  db.batch=async()=>{throw new Error("D1 batch failed");};
  await assert.rejects(
    ()=>replicateShadowPage({db,collection:"orders",listPage:async()=>({documents:[{name:"orders/o1"}],nextPageToken:"next"}),decodeDocument:()=>({id:"o1",data:{status:"new"}})}),
    /D1 batch failed/
  );
});
