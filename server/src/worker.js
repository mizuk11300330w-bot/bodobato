import { newKeys, send, okEndpoint, unb64 } from "./push.js";

const ID = /^[a-hjkmnp-z2-9]{10}$/, KEY = /^[0-9a-f]{64}$/, MIN = 60e3, DAY = 864e5;
const ONLINE = 2.5 * MIN;      // これだけ合図がなければ、閉じたとみなす
const COOL = 30 * MIN;         // 同じ人の「オンラインになりました」は30分に1回まで
const MAXF = 50, MAXREQ = 20;  // フレンドの上限と、送れる申請の上限
const clean = s => String(s ?? "").replace(/[\u0000-\u001f\u007f<>&"'\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, "").trim().slice(0, 12);
const hash = async s => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, "0")).join("");

export default {
  async fetch(req, env) {
    const cors = { "Access-Control-Allow-Origin": env.ORIGIN, "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Methods": "POST", "Access-Control-Max-Age": "86400", Vary: "Origin" };
    const out = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" } });
    if (req.method == "OPTIONS") return new Response(null, { headers: cors });
    const path = new URL(req.url).pathname;
    if (req.method == "GET" && path == "/") return out({ ok: true, app: "bodobato-push" });
    if (req.method != "POST" || path != "/api") return out({ err: "not found" }, 404);
    if (req.headers.get("Origin") != env.ORIGIN) return out({ err: "origin" }, 403);
    const text = await req.text();
    if (text.length > 4000) return out({ err: "big" }, 413);
    const r = await env.HUB.get(env.HUB.idFromName("main")).fetch("https://hub/", { method: "POST", body: text, headers: { ip: req.headers.get("CF-Connecting-IP") || "" } });
    return out(await r.json(), r.status);
  }
};

export class Hub {
  constructor(ctx, env) {
    this.ctx = ctx; this.env = env; this.rate = new Map();
    const q = this.sql = (s, ...a) => ctx.storage.sql.exec(s, ...a).toArray();
    q("CREATE TABLE IF NOT EXISTS user(id TEXT PRIMARY KEY, key TEXT, name TEXT, look TEXT, vis INTEGER DEFAULT 0, seen INTEGER DEFAULT 0, told INTEGER DEFAULT 0)");
    /* a が b をフレンドにした。両方の行がそろうと相互フレンド。note=オンライン通知を受け取るか */
    q("CREATE TABLE IF NOT EXISTS link(a TEXT, b TEXT, note INTEGER DEFAULT 1, at INTEGER, no INTEGER DEFAULT 0, PRIMARY KEY(a,b))");
    q("CREATE INDEX IF NOT EXISTS link_b ON link(b)");
    q("CREATE TABLE IF NOT EXISTS sub(endpoint TEXT PRIMARY KEY, user TEXT, p256dh TEXT, auth TEXT, at INTEGER)");
    q("CREATE INDEX IF NOT EXISTS sub_u ON sub(user)");
    q("CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT)");
  }
  async keys() {
    if (this.k) return this.k;
    const r = this.sql("SELECT v FROM kv WHERE k='vapid'")[0];
    if (r) return this.k = JSON.parse(r.v);
    const n = await newKeys(); // 同時に2つ作られても、先に入った方だけを使う
    this.sql("INSERT OR IGNORE INTO kv VALUES('vapid',?)", JSON.stringify(n));
    return this.k = JSON.parse(this.sql("SELECT v FROM kv WHERE k='vapid'")[0].v);
  }
  limit(key, max, ms) {
    const n = Date.now(), r = this.rate.get(key);
    if (this.rate.size > 5000) this.rate.clear();
    if (!r || n > r.t) { this.rate.set(key, { t: n + ms, c: 1 }); return true; }
    return ++r.c <= max;
  }
  async fetch(req) {
    const res = (o, status = 200) => new Response(JSON.stringify(o), { status });
    let q; try { q = JSON.parse(await req.text()); } catch { return res({ err: "json" }, 400); }
    const ip = req.headers.get("ip");
    if (!q || !ID.test(q.id) || !KEY.test(q.key) || !this.limit("r" + ip, 240, MIN)) return res({ err: "bad" }, 400);
    const h = await hash(q.key), now = Date.now();
    let me = this.sql("SELECT * FROM user WHERE id=?", q.id)[0];
    if (!me) {
      if (q.op != "hello") return res({ err: "hello" }, 401);
      if (!this.limit("n" + ip, 30, 60 * MIN)) return res({ err: "many" }, 429);
      this.sql("INSERT OR IGNORE INTO user(id,key,name,look,seen) VALUES(?,?,'','',?)", q.id, h, now - ONLINE);
      me = this.sql("SELECT * FROM user WHERE id=?", q.id)[0];
    }
    if (me.key != h) return res({ err: "key" }, 403);
    const f = this["op_" + q.op];
    if (!f) return res({ err: "op" }, 400);
    const err = await f.call(this, me, q, now);
    if (err) return res({ err }, 409);
    return res(q.op == "bye" ? { ok: 1 } : await this.view(me.id, now));
  }

