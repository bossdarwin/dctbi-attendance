// Shared by the phone app, the QR screen and the Boss page.
window.DCT = (() => {
"use strict";
const CFG = window.DCTBI_CONFIG || {}, TZ = "Asia/Manila", SLOT = 20000;
const POSES = ["Thumbs up 👍", "Peace sign ✌️", "Raise your right hand ✋", "Touch your chin",
  "Point at the camera 👉", "Hand on your head", "Show 3 fingers", "OK sign 👌"];
const $ = (id) => document.getElementById(id);
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2, 12));
const fmtTime = (ms, sec) => new Date(ms).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit", second: sec ? "2-digit" : undefined });
const fmtDate = (ms) => new Date(ms).toLocaleDateString("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric" });
function msg(el, text, kind) { el.textContent = text || ""; el.className = "msg " + (kind || ""); }
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }

// ---------- small database on the device (records survive a restart) ----------
function store(name) {
  let dbp;
  const db = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open(name, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore("records", { keyPath: "id" }); r.result.createObjectStore("kv"); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const tx = async (s, mode, fn) => { const d = await db(); return new Promise((res, rej) => {
    const t = d.transaction(s, mode), q = fn(t.objectStore(s));
    t.oncomplete = () => res(q.result); t.onerror = t.onabort = () => rej(t.error || q.error);
  }); };
  return {
    get: (k) => tx("kv", "readonly", (s) => s.get(k)), set: (k, v) => tx("kv", "readwrite", (s) => s.put(v, k)),
    del: (k) => tx("kv", "readwrite", (s) => s.delete(k)), put: (r) => tx("records", "readwrite", (s) => s.put(r)),
    drop: (id) => tx("records", "readwrite", (s) => s.delete(id)), all: () => tx("records", "readonly", (s) => s.getAll())
  };
}

// ---------- talking to the Google script ----------
async function post(payload) {
  if (!CFG.SCRIPT_URL || CFG.SCRIPT_URL.indexOf("http") !== 0) throw new Error("NO_URL");
  const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 45000), t0 = Date.now();
  try {
    const res = await fetch(CFG.SCRIPT_URL, { method: "POST", body: JSON.stringify(payload),
      headers: { "Content-Type": "text/plain;charset=utf-8" }, signal: ctrl.signal });
    const out = await res.json();
    if (typeof out.serverTime === "number") out.offset = Math.round((t0 + Date.now()) / 2 - out.serverTime);
    return out;
  } finally { clearTimeout(timer); }
}

// Sends every waiting record, oldest first. A record is only marked sent when Google says so.
let syncing = false;
async function sync(db, done) {
  if (syncing || !navigator.onLine) return;
  syncing = true;
  try {
    const waiting = (await db.all()).filter((r) => r.status === "waiting").sort((a, b) => a.phoneTime - b.phoneTime);
    for (const r of waiting) {
      let res;
      try { const { status, tries, flag, ...rec } = r; res = await post({ action: "punch", record: rec, phoneNow: Date.now() }); }
      catch (e) { break; } // lost connection: try again later
      if (typeof res.offset === "number") await db.set("offset", res.offset);
      if (res.ok) { r.status = "sent"; r.flag = res.flag || ""; if (res.place) r.place = res.place; delete r.pin; }
      else if (res.error === "BAD_PIN" || res.error === "BAD_DATA") { r.status = "rejected"; r.flag = res.message || res.error; delete r.pin; }
      else r.tries = (r.tries || 0) + 1; // server busy: keep waiting
      await db.put(r);
    }
  } finally { syncing = false; if (done) done(); }
}

// ---------- QR code: "place + time + seal" ----------
async function seal(secret, text) {
  const enc = new TextEncoder(), key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(text)));
  return Array.from(sig, (x) => x.toString(16).padStart(2, "0")).join("").slice(0, 20);
}
async function token(kind, kiosk, now) {
  const t = kind + "|" + kiosk.id + "|" + Math.floor(now / SLOT);
  return t + "|" + await seal(kiosk.secret, t);
}
const tokenTime = (t) => { const m = /^DCT1\|K[A-Z0-9]{5}\|(\d{6,12})\|[0-9a-f]{20}$/.exec(t); return m ? Number(m[1]) * SLOT : null; };

// ---------- camera ----------
function buildCam(tip, frame, buttons) {
  const c = el("div", "cam show"), v = el("video"), t = el("div", "tip", tip[0]), bar = el("div", "bar");
  v.playsInline = v.muted = v.autoplay = true; t.append(el("small", "", tip[1]));
  c.append(v, t); if (frame) c.append(el("div", "frame"));
  const bs = buttons.map(([text, cls]) => { const b = el("button", cls, text); bar.append(b); return b; });
  c.append(bar); document.body.append(c);
  let stream = null, closed = false;
  return { v, t, bs,
    async start(facing, w) {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: w } }, audio: false });
      if (closed) return s.getTracks().forEach((x) => x.stop());
      stream = s; v.srcObject = s;
    },
    close() { closed = true; if (stream) stream.getTracks().forEach((x) => x.stop()); c.remove(); } };
}
function shrink(src, w, h) {
  const k = Math.min(1, 320 / w), c = document.createElement("canvas");
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  c.getContext("2d").drawImage(src, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.6); // about 10–25 KB
}
function selfie(pose) {
  return new Promise((resolve) => {
    const cam = buildCam(["Pose: " + pose, "Face the camera and do this pose"], false, [["Cancel", "ghost"], ["Take selfie", "primary"]]);
    cam.v.className = "mirror";
    const end = (x) => { cam.close(); resolve(x); };
    cam.bs[0].onclick = () => end(null);
    cam.bs[1].onclick = () => { if (cam.v.videoWidth) end(shrink(cam.v, cam.v.videoWidth, cam.v.videoHeight)); };
    cam.start("user", 960).catch(() => end("NO_CAMERA"));
  });
}

return { CFG, SLOT, POSES, $, uid, fmtTime, fmtDate, msg, el, store, post, sync, token, tokenTime, buildCam, selfie,
  pose: () => POSES[Math.floor(Math.random() * POSES.length)] };
})();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
