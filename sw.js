/* 一度開けば、電波がなくてもCPU戦が遊べるようにする。電波があれば、いつも新しい版を使う */
const C="bsg-vsxa18f15b2",F=["./","manifest.json","icon-192.png","icon-512.png","icon-180.png"];
self.addEventListener("install",e=>e.waitUntil(caches.open(C).then(c=>c.addAll(F.map(u=>new Request(u,{cache:"reload"})))).then(()=>self.skipWaiting())));
self.addEventListener("activate",e=>e.waitUntil((async()=>{const k=(await caches.keys()).filter(x=>x.startsWith("bsg-")&&x!=C&&x!="bsg-font"),old=k.some(x=>!x.startsWith("bsg-vsx"));await Promise.all(k.map(x=>caches.delete(x)));await self.clients.claim();
 /* 自分で更新できない古い版を開いている画面は、ここで開き直す */
 if(old)for(const c of await self.clients.matchAll({type:"window"}))c.navigate(c.url).catch(()=>{})})()));
self.addEventListener("fetch",e=>{const r=e.request,u=new URL(r.url);if(r.method!="GET")return;
 if(/fonts\.(googleapis|gstatic)\.com$/.test(u.hostname))return e.respondWith(caches.open("bsg-font").then(async c=>await c.match(r)||fetch(r).then(x=>{if(x.ok||x.type=="opaque")c.put(r,x.clone());return x})));
 if(u.origin!=location.origin||!u.href.startsWith(self.registration.scope)||u.pathname.endsWith("version.json"))return;
 const page=r.mode=="navigate";
 e.respondWith((async()=>{const c=await caches.open(C),old=await c.match(page?"./":r);const net=(page?fetch(r.url,{cache:"no-cache"}):fetch(r)).then(x=>{if(x.ok)c.put(page?"./":r,x.clone());return x});net.catch(()=>{});if(!old)return net;return Promise.race([net.catch(()=>old),new Promise(s=>setTimeout(s,6000,old))])})())});

/* フレンドの通知 */
self.addEventListener("push",e=>{let d={};try{d=e.data.json()}catch{}const s=(x,n)=>typeof x=="string"?x.slice(0,n):"";
 e.waitUntil(self.registration.showNotification(s(d.t,80)||"ボードバトル",{body:s(d.b,120),tag:s(d.tag,40)||"bb",icon:"icon-192.png",badge:"icon-192.png"}))});
self.addEventListener("notificationclick",e=>{e.notification.close();e.waitUntil(self.clients.matchAll({type:"window",includeUncontrolled:true}).then(l=>{const c=l.find(c=>c.url.startsWith(self.registration.scope));return c?c.focus():self.clients.openWindow(self.registration.scope)}))});