  /* ---- できること ---- */
  op_hello(me, q, now) { this.beat(me, q, now); if (!this.swept || now - this.swept > DAY) { this.swept = now; this.sweep(now); } }
  op_beat(me, q, now) { return this.beat(me, q, now); }
  beat(me, q, now) {
    const was = this.on(me, now), vis = q.hide ? 0 : 1, name = clean(q.name), look = JSON.stringify(q.look ?? null);
    this.sql("UPDATE user SET name=?,look=?,vis=?,seen=? WHERE id=?", name, look.length < 600 ? look : "null", vis, now, me.id);
    if (vis && !was && now - me.told > COOL) {
      const to = this.sql("SELECT l.a id FROM link l JOIN link m ON m.a=l.b AND m.b=l.a AND m.no=0 WHERE l.b=? AND l.note=1 AND l.no=0", me.id).map(r => r.id);
      this.sql("UPDATE user SET told=? WHERE id=?", now, me.id);
      /* ゲームを開いている人には、ゲームの画面の中で知らせるので送らない */
      this.push(to.filter(id => { const u = this.sql("SELECT vis,seen,id FROM user WHERE id=?", id)[0]; return u && now - u.seen > ONLINE || u && !u.vis; }), { t: `${name || "フレンド"} さんがオンラインになりました`, b: "タップして、対戦にさそおう！", tag: "on-" + me.id });
    }
  }
  op_bye(me, q, now) { this.sql("UPDATE user SET vis=0,seen=? WHERE id=?", now - ONLINE, me.id); }
  op_ask(me, q, now) {
    if (!ID.test(q.to) || q.to == me.id) return "self";
    if (!this.sql("SELECT id FROM user WHERE id=?", q.to).length) return "none";
    const mine = this.sql("SELECT no FROM link WHERE a=? AND b=?", me.id, q.to)[0], back = this.sql("SELECT no,at FROM link WHERE a=? AND b=?", q.to, me.id)[0];
    if (mine && !mine.no) return;
    if (this.sql("SELECT COUNT(*) c FROM link WHERE a=? AND no=0", me.id)[0].c >= MAXF) return "full";
    /* ことわられた相手には、7日間は申請し直せない（相手から申請が来れば、つながる） */
    if (back?.no && now - back.at < 7 * DAY) return "wait";
    const yes = back && !back.no;
    if (!yes && (this.sql("SELECT COUNT(*) c FROM link l LEFT JOIN link m ON m.a=l.b AND m.b=l.a AND m.no=0 WHERE l.a=? AND l.no=0 AND m.a IS NULL", me.id)[0].c >= MAXREQ || !this.limit("a" + me.id, 30, 60 * MIN))) return "many";
    if (back?.no) this.sql("DELETE FROM link WHERE a=? AND b=?", q.to, me.id);
    this.sql("INSERT OR REPLACE INTO link(a,b,note,at,no) VALUES(?,?,1,?,0)", me.id, q.to, now);
    const n = me.name || "だれか";
    this.push([q.to], yes ? { t: `${n} さんとフレンドになりました！`, b: "オンラインになると、お知らせが届きます", tag: "fr-" + me.id } : { t: `${n} さんからフレンド申請が来ました`, b: "オンライン画面で、承認するかえらべます", tag: "fr-" + me.id });
  }
  /* ことわる・フレンドをやめる：両方から消え、相手は7日間申請できない */
  op_drop(me, q, now) {
    if (!ID.test(q.to)) return "none";
    const back = this.sql("SELECT a FROM link WHERE a=? AND b=? AND no=0", q.to, me.id).length;
    this.sql("DELETE FROM link WHERE (a=? AND b=?) OR (a=? AND b=?)", me.id, q.to, q.to, me.id);
    if (back) this.sql("INSERT INTO link(a,b,note,at,no) VALUES(?,?,0,?,1)", me.id, q.to, now);
  }
  op_note(me, q) { this.sql("UPDATE link SET note=? WHERE a=? AND b=? AND no=0", q.on ? 1 : 0, me.id, String(q.to)); }
  op_sub(me, q, now) {
    const s = q.sub; let ok = s && okEndpoint(s.endpoint) && s.keys;
    try { ok = ok && unb64(s.keys.p256dh).length == 65 && unb64(s.keys.auth).length == 16; } catch { ok = false; }
    if (!ok) return "sub";
    this.sql("INSERT OR REPLACE INTO sub VALUES(?,?,?,?,?)", s.endpoint, me.id, s.keys.p256dh, s.keys.auth, now);
    this.sql("DELETE FROM sub WHERE user=? AND endpoint NOT IN (SELECT endpoint FROM sub WHERE user=? ORDER BY at DESC LIMIT 4)", me.id, me.id);
    if (q.test) this.push([me.id], { t: "通知をONにしました！", b: "フレンドがオンラインになると、こんなふうに届きます", tag: "test" });
  }
  op_unsub(me) { this.sql("DELETE FROM sub WHERE user=?", me.id); }

