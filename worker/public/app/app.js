"use strict";
const $ = id=>document.getElementById(id);
const stateLabels={queued:"بانتظار التنفيذ",processing:"قيد المعالجة",retry:"إعادة المحاولة",complete:"تم الحفظ",failed:"تعذّر الحفظ"};
const errors={invalid_code:"رمز الربط غير صحيح أو منتهي. اطلب رمزاً جديداً.",invalid_link:"أدخل رابط فيديو مدعوماً ووافق على إذن الحفظ.",queue_busy:"قائمة الانتظار ممتلئة أو الرابط أضيف بالفعل. حدّث السجل.",dispatch_failed:"تعذّر بدء المهمة. حاول مجدداً.",server_error:"حدث خطأ في الخدمة. حاول لاحقاً.",worker_timeout:"انتهت مهلة المهمة.",upstream_requires_sign_in_or_bot_verification:"المنصة تتطلب تسجيل الدخول أو التحقق.",upstream_rate_limited:"المنصة تحد من الطلبات مؤقتاً.",upstream_video_unavailable:"الفيديو غير متاح.",download_limit:"حجم الفيديو يتجاوز الحد المسموح.",upstream_denied_http_403:"رفضت المنصة الوصول.",upstream_formats_unavailable:"لا توجد صيغة تحميل متاحة."};
const api=async(path,body)=>{
 const response=await fetch("/app/api/"+path,{method:body===undefined?"GET":"POST",...(body===undefined?{}:{headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}),cache:"no-store",credentials:"same-origin"});
 const data=await response.json(); if(!response.ok) throw Object.assign(new Error(data.error),{status:response.status}); return data;
};
function notice(message,isError=false){$("notice").textContent=message;$("notice").classList.toggle("error",isError);$("notice").hidden=!message;}
function el(tag,cls,text){const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;}
function loggedIn(value){$("login").hidden=value;$("dashboard").hidden=!value;$("logout").hidden=!value;}
let polling=null, refreshing=false;
function render(jobs){
 $("active").textContent=jobs.filter(j=>["queued","processing","retry"].includes(j.status)).length;
 $("done").textContent=jobs.filter(j=>j.status==="complete").length;
 $("failed").textContent=jobs.filter(j=>j.status==="failed").length;
 const list=$("jobs");list.replaceChildren();
 if(!jobs.length){list.append(el("div","empty","لم تحفظ أي فيديو بعد. أرسل رابطك الأول."));return;}
 for(const job of jobs){
 const card=el("article","job"), icon=el("div","platform-icon",job.platform.slice(0,2).toUpperCase()),detail=el("div","detail");
 detail.append(el("span","platform",job.platform),el("span","source",job.url),el("span","date",new Date(job.created_at*1000).toLocaleString("ar",{dateStyle:"medium",timeStyle:"short"})));
 card.append(icon,detail,el("span","state "+job.status,stateLabels[job.status]||job.status));
 if(job.status==="complete"&&/^[A-Za-z0-9_-]{10,150}$/.test(job.drive_id||"")){
 const actions=el("div","job-actions"),link=el("a","","فتح في Drive"),copy=el("button","","نسخ الرابط");
 link.href="https://drive.google.com/file/d/"+job.drive_id+"/view";link.target="_blank";link.rel="noopener noreferrer";copy.type="button";copy.onclick=async()=>{try{await navigator.clipboard.writeText(link.href);notice("تم نسخ رابط Drive.");}catch{notice("تعذّر النسخ تلقائياً. افتح رابط Drive وانسخه.",true);}};
 actions.append(link,copy);card.append(actions);
 }else if(job.status==="failed"){card.append(el("p","job-error",errors[job.error]||"تعذّر تنزيل الفيديو أو رفعه."));const actions=el("div","job-actions"),retry=el("button","","إعادة المحاولة");retry.type="button";retry.onclick=()=>{$("url").value=job.url;$("permission").checked=false;$("url").focus();window.scrollTo({top:0,behavior:"smooth"});};actions.append(retry);card.append(actions);}
 list.append(card);
 }
}
async function refresh(show=false){if(refreshing)return;refreshing=true;try{const {jobs}=await api("jobs");loggedIn(true);render(jobs);if(show)notice("تم تحديث السجل.");if(polling)clearTimeout(polling);polling=null;if(!document.hidden&&jobs.some(j=>["queued","processing","retry"].includes(j.status)))polling=setTimeout(refresh,30000);}
 catch(error){if(error.status===401){loggedIn(false);}else notice("تعذّر تحديث السجل. تحقق من الاتصال.",true);}finally{refreshing=false;}}
$("login-form").addEventListener("submit",async e=>{e.preventDefault();const button=e.target.querySelector("button");button.disabled=true;try{await api("login",{code:$("pair").value.trim()});$("pair").value="";notice("تم ربط الجهاز.");await refresh();}catch(error){notice(errors[error.message]||"تعذّر ربط الجهاز.",true);}finally{button.disabled=false;}});
$("logout").onclick=async()=>{try{await api("logout",{});clearTimeout(polling);polling=null;loggedIn(false);$("jobs").replaceChildren();$("url").value="";$("permission").checked=false;notice("تم تسجيل الخروج.");}catch{notice("تعذّر تسجيل الخروج.",true);}};
$("job-form").addEventListener("submit",async e=>{e.preventDefault();const button=e.target.querySelector(".primary");button.disabled=true;try{const data=await api("jobs",{text:$("url").value,authorized:$("permission").checked});$("url").value="";$("permission").checked=false;notice(data.existing?"هذا الفيديو موجود في السجل بالفعل.":"تمت إضافة الفيديو إلى قائمة الانتظار.");await refresh();}catch(error){notice(errors[error.message]||"تعذّر إرسال الرابط.",true);if(error.status===401)loggedIn(false);}finally{button.disabled=false;}});
$("paste").onclick=async()=>{try{$("url").value=await navigator.clipboard.readText();}catch{$("url").focus();notice("اضغط مطولاً على الحقل واختر لصق.",true);}};
$("refresh").onclick=()=>refresh(true);
document.addEventListener("visibilitychange",()=>{if(document.hidden){clearTimeout(polling);polling=null;}else refresh();});
let installPrompt;
window.addEventListener("beforeinstallprompt",e=>{e.preventDefault();installPrompt=e;$("install").hidden=false;});
$("install").onclick=async()=>{if(installPrompt){await installPrompt.prompt();installPrompt=null;$("install").hidden=true;}};
window.addEventListener("appinstalled",()=>{$("install").hidden=true;});
const shared=new URLSearchParams(location.search);
const sharedText=[shared.get("url"),shared.get("text"),shared.get("title")].filter(Boolean).join(" ").match(/https?:\/\/[^\s<>"']+/i)?.[0];
if(sharedText){$("url").value=sharedText.slice(0,3500);notice("وصل رابط المشاركة. أكّد الحفظ لإرساله.");history.replaceState(null,"","/app/");}
if("serviceWorker" in navigator)navigator.serviceWorker.register("/app/sw.js").catch(()=>{});
refresh();
