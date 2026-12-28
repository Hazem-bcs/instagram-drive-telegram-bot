import { enqueueYoutube } from "./youtube_queue.js";

const SESSION_SECONDS = 60 * 24 * 60 * 60;
const PAIR_SECONDS = 600;
const COOKIE = "__Secure-video_session";
const encoder = new TextEncoder();
const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
const random = bytes => hex(crypto.getRandomValues(new Uint8Array(bytes)));
const digest = async text => hex(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
const json = (data, status=200, headers={}) => Response.json(data, {status, headers: {"Cache-Control":"no-store","X-Content-Type-Options":"nosniff",...headers}});
const cookie = (value, age) => `${COOKIE}=${value}; Path=/app; Max-Age=${age}; HttpOnly; Secure; SameSite=Lax`;
const validId = /^[a-f0-9]{32}$/;
const validDrive = /^[A-Za-z0-9_-]{10,150}$/;
const validToken = /^[a-f0-9]{64}$/;

export async function createPairing(env) {
  const db = env.YOUTUBE_QUEUE;
  const code = random(12);
  await db.batch([
    db.prepare("DELETE FROM web_pairings WHERE expires_at<=unixepoch()"),
    db.prepare("DELETE FROM web_sessions WHERE expires_at<=unixepoch()"),
    db.prepare("INSERT INTO web_pairings(code_hash,expires_at) VALUES(?,unixepoch()+?)").bind(await digest(code),PAIR_SECONDS)
  ]);
  return code;
}

async function session(request, db) {
  const token = (request.headers.get("Cookie") || "").split(";").map(s=>s.trim()).find(s=>s.startsWith(COOKIE+"="))?.slice(COOKIE.length+1);
  if (!token || !validToken.test(token)) return null;
  const hash = await digest(token);
  return await db.prepare("SELECT token_hash FROM web_sessions WHERE token_hash=? AND expires_at>unixepoch()").bind(hash).first() ? hash : null;
}
async function readBody(request) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error("body");
  const chunks = []; let size = 0;
  for (;;) {
    const {done,value} = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 8192) { await reader.cancel(); throw new Error("body"); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size); let offset=0;
  for (const chunk of chunks) { bytes.set(chunk,offset); offset+=chunk.length; }
  return new TextDecoder("utf-8",{fatal:true}).decode(bytes);
}
function decodeKey(value) {
  const s = value.replace(/-/g,"+").replace(/_/g,"/");
  return Uint8Array.from(atob(s+"=".repeat((4-s.length%4)%4)),c=>c.charCodeAt(0));
}
async function internalStatus(request, env) {
  if (request.method !== "POST" || !env.PIPELINE_KEY) return json({error:"unauthorized"},401);
  const signature = request.headers.get("X-Archive-Signature") || "";
  if (!/^[a-f0-9]{64}$/.test(signature)) return json({error:"unauthorized"},401);
  const body = await readBody(request);
  const key = await crypto.subtle.importKey("raw",decodeKey(env.PIPELINE_KEY),{name:"HMAC",hash:"SHA-256"},false,["verify"]);
  const bytes = Uint8Array.from(signature.match(/../g),x=>parseInt(x,16));
  if (!await crypto.subtle.verify("HMAC",key,bytes,encoder.encode("video-archive-status-v1\n"+body))) return json({error:"unauthorized"},401);
  const data = JSON.parse(body);
  if (!validId.test(data?.id || "") || !["processing","complete","failed"].includes(data.status) ||
      (data.status==="complete" && !validDrive.test(data.drive_id || ""))) return json({error:"invalid"},400);
  const error = typeof data.error==="string" && /^[a-z_]{1,80}$/.test(data.error) ? data.error : null;
  const result = await env.YOUTUBE_QUEUE.prepare("UPDATE web_jobs SET status=?,drive_id=?,error=?,updated_at=unixepoch() WHERE id=? AND youtube_id IS NULL AND status IN ('queued','processing') RETURNING id")
    .bind(data.status,data.status==="complete"?data.drive_id:null,data.status==="failed"?error:null,data.id).first();
  // Terminal callbacks are idempotent; never overwrite a terminal result.
  return json({ok:true,updated:!!result});
}

const SELECT = `SELECT w.id,w.url,w.platform,w.created_at,
CASE WHEN w.youtube_id IS NULL THEN
  CASE WHEN w.status IN ('queued','processing') AND w.updated_at<unixepoch()-7200 THEN 'failed' ELSE w.status END
WHEN y.drive_id IS NOT NULL THEN 'complete'
WHEN y.failed_at IS NOT NULL THEN 'failed'
WHEN y.lease_until>unixepoch() THEN 'processing'
WHEN y.next_attempt_at>unixepoch() THEN 'retry'
WHEN w.status='failed' THEN 'failed' ELSE 'queued' END AS status,
CASE WHEN w.youtube_id IS NULL THEN w.drive_id ELSE y.drive_id END AS drive_id,
CASE WHEN w.youtube_id IS NULL THEN
  CASE WHEN w.status IN ('queued','processing') AND w.updated_at<unixepoch()-7200 THEN 'worker_timeout' ELSE w.error END
ELSE COALESCE(y.last_error,w.error) END AS error
FROM web_jobs w LEFT JOIN youtube_jobs y ON y.video_id=w.youtube_id`;
async function jobsList(db) {
  return (await db.prepare(SELECT+" ORDER BY w.created_at DESC,w.id DESC LIMIT 50").all()).results;
}