  /* ---- 道具 ---- */
  on(u, now) { return !!u.vis && now - u.seen < ONLINE; }
  async view(id, now) {
    const card = u => { let look = null; try { look = JSON.parse(u.look); } catch {} const on = this.on(u, now); return { id: u.id, name: u.name, look, on, ago: on ? 0 : Math.max(0, Math.round((now - u.seen) / MIN)), note: !!u.note }; };
    const mine = this.sql("SELECT u.id,u.name,u.look,u.vis,u.seen,l.note,m.a back FROM link l JOIN user u ON u.id=l.b LEFT JOIN link m ON m.a=l.b AND m.b=l.a AND m.no=0 WHERE l.a=? AND l.no=0", id);
    const asked = this.sql("SELECT u.id,u.name,u.look,u.vis,u.seen,0 note FROM link l JOIN user u ON u.id=l.a LEFT JOIN link m ON m.a=l.b AND m.b=l.a WHERE l.b=? AND l.no=0 AND m.a IS NULL ORDER BY l.at DESC LIMIT 30", id);
    /* まだ承認していない相手には、今いるかどうかを教えない */
    const plain = u => { const c = card(u); return { id: c.id, name: c.name, look: c.look }; };
    return { friends: mine.filter(u => u.back).map(card), out: mine.filter(u => !u.back).map(plain), in: asked.map(plain), subs: this.sql("SELECT COUNT(*) c FROM sub WHERE user=?", id)[0].c, vapid: (await this.keys()).pub };
  }
  push(ids, msg) {
    if (!ids.length) return;
    const list = ids.flatMap(id => this.sql("SELECT * FROM sub WHERE user=?", id));
    if (!list.length) return;
    this.ctx.waitUntil((async () => {
      const k = await this.keys();
      await Promise.all(list.slice(0, 200).map(async s => {
        try { const r = await send(k, s, { ...msg, u: this.env.APP }, this.env.APP); if (r.status == 404 || r.status == 410) this.sql("DELETE FROM sub WHERE endpoint=?", s.endpoint); else if (!r.ok) console.log("push", r.status, (await r.text()).slice(0, 200)); } catch (e) { console.log("push", String(e)); }
      }));
    })());
  }
  sweep(now) {
    const old = now - 180 * DAY;
    this.sql("DELETE FROM link WHERE a IN (SELECT id FROM user WHERE seen<?) OR b IN (SELECT id FROM user WHERE seen<?)", old, old);
    this.sql("DELETE FROM sub WHERE user IN (SELECT id FROM user WHERE seen<?)", old);
    this.sql("DELETE FROM user WHERE seen<?", old);
    this.sql("DELETE FROM link WHERE no=1 AND at<?", now - 7 * DAY);
  }
}
