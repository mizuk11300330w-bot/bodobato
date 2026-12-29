/* 一度開けば、電波がなくても1人用が遊べるようにする。電波があれば、いつも新しい版を使う */
const C="bsg-vs60f56348",F=["./","manifest.json","icon-192.png","icon-512.png","icon-180.png"];
self.addEventListener("install",e=>e.waitUntil(caches.open(C).then(c=>c.addAll(F)).then(()=>self.skipWaiting())));
self.addEventListener("activate",e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x.startsWith("bsg-")&&x!=C&&x!="bsg-font").map(x=>caches.delete(x)))).then(()=>self.clients.claim())));
self.addEventListener("fetch",e=>{const r=e.request,u=new URL(r.url);if(r.method!="GET")return;
 if(/fonts\.(googleapis|gstatic)\.com$/.test(u.hostname))return e.respondWith(caches.open("bsg-font").then(async c=>await c.match(r)||fetch(r).then(x=>{if(x.ok||x.type=="opaque")c.put(r,x.clone());return x})));
 if(u.origin!=location.origin||!u.href.startsWith(self.registration.scope))return;
 const page=r.mode=="navigate";
 e.respondWith((async()=>{const c=await caches.open(C),old=await c.match(page?"./":r);const net=fetch(r).then(x=>{if(x.ok)c.put(page?"./":r,x.clone());return x});net.catch(()=>{});if(!old)return net;return Promise.race([net.catch(()=>old),new Promise(s=>setTimeout(s,3500,old))])})())});