export async function webApp(request, env, {parseVideoUrl, dispatch, assets}) {
  const url = new URL(request.url), path = url.pathname, db=env.YOUTUBE_QUEUE;
  // Share navigates to the app with a prefilled link, never enqueues on GET.
  if (path==="/app") return Response.redirect(url.origin+"/app/",308);
  if (!path.startsWith("/app/api/") && !path.startsWith("/app/internal/")) {
    if (!["GET","HEAD"].includes(request.method)) return json({error:"method"},405);
    if (path==="/app/") {
      const asset = new URL("/app/index.html", url.origin);
      return assets.fetch(new Request(asset, {method:request.method, headers:request.headers}));
    }
    return assets.fetch(request);
  }
  try {
    if (path==="/app/internal/status") return await internalStatus(request,env);
    if (request.method==="POST" && request.headers.get("Origin")!==url.origin) return json({error:"origin"},403);
    if (path==="/app/api/login" && request.method==="POST") {
      const {code} = JSON.parse(await readBody(request));
      if (typeof code!=="string" || !/^[a-f0-9]{24}$/.test(code.trim().toLowerCase())) return json({error:"invalid_code"},400);
      const used = await db.prepare("DELETE FROM web_pairings WHERE code_hash=? AND expires_at>unixepoch() RETURNING code_hash").bind(await digest(code.trim().toLowerCase())).first();
      if (!used) return json({error:"invalid_code"},401);
      const token=random(32);
      await db.prepare("INSERT INTO web_sessions(token_hash,expires_at) VALUES(?,unixepoch()+?)").bind(await digest(token),SESSION_SECONDS).run();
      return json({ok:true},200,{"Set-Cookie":cookie(token,SESSION_SECONDS)});
    }
    const hash = await session(request,db);
    if (!hash) return json({error:"unauthorized"},401);
    if (path==="/app/api/logout" && request.method==="POST") {
      await db.prepare("DELETE FROM web_sessions WHERE token_hash=?").bind(hash).run();
      return json({ok:true},200,{"Set-Cookie":cookie("",0)});
    }
    if (path==="/app/api/jobs" && request.method==="GET") return json({jobs:await jobsList(db)});
    if (path==="/app/api/jobs" && request.method==="POST") {
      const {text,authorized} = JSON.parse(await readBody(request));
      const media=parseVideoUrl(text);
      if (!media || authorized!==true) return json({error:"invalid_link"},400);
      const existing = await db.prepare(SELECT+" WHERE w.url=? ORDER BY w.created_at DESC LIMIT 1").bind(media.url).first();
      if (existing && existing.status!=="failed") return json({job:existing,existing:true});
      const id=random(16);
      const youtubeId=media.platform==="YouTube"&&env.YOUTUBE_QUEUE_ENABLED==="true" ? new URL(media.url).searchParams.get("v") : null;
      // Single atomic write prevents repeated taps and caps pending work.
      const inserted=await db.prepare(`INSERT INTO web_jobs(id,url,platform,youtube_id)
SELECT ?,?,?,? WHERE NOT EXISTS(
  SELECT 1 FROM web_jobs w LEFT JOIN youtube_jobs y ON y.video_id=w.youtube_id
  WHERE w.url=? AND (
    (w.youtube_id IS NULL AND (w.status='complete' OR (w.status IN ('queued','processing') AND w.updated_at>=unixepoch()-7200)))
    OR (w.youtube_id IS NOT NULL AND (y.drive_id IS NOT NULL OR (y.failed_at IS NULL AND w.status<>'failed')))
  )
) AND (SELECT count(*) FROM web_jobs w LEFT JOIN youtube_jobs y ON y.video_id=w.youtube_id
WHERE (w.youtube_id IS NULL AND w.status IN ('queued','processing') AND w.updated_at>=unixepoch()-7200)
OR (w.youtube_id IS NOT NULL AND w.status<>'failed' AND y.drive_id IS NULL AND y.failed_at IS NULL)) < 10
RETURNING id`).bind(id,media.url,media.platform,youtubeId,media.url).first();
      if (!inserted) return json({error:"queue_busy"},409);
      try {
        if (youtubeId) await enqueueYoutube(env,media.url);
        else await dispatch(env,{url:media.url,chat_id:String(env.TELEGRAM_ALLOWED_USER_ID),web_job_id:id});
      } catch {
        await db.prepare("UPDATE web_jobs SET status='failed',error='dispatch_failed',updated_at=unixepoch() WHERE id=?").bind(id).run();
        return json({error:"dispatch_failed"},502);
      }
      return json({job:await db.prepare(SELECT+" WHERE w.id=?").bind(id).first()},201);
    }
    return json({error:"not_found"},404);
  } catch (error) {
    if (error instanceof SyntaxError || error.message==="body") return json({error:"invalid_body"},400);
    console.error("Web app request failed",error?.name || "Error");
    return json({error:"server_error"},500);
  }
}
