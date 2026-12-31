/* Web Push（RFC 8291 の暗号化と、RFC 8292 の VAPID 署名） */
const te = new TextEncoder();
export const b64 = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const unb64 = s => Uint8Array.from(atob(String(s).replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
const hmac = async (key, data) => new Uint8Array(await crypto.subtle.sign("HMAC", await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]), data));

export async function newKeys() {
  const k = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  return { pub: b64(await crypto.subtle.exportKey("raw", k.publicKey)), jwk: await crypto.subtle.exportKey("jwk", k.privateKey) };
}

export async function encrypt(sub, text) {
  const ua = unb64(sub.p256dh), auth = unb64(sub.auth), salt = crypto.getRandomValues(new Uint8Array(16));
  const me = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]), pub = new Uint8Array(await crypto.subtle.exportKey("raw", me.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", ua, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, me.privateKey, 256));
  const ikm = await hmac(await hmac(auth, secret), cat(te.encode("WebPush: info\0"), ua, pub, new Uint8Array([1])));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, te.encode("Content-Encoding: aes128gcm\0\x01"))).slice(0, 16), nonce = (await hmac(prk, te.encode("Content-Encoding: nonce\0\x01"))).slice(0, 12);
  const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes, cat(te.encode(text), new Uint8Array([2]))));
  return cat(salt, new Uint8Array([0, 0, 16, 0, pub.length]), pub, body);
}

export async function vapid(keys, endpoint, contact) {
  const part = o => b64(te.encode(JSON.stringify(o))), head = part({ typ: "JWT", alg: "ES256" }) + "." + part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: contact });
  const k = await crypto.subtle.importKey("jwk", keys.jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  return `vapid t=${head}.${b64(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, k, te.encode(head)))}, k=${keys.pub}`;
}

/* 通知の送り先は、ブラウザ会社の決まった所だけ */
export const okEndpoint = s => { try { const u = new URL(s); return u.protocol == "https:" && !u.port && s.length < 1000 && /(^|\.)(fcm\.googleapis\.com|push\.apple\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/.test(u.hostname); } catch { return false; } };

export async function send(keys, sub, msg, contact) {
  return fetch(sub.endpoint, { method: "POST", headers: { Authorization: await vapid(keys, sub.endpoint, contact), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "1800", Urgency: "high", ...(msg.tag ? { Topic: msg.tag } : {}) }, body: await encrypt(sub, JSON.stringify(msg)) });
}
