const HEADERS = {"Content-Type":"application/json", "Cache-Control":"no-store"};
const response = (status, data) => Response.json(data, {status, headers: HEADERS});
const validVideo = id => typeof id === "string" && /^[A-Za-z0-9_-]{11}$/.test(id);
const validDrive = id => typeof id === "string" && /^[A-Za-z0-9_-]{10,150}$/.test(id);
const MAX_ATTEMPTS = 3;
const RETRY_DELAY = [600, 1800];
const PERMANENT = new Set([
  "upstream_requires_sign_in_or_bot_verification", "upstream_denied_http_403",
  "upstream_video_unavailable", "upstream_formats_unavailable", "download_limit",
]);
const RETRYABLE = new Set([
  "upstream_rate_limited", "network_connection_error", "other_download_or_upload_error",
  "insufficient_disk", "worker_timeout",
]);

async function safeNotify(notify, env, message) {
  try { await notify(env, env.TELEGRAM_ALLOWED_USER_ID, message); return true; }
  catch { return false; }
}

export async function enqueueYoutube(env, url) {
  const id = new URL(url).searchParams.get("v");
  if (!validVideo(id)) throw new Error("Invalid YouTube ID");
  // A fresh submission can deliberately retry a terminal failure; active/completed jobs deduplicate.
  await env.YOUTUBE_QUEUE.prepare(
    "INSERT INTO youtube_jobs(video_id,url) VALUES (?,?) ON CONFLICT(video_id) DO UPDATE SET attempt_count=0,next_attempt_at=0,failed_at=NULL,last_error=NULL,lease=NULL,lease_until=0 WHERE youtube_jobs.failed_at IS NOT NULL"
  ).bind(id,url).run();
  return env.YOUTUBE_QUEUE.prepare("SELECT drive_id FROM youtube_jobs WHERE video_id=?").bind(id).first();
}

export async function queueRequest(request, env, compare, notify) {
  if (!env.QUEUE_ACCESS_KEY || !env.YOUTUBE_QUEUE ||
      !compare(request.headers.get("Authorization"),"Bearer "+env.QUEUE_ACCESS_KEY))
    return response(401,{error:"unauthorized"});
  const path = new URL(request.url).pathname;
  const db = env.YOUTUBE_QUEUE;
  if (request.method === "GET" && path === "/queue/jobs") {
    const result = await db.prepare("SELECT video_id FROM youtube_jobs WHERE drive_id IS NULL AND failed_at IS NULL AND lease_until<=unixepoch() AND next_attempt_at<=unixepoch() ORDER BY created_at LIMIT 50").all();
    return response(200,{jobs:result.results});
  }
  if (request.method !== "POST") return response(405,{error:"method"});
  const text = await request.text();
  if (text.length > 4096) return response(400,{error:"invalid_body"});
  let data;
  try { data = JSON.parse(text); } catch { return response(400,{error:"invalid_json"}); }
  if (!data || !validVideo(data.video_id)) return response(400,{error:"invalid_id"});
  const id = data.video_id;
  if (path === "/queue/claim") {
    // If the previous worker was killed repeatedly, terminate the exhausted lease.
    const expired = await db.prepare("UPDATE youtube_jobs SET failed_at=unixepoch(),last_error='worker_timeout',lease=NULL,lease_until=0 WHERE video_id=? AND drive_id IS NULL AND failed_at IS NULL AND lease_until<=unixepoch() AND next_attempt_at<=unixepoch() AND attempt_count>=? RETURNING video_id").bind(id,MAX_ATTEMPTS).first();
    if (expired) {
      await safeNotify(notify,env,"❌ توقفت مهمة YouTube بعد انتهاء مهلة المعالجة عدة مرات. أعد إرسال الرابط إن أردت المحاولة مجدداً.");
      return response(409,{error:"attempts_exhausted"});
    }
    const lease = crypto.randomUUID();
    const job = await db.prepare("UPDATE youtube_jobs SET lease=?,lease_until=unixepoch()+1800,attempt_count=attempt_count+1 WHERE video_id=? AND drive_id IS NULL AND failed_at IS NULL AND lease_until<=unixepoch() AND next_attempt_at<=unixepoch() AND attempt_count<? RETURNING video_id,url,attempt_count").bind(lease,id,MAX_ATTEMPTS).first();
    return job ? response(200,{...job,lease}) : response(409,{error:"not_available"});
  }
  if (typeof data.lease !== "string" || !/^[a-f0-9-]{36}$/.test(data.lease))
    return response(400,{error:"invalid_lease"});
  if (path === "/queue/release") {
    // Compatibility with the old manually-run Cloud Shell client.
    const job = await db.prepare("UPDATE youtube_jobs SET lease=NULL,lease_until=0 WHERE video_id=? AND lease=? AND drive_id IS NULL AND failed_at IS NULL RETURNING video_id").bind(id,data.lease).first();
    return response(job?200:409,{released:!!job});
  }
  if (path === "/queue/fail") {
    if (!PERMANENT.has(data.category) && !RETRYABLE.has(data.category))
      return response(400,{error:"invalid_category"});
    const current = await db.prepare("SELECT attempt_count FROM youtube_jobs WHERE video_id=? AND lease=? AND drive_id IS NULL AND failed_at IS NULL").bind(id,data.lease).first();
    if (!current) return response(409,{error:"not_available"});
    const terminal = PERMANENT.has(data.category) || current.attempt_count >= MAX_ATTEMPTS;
    const delay = RETRY_DELAY[Math.max(0,Math.min(current.attempt_count-1,RETRY_DELAY.length-1))];
    const job = await db.prepare(
      terminal
        ? "UPDATE youtube_jobs SET failed_at=unixepoch(),last_error=?,lease=NULL,lease_until=0 WHERE video_id=? AND lease=? AND drive_id IS NULL AND failed_at IS NULL RETURNING video_id"
        : "UPDATE youtube_jobs SET next_attempt_at=unixepoch()+?,last_error=?,lease=NULL,lease_until=0 WHERE video_id=? AND lease=? AND drive_id IS NULL AND failed_at IS NULL RETURNING video_id"
    ).bind(...(terminal ? [data.category,id,data.lease] : [delay,data.category,id,data.lease])).first();
    if (!job) return response(409,{error:"not_available"});
    if (terminal) {
      const reason = data.category === "upstream_requires_sign_in_or_bot_verification"
        ? "المنصة تطلب تسجيل الدخول أو التحقق من المستخدم."
        : data.category === "download_limit" ? "حجم الفيديو يتجاوز الحد المسموح."
        : "تعذّر تنزيل الفيديو أو رفعه بعد المحاولات المتاحة.";
      const notified = await safeNotify(notify,env,"❌ "+reason+" أعد إرسال الرابط إذا أردت إعادة المحاولة.");
      return response(200,{state:"failed",notified});
    }
    return response(200,{state:"retry",retry_after_seconds:delay});
  }
  if (path === "/queue/complete" && validDrive(data.drive_id)) {
    const job = await db.prepare("UPDATE youtube_jobs SET drive_id=?,lease_until=0,lease=NULL,last_error=NULL WHERE video_id=? AND lease=? AND drive_id IS NULL AND failed_at IS NULL RETURNING video_id").bind(data.drive_id,id,data.lease).first();
    if (!job) return response(409,{error:"not_available"});
    const notified = await safeNotify(notify,env,"✅ تم حفظ فيديو YouTube في Google Drive.\n🎬 https://drive.google.com/file/d/"+data.drive_id+"/view");
    return response(200,{completed:true,notified});
  }
  return response(404,{error:"not_found"});
}
