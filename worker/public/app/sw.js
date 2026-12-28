const CACHE="video-archive-shell-v1";
const SHELL=["/app/","/app/style.css","/app/app.js","/app/icon-192.png","/app/icon-512.png","/app/manifest.webmanifest"];
self.addEventListener("install",e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting())));
self.addEventListener("activate",e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE&&k.startsWith("video-archive-shell-")).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener("fetch",e=>{const u=new URL(e.request.url);if(e.request.method!=="GET"||u.origin!==self.location.origin||u.pathname.startsWith("/app/api/")||u.pathname.startsWith("/app/internal/"))return;
if(e.request.mode==="navigate"&&u.pathname==="/app/"){e.respondWith(fetch(e.request).catch(()=>caches.match("/app/")));return;}
if(SHELL.includes(u.pathname)&&!u.search)e.respondWith(fetch(e.request).then(r=>{if(r.ok){const copy=r.clone();e.waitUntil(caches.open(CACHE).then(c=>c.put(e.request,copy)));}return r;}).catch(()=>caches.match(e.request)));});
