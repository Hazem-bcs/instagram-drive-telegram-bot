import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import {createHmac} from "node:crypto";
import {createPairing,webApp} from "../worker/src/web_app.js";
import {parseVideoUrl} from "../worker/src/index.js";

const origin="https://example.workers.dev";
function setup(){
  const sql=new DatabaseSync(":memory:");
  sql.exec(readFileSync(new URL("../migrations/0001_youtube_queue.sql",import.meta.url),"utf8"));
  sql.exec("ALTER TABLE youtube_jobs ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 0; ALTER TABLE youtube_jobs ADD COLUMN next_attempt_at INTEGER NOT NULL DEFAULT 0; ALTER TABLE youtube_jobs ADD COLUMN failed_at INTEGER; ALTER TABLE youtube_jobs ADD COLUMN last_error TEXT;");
  sql.exec(readFileSync(new URL("../migrations/0003_web_app.sql",import.meta.url),"utf8"));
  const db={prepare(text){let args=[];return {bind(...values){args=values;return this;},async first(){return sql.prepare(text).get(...args)||null;},async all(){return {results:sql.prepare(text).all(...args)};},async run(){return sql.prepare(text).run(...args);}}},async batch(items){for(const item of items)await item.run();}};
  const key=Buffer.alloc(32,7);
  const env={YOUTUBE_QUEUE:db,YOUTUBE_QUEUE_ENABLED:"true",PIPELINE_KEY:key.toString("base64url"),TELEGRAM_ALLOWED_USER_ID:"12345"};
  let dispatches=[];
  const call=(path,method="GET",body,headers={})=>webApp(new Request(origin+path,{method,headers:{...(method==="POST"?{"Origin":origin}:{}),...headers},...(body!==undefined?{body:typeof body==="string"?body:JSON.stringify(body)}:{})}),env,{parseVideoUrl,dispatch:async(_env,data)=>dispatches.push(data),assets:{fetch:()=>new Response("shell")}});
  return {sql,env,key,call,dispatches};
}
async function login({env,call}){
  const code=await createPairing(env);
  const res=await call("/app/api/login","POST",{code});
  assert.equal(res.status,200);
  assert.equal((await call("/app/api/login","POST",{code})).status,401);
  assert.match(res.headers.get("Set-Cookie"),/HttpOnly; Secure; SameSite=Lax/);
  return {Cookie:res.headers.get("Set-Cookie").split(";")[0]};
}
test("private history and one-time pairing; logout revokes",async()=>{
  const c=setup();
  assert.equal((await c.call("/app/api/jobs")).status,401);
  const headers=await login(c);
  assert.equal((await c.call("/app/api/jobs","GET",undefined,headers)).status,200);
  assert.equal((await c.call("/app/api/logout","POST",{},headers)).status,200);
  assert.equal((await c.call("/app/api/jobs","GET",undefined,headers)).status,401);
});
test("origin, permission and unsupported links rejected; YouTube deduplicates",async()=>{
  const c=setup(),h=await login(c);
  const text="https://youtu.be/abcdefghijk";
  assert.equal((await c.call("/app/api/jobs","POST",{text,authorized:true},{...h,Origin:"https://other.invalid"})).status,403);
  assert.equal((await c.call("/app/api/jobs","POST",{text,authorized:false},h)).status,400);
  assert.equal((await c.call("/app/api/jobs","POST",{text:"https://example.org/test",authorized:true},h)).status,400);
  const first=await c.call("/app/api/jobs","POST",{text,authorized:true},h);
  assert.equal(first.status,201);
  assert.equal((await first.json()).job.status,"queued");
  assert.equal((await c.call("/app/api/jobs","POST",{text,authorized:true},h)).status,200);
  assert.equal(c.dispatches.length,0);
  c.sql.exec("UPDATE youtube_jobs SET drive_id='testDrive12345'");
  const result=await (await c.call("/app/api/jobs","GET",undefined,h)).json();
  assert.equal(result.jobs[0].status,"complete");
  assert.equal(result.jobs[0].drive_id,"testDrive12345");
});
test("other media uses signed callbacks; rejects forgery and late regression",async()=>{
  const c=setup(),h=await login(c);
  const res=await c.call("/app/api/jobs","POST",{text:"https://www.instagram.com/reel/TEST123/",authorized:true},h);
  assert.equal(res.status,201);
  const {job}=await res.json();
  assert.equal(c.dispatches[0].web_job_id,job.id);
  const callback=async(data,valid=true)=>{
    const body=JSON.stringify(data);
    const sig=createHmac("sha256",c.key).update("video-archive-status-v1\n"+body).digest("hex");
    return c.call("/app/internal/status","POST",body,{"X-Archive-Signature":valid?sig:"0".repeat(64)});
  };
  assert.equal((await callback({id:job.id,status:"complete",drive_id:"testDrive12345"},false)).status,401);
  assert.equal((await callback({id:job.id,status:"processing"})).status,200);
  assert.equal((await callback({id:job.id,status:"complete",drive_id:"testDrive12345"})).status,200);
  await callback({id:job.id,status:"failed",error:"worker_timeout"});
  const result=await (await c.call("/app/api/jobs","GET",undefined,h)).json();
  assert.equal(result.jobs[0].status,"complete");
});
test("share shell is GET only and does not dispatch",async()=>{
  const c=setup();
  assert.equal((await c.call("/app/?text=https%3A%2F%2Fyoutu.be%2Fabcdefghijk")).status,200);
  assert.equal(c.dispatches.length,0);
});
