import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import express from "express";
import {ensureSequences,registerSequences} from "../server/mcmailsequence.js";

// Run against a disposable PostgreSQL database. All tables live in a new schema.
if (!process.env.MC_SEQUENCE_TEST_DB) throw new Error("Set MC_SEQUENCE_TEST_DB to a test database");
const schema = "mcseq_" + randomUUID().replaceAll("-", "");
const admin = new pg.Pool({connectionString:process.env.MC_SEQUENCE_TEST_DB});
await admin.query("CREATE SCHEMA "+schema);
const db = new pg.Pool({connectionString:process.env.MC_SEQUENCE_TEST_DB,options:"-c search_path="+schema});
let server, worker;
try {
  await ensureSequences(s=>db.query(s));
  const app = express();
  app.use(express.json());
  const sent=[], rooms=[];
  const owner="intern@example.test";
  const ban=new Set([5]);
  const address=id=>"lead"+(id===6?1:id)+"@example.test";
  worker=registerSequences(app,{P:()=>db,deliveryEnabled:true,publicUrl:"https://example.test",ensure:async()=>{},guard:fn=>(req,res,next)=>{
    req.user=req.headers["x-user"]||owner;return fn(req,res).catch(next);
  },me:req=>req.user,identity:async()=>({cc:["staff@example.test"]}),
  recipientFor:async(_req,id)=>{if(ban.has(id))throw Error("blocked");return {lead:{id,company:"Example "+id},to:address(id)};},
  documentFor:async id=>({id}),createRoom:async lead=>{rooms.push(lead.id);return "https://example.test/r/"+lead.id;},
  render:(step,lead)=>({...step,subject:step.subject+" "+lead.id}),
  send:async(user,mail)=>{sent.push({user,...mail});return {threadId:mail.to};},
  thread:async(_user,id)=>({messages:id===address(1)?[{from:"Reply <"+id+">"}]:[]})});
  clearInterval(worker.timer);
  server=await new Promise(resolve=>{const s=app.listen(0,"127.0.0.1",()=>resolve(s))});
  const root="http://127.0.0.1:"+server.address().port+"/api/mccall/mail-sequences";
  const post=async(path,body,user=owner)=>fetch(root+path,{method:"POST",headers:{"content-type":"application/json","x-user":user},body:JSON.stringify(body)});
  const steps=[{subject:"Hello",body:"{URL}",days:0},{subject:"Follow up",body:"Thanks",days:2}];
  assert.equal((await post("/templates",{name:"紹介",steps,docId:"deck"})).status,200);
  const saved=await(await fetch(root+"/templates")).json();
  assert.deepEqual(saved.items,[{name:"紹介",steps,doc_id:"deck"}]);
  const other=await(await fetch(root+"/templates",{headers:{"x-user":"other@example.test"}})).json();
  assert.deepEqual(other.items,[]);
  const preview=async ids=>(await post("/preview",{ids,docId:"deck",steps})).json();
  const r=await preview([1,2,3,4,5,6]);
  assert.equal(r.items.length,4);assert.equal(r.excluded.length,2);
  assert.equal(new Set(r.items.map(x=>x.token)).size,4);
  for(const item of r.items) assert.ok(item.steps.every(s=>s.body.includes("/u/seq-"+item.token)));
  assert.equal(sent.length+rooms.length,0);
  assert.equal((await post("/"+r.batch+"/start",{},"other@example.test")).status,404);
  for(const resp of await Promise.all([post("/"+r.batch+"/start",{}),post("/"+r.batch+"/start",{})]))assert.equal(resp.status,200);
  const dupe=await preview([1]);
  assert.equal((await post("/"+dupe.batch+"/start",{})).status,409);
  ban.add(4);
  const list=async()=>(await(await fetch(root)).json()).items;
  const stopId=(await list()).find(j=>j.recipient===address(3)).id;
  assert.equal((await post("/jobs/"+stopId+"/stop",{})).status,200);
  await worker.tick();await worker.tick();
  assert.equal(sent.length,2);assert.deepEqual(rooms,[1,2]);
  for(const mail of sent){assert.equal(mail.user,owner);assert.equal(mail.cc,"staff@example.test");assert.match(mail.bodyText,/https:\/\/example.test\/r\/[12]/);}
  await db.query("UPDATE mc_mail_sequence SET due_at=now() WHERE status='queued'");
  await worker.tick();
  assert.equal(sent.length,3);assert.equal(sent[2].to,address(2));
  const result=await list();
  assert.equal(result.find(j=>j.recipient===address(1)).note,"返信あり");
  assert.equal(result.find(j=>j.recipient===address(2)).status,"done");
  assert.equal(result.find(j=>j.recipient===address(4)).note,"blocked");
  console.log("PostgreSQL sequence integration checks passed");
} finally {
  if(worker)clearInterval(worker.timer);
  if(server)await new Promise(resolve=>server.close(resolve));
  await db.end();await admin.query("DROP SCHEMA "+schema+" CASCADE");await admin.end();
}
