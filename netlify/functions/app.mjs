import { getStore } from "@netlify/blobs";
import crypto from "node:crypto";

const TOKEN = process.env.BOT_TOKEN;
const ADMIN = process.env.ADMIN_ID; // your numeric Telegram id: payout requests are sent here

/* ===== ECONOMY: edit carefully. Payouts must be smaller than your ad income! ===== */
const C = {
  COIN_INR: 0.005,      // value of 1 coin in INR (1000 coins = Rs 5)
  MIN_COINS: 10000,     // minimum coins to request a payout (= Rs 50)
  MAX_E: 10, E_MIN: 10, // max energy, minutes per +1 energy
  CHECKIN: [2, 4, 6, 8, 10, 12, 20],
  AD_COINS: 10, AD_MAX: 1,       // watch-an-ad bonus, times per day
  REFILL: 5, REFILL_MAX: 3,      // energy refill by ad, times per day
  REF: 20, REF_MAX: 50, JOIN: 20,
};
const SPIN = [0, 1, 1, 2, 2, 3, 5, 10], SPIN_W = [20, 25, 20, 15, 10, 5, 4, 1];
const SCR = [0, 1, 2, 5, 10], SCR_W = [50, 25, 15, 8, 2];
/* ================================================================================= */

const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json" } });
const day = (o = 0) => new Date(Date.now() - o * 864e5).toISOString().slice(0, 10);
const pick = (w) => { let r = Math.random() * w.reduce((a, b) => a + b, 0), i = 0; for (; i < w.length; i++) { r -= w[i]; if (r < 0) break; } return Math.min(i, w.length - 1); };

function verify(init) {
  if (!init || !TOKEN) return null;
  const p = new URLSearchParams(init);
  const hash = p.get("hash"); p.delete("hash");
  const str = [...p.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join("\n");
  const sec = crypto.createHmac("sha256", "WebAppData").update(TOKEN).digest();
  if (crypto.createHmac("sha256", sec).update(str).digest("hex") !== hash) return null;
  if (Date.now() / 1000 - Number(p.get("auth_date")) > 86400) return null;
  try { return { user: JSON.parse(p.get("user")), start: p.get("start_param") || "" }; } catch { return null; }
}

const fresh = () => ({ c: 0, e: C.MAX_E, t: Date.now(), st: 0, last: "", ad: { d: "", n: 0 }, rf: { d: "", n: 0 }, refs: 0, by: 0, joined: 0, req: 0 });

function regen(a) {
  const now = Date.now();
  if (a.e >= C.MAX_E) { a.t = now; return; }
  const n = Math.floor((now - a.t) / (C.E_MIN * 6e4));
  if (n > 0) { a.e = Math.min(C.MAX_E, a.e + n); a.t = a.e >= C.MAX_E ? now : a.t + n * C.E_MIN * 6e4; }
}

function view(a) {
  const today = day(), done = a.last === today;
  const nextIdx = a.last === day(1) ? a.st % 7 : 0;
  return {
    coins: a.c, energy: a.e, nextE: a.e >= C.MAX_E ? 0 : Math.max(0, a.t + C.E_MIN * 6e4 - Date.now()),
    doneCount: done ? ((a.st - 1) % 7) + 1 : nextIdx, cur: done ? -1 : nextIdx,
    adLeft: C.AD_MAX - (a.ad.d === today ? a.ad.n : 0), refillLeft: C.REFILL_MAX - (a.rf.d === today ? a.rf.n : 0),
    refs: a.refs, refCoins: a.refs * C.REF, joined: a.joined,
    cfg: { coinInr: C.COIN_INR, minCoins: C.MIN_COINS, maxE: C.MAX_E, checkin: C.CHECKIN, adCoins: C.AD_COINS, refill: C.REFILL, ref: C.REF, join: C.JOIN },
  };
}

async function tg(method, body) {
  try { await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); } catch {}
}

export default async (req) => {
  if (req.method !== "POST") return J({ ok: false }, 405);
  const b = await req.json().catch(() => ({}));
  const v = verify(b.initData);
  if (!v) return J({ ok: false, error: "Open this app inside Telegram" }, 401);
  const u = v.user, st = getStore("gamehub"), key = "u:" + u.id, today = day();
  let a = await st.get(key, { type: "json" });
  const isNew = !a;
  if (isNew) a = fresh();
  regen(a);
  const out = (extra = {}) => J({ ok: true, state: view(a), ...extra });
  const save = () => st.setJSON(key, a);

  if (b.action === "me") {
    if (isNew && v.start.startsWith("ref")) {
      const id = v.start.slice(3);
      if (/^\d+$/.test(id) && id !== String(u.id)) {
        const inv = await st.get("u:" + id, { type: "json" });
        if (inv && inv.refs < C.REF_MAX) { inv.refs++; inv.c += C.REF; a.by = id; await st.setJSON("u:" + id, inv); }
      }
    }
    await save(); return out();
  }
  if (b.action === "checkin") {
    if (a.last === today) return J({ ok: false, error: "Already claimed today" });
    const idx = a.last === day(1) ? a.st % 7 : 0, r = C.CHECKIN[idx];
    a.st = a.last === day(1) ? a.st + 1 : 1; a.last = today; a.c += r;
    await save(); return out({ reward: r });
  }
  if (b.action === "ad") {
    if (a.ad.d !== today) a.ad = { d: today, n: 0 };
    if (a.ad.n >= C.AD_MAX) return J({ ok: false, error: "Daily limit reached" });
    a.ad.n++; a.c += C.AD_COINS; await save(); return out({ reward: C.AD_COINS });
  }
  if (b.action === "refill") {
    if (a.rf.d !== today) a.rf = { d: today, n: 0 };
    if (a.rf.n >= C.REFILL_MAX) return J({ ok: false, error: "Daily limit reached" });
    a.rf.n++; a.e = Math.min(C.MAX_E, a.e + C.REFILL); await save(); return out();
  }
  if (b.action === "join") {
    if (a.joined) return J({ ok: false, error: "Already claimed" });
    a.joined = 1; a.c += C.JOIN; await save(); return out({ reward: C.JOIN });
  }
  if (b.action === "play") {
    if (a.e < 1) return J({ ok: false, error: "No energy left. Wait or refill." });
    a.e--;
    let res;
    if (b.game === "spin") { const i = pick(SPIN_W); res = { index: i, reward: SPIN[i] }; }
    else if (b.game === "scratch") {
      const r = SCR[pick(SCR_W)];
      const cells = r > 0 ? [r, r, r] : [1, 2, 5].sort(() => Math.random() - 0.5);
      res = { cells, reward: r };
    }
    else if (b.game === "guess") { const n = 1 + Math.floor(Math.random() * 5); res = { n, reward: n === Number(b.pick) ? 6 : 0 }; }
    else { a.e++; return J({ ok: false, error: "Bad game" }, 400); }
    a.c += res.reward; await save(); return out({ res });
  }
  if (b.action === "payout") {
    const upi = String(b.upi || "").trim();
    if (!/^[\w.\-]{2,}@[a-zA-Z]{2,}$/.test(upi)) return J({ ok: false, error: "Enter a valid UPI ID" });
    if (a.c < C.MIN_COINS) return J({ ok: false, error: `Minimum ${C.MIN_COINS} coins needed` });
    const coins = a.c, inr = (coins * C.COIN_INR).toFixed(2); a.c = 0; a.req++;
    await save();
    const id = Date.now() + "-" + u.id;
    await st.setJSON("pay:" + id, { user: u.id, name: u.first_name, upi, coins, inr, status: "pending" });
    if (ADMIN) await tg("sendMessage", { chat_id: ADMIN, text: `💸 Payout request\nUser: ${u.first_name} (@${u.username || "-"}) id ${u.id}\nCoins: ${coins}\nAmount: Rs ${inr}\nUPI: ${upi}\nRef: ${id}` });
    return out({ inr });
  }
  return J({ ok: false, error: "Bad request" }, 400);
};

export const config = { path: "/api/app" };
