// 쿠팡 파트너스 자동화: 연결(Open API 키) → 급상승 상품 리서치 → 기획 → 영상 제작(일괄 제작으로 넘김)
//
// ⚠ 쿠팡 파트너스 Open API는 한 시간에 약 30회를 넘게 부르면 계정이 24시간 정지되고, 세 번이면 영구 정지됩니다.
//    그래서 이 모듈은 모든 호출을 기록하고 "최근 1시간 20회"를 절대 넘지 않게 막습니다.
//
// "매출이 빠르게 느는 상품"은 쿠팡이 판매량을 공개하지 않으므로 다음으로 추정합니다.
//  1) 카테고리 베스트 순위 변화: 몇 시간~며칠 사이 순위가 크게 오른 상품, 새로 베스트에 들어온 상품
//  2) 골드박스(오늘의 특가) 포함 여부
//  3) 내 파트너스 링크로 최근 실제 주문이 늘어난 상품 (주문 리포트)
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { createHmac } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { CRED_DIR, DATA_DIR } from "./paths.js";
import { hasClaudeCredentials } from "./script.js";
import * as office from "./office.js";
import * as batch from "./batch.js";
import * as demo from "./coupangDemo.js";

const BASE = process.env.COUPANG_API_BASE || "https://api-gateway.coupang.com"; // 시험용으로 바꿀 수 있음
const API = "/v2/providers/affiliate_open_api/apis/openapi/v1";
const DIR = join(DATA_DIR, "coupang");
const SNAP_DIR = join(DIR, "snapshots");
const CRED_FILE = join(CRED_DIR, "coupang.json");
const LEDGER_FILE = join(DIR, "calls.json");
const SETTINGS_FILE = join(DIR, "settings.json");
const PRODUCED_FILE = join(DIR, "produced.json");

export const HOURLY_LIMIT = 20; // 쿠팡 기준(약 30회)보다 넉넉히 낮게
const MIN_GAP_MS = 1500;        // 호출 사이 최소 간격

export const CATEGORIES = {
  1013: "주방용품", 1014: "생활용품", 1016: "가전디지털", 1010: "뷰티", 1015: "홈인테리어",
  1017: "스포츠/레저", 1029: "반려동물용품", 1024: "헬스/건강식품", 1012: "식품", 1011: "출산/유아동",
  1020: "완구/취미", 1021: "문구/오피스", 1018: "자동차용품", 1001: "여성패션", 1002: "남성패션",
  1030: "유아동패션", 1019: "도서/음반/DVD", 1025: "국내여행", 1026: "해외여행",
};
const DEFAULT_CATEGORIES = [1013, 1014, 1016, 1010, 1015, 1017, 1029, 1024];

export const DEFAULT_SETTINGS = {
  categories: DEFAULT_CATEGORIES,
  useOrders: true,          // 내 주문 리포트도 참고 (호출 1회)
  track: { enabled: true, everyHours: 6 },              // 순위 기록 (추세 계산용)
  auto: {
    enabled: false, time: "10:00", count: 3,            // 매일 정해진 시간에 자동 제작
    tone: "friendly", duration: 30, voice: "ko-KR-SunHiNeural", rate: "+15%",
    aiImages: { mode: "add", kind: "lifestyle", count: 2 },
    upload: { mode: "none", synthetic: true, comment: true },
    instagram: false, tiktok: false,
  },
};

await mkdir(SNAP_DIR, { recursive: true });

// ---------------- 저장 도우미 ----------------
async function readJson(file, fallback) {
  try { return JSON.parse(await readFile(file, "utf8")); } catch { return fallback; }
}
const writeJson = (file, v) => writeFile(file, JSON.stringify(v, null, 2));

export async function getSettings() {
  const s = await readJson(SETTINGS_FILE, {});
  return { ...DEFAULT_SETTINGS, ...s, track: { ...DEFAULT_SETTINGS.track, ...s.track }, auto: { ...DEFAULT_SETTINGS.auto, ...s.auto } };
}
export async function saveSettings(patch = {}) {
  const cur = await getSettings();
  const next = { ...cur, ...patch, track: { ...cur.track, ...patch.track }, auto: { ...cur.auto, ...patch.auto } };
  next.categories = (next.categories || []).map(Number).filter((c) => CATEGORIES[c]).slice(0, 12);
  if (!next.categories.length) next.categories = DEFAULT_CATEGORIES;
  next.track.everyHours = Math.max(3, Math.min(24, +next.track.everyHours || 6));
  next.auto.count = Math.max(1, Math.min(10, +next.auto.count || 3));
  if (!/^\d{1,2}:\d{2}$/.test(next.auto.time)) next.auto.time = "10:00";
  await writeJson(SETTINGS_FILE, next);
  return next;
}

// ---------------- 연결 (Access Key · Secret Key · 채널 ID) ----------------
async function creds() {
  const c = await readJson(CRED_FILE, null);
  return c?.accessKey && c?.secretKey ? c : null;
}
export async function status() {
  const c = await creds();
  const led = await ledger();
  return {
    connected: Boolean(c),
    demo: Boolean(c?.demo),
    subId: c?.subId || "",
    keyHint: c ? c.accessKey.slice(0, 4) + "…" + c.accessKey.slice(-3) : "",
    verifiedAt: c?.verifiedAt || null,
    calls: { lastHour: led.calls.filter((t) => t > Date.now() - 3600_000).length, limit: HOURLY_LIMIT },
    lockedUntil: led.lockedUntil > Date.now() ? led.lockedUntil : null,
    lastResearch: (await latestSnapshot())?.ts || null,
    snapshots: (await listSnapshots()).length,
    running: busy,
  };
}
const origin = () => `http://localhost:${process.env.PORT || 3939}`;
/** 체험 모드 연결: 키 없이 가짜 데이터로 전체 흐름을 시연 */
export async function connectDemo() {
  await mkdir(CRED_DIR, { recursive: true });
  await writeJson(CRED_FILE, { accessKey: "demo-key", secretKey: "demo", subId: "demo", demo: true, verifiedAt: Date.now() });
  // 진짜 기록과 섞이지 않게 기존 기록을 비우고, 어제·일주일 전 기록을 미리 깔아 둠
  for (const f of await listSnapshots()) await unlink(join(SNAP_DIR, f)).catch(() => {});
  for (const snap of demo.seedSnapshots(demo.DEMO_CATEGORIES, origin())) await writeJson(join(SNAP_DIR, `${snap.ts}.json`), snap);
  await saveSettings({ categories: demo.DEMO_CATEGORIES });
  return status();
}
export const demoImage = demo.image;
export async function connect({ accessKey, secretKey, subId }) {
  accessKey = String(accessKey || "").trim(); secretKey = String(secretKey || "").trim(); subId = String(subId || "").trim();
  if (!accessKey || !secretKey) throw new Error("Access Key와 Secret Key를 모두 넣어 주세요");
  const c = { accessKey, secretKey, subId };
  // 진짜로 되는지 골드박스 1회 호출로 확인 (호출 1회 사용)
  await call("GET", "/products/goldbox", subId ? { subId, imageSize: "512x512" } : { imageSize: "512x512" }, null, c);
  await mkdir(CRED_DIR, { recursive: true });
  await writeJson(CRED_FILE, { ...c, verifiedAt: Date.now() });
  return status();
}
export async function disconnect() {
  const c = await creds();
  if (existsSync(CRED_FILE)) await unlink(CRED_FILE);
  if (c?.demo) for (const f of await listSnapshots()) await unlink(join(SNAP_DIR, f)).catch(() => {}); // 체험 기록 정리
}

// ---------------- 호출 기록 · 제한 ----------------
async function ledger() {
  const l = await readJson(LEDGER_FILE, { calls: [], lockedUntil: 0 });
  l.calls = (l.calls || []).filter((t) => t > Date.now() - 3600_000);
  return l;
}
/** 앞으로 n번 부를 수 있는지 (최근 1시간 기준) */
export async function budget() {
  if ((await creds())?.demo) return 999; // 체험 모드는 쿠팡을 부르지 않음
  const l = await ledger();
  if (l.lockedUntil > Date.now()) return 0;
  return Math.max(0, HOURLY_LIMIT - l.calls.length);
}
let lastCall = 0;
let chain = Promise.resolve();

function signedDate(d = new Date()) {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "").slice(2); // yyMMddTHHmmssZ
}
function query(qs = {}) {
  return Object.entries(qs).filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join("&");
}
export function authorization(method, path, qstr, accessKey, secretKey, now = new Date()) {
  const dt = signedDate(now);
  const sig = createHmac("sha256", secretKey).update(dt + method + path + qstr).digest("hex");
  return `CEA algorithm=HmacSHA256, access-key=${accessKey}, signed-date=${dt}, signature=${sig}`;
}

/** 쿠팡 파트너스 API 호출 (한 번에 하나씩, 기록 남김, 제한 넘으면 거절) */
function call(method, endpoint, qs, body, override) {
  const run = async () => {
    const c = override || (await creds());
    if (!c) throw new Error("쿠팡 파트너스가 연결되지 않았습니다");
    if (c.demo) { await new Promise((r) => setTimeout(r, 400)); return demo.respond(endpoint, origin()); }
    const l = await ledger();
    if (l.lockedUntil > Date.now()) throw new Error(`쿠팡 호출이 ${new Date(l.lockedUntil).toLocaleString("ko-KR")}까지 멈춰 있습니다 (제한 보호)`);
    if (l.calls.length >= HOURLY_LIMIT) throw new Error(`최근 1시간 쿠팡 호출 ${l.calls.length}회 — 계정 정지를 막기 위해 잠시 멈춥니다. 1시간 안에 다시 시도하세요.`);
    const wait = lastCall + MIN_GAP_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    const path = API + endpoint, qstr = query(qs);
    l.calls.push(Date.now());
    lastCall = Date.now();
    await writeJson(LEDGER_FILE, l);
    let r;
    try {
      r = await fetch(BASE + path + (qstr ? "?" + qstr : ""), {
        method,
        headers: { Authorization: authorization(method, path, qstr, c.accessKey, c.secretKey), "Content-Type": "application/json;charset=UTF-8" },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(20000),
      });
    } catch (e) {
      throw new Error("쿠팡 서버에 연결하지 못했습니다: " + e.message);
    }
    const j = await r.json().catch(() => ({}));
    const msg = (j.rMessage || j.message || "").trim();
    if (r.status === 429) {
      l.lockedUntil = Date.now() + 24 * 3600_000; // 쿠팡이 막았으면 우리도 하루 쉼
      await writeJson(LEDGER_FILE, l);
      throw new Error("쿠팡이 호출이 너무 많다고 막았습니다(429). 24시간 동안 자동으로 쉬겠습니다.");
    }
    if (r.status === 401) throw new Error("쿠팡 키가 맞지 않습니다 (Access Key·Secret Key 또는 컴퓨터 시계 확인)" + (msg ? `: ${msg}` : ""));
    if (r.status === 403) throw new Error("쿠팡이 거절했습니다. 파트너스에서 Open API 사용이 승인되었는지 확인하세요" + (msg ? `: ${msg}` : ""));
    if (!r.ok) throw new Error(`쿠팡 오류 ${r.status}${msg ? `: ${msg}` : ""}`);
    if (j.rCode !== undefined && String(j.rCode) !== "0") throw new Error(`쿠팡 오류 ${j.rCode}${msg ? `: ${msg}` : ""}`);
    return j.data;
  };
  const p = chain.then(run, run);
  chain = p.catch(() => {});
  return p;
}

// ---------------- 데이터 가져오기 ----------------
const norm = (x, extra = {}) => ({
  productId: String(x.productId ?? ""),
  name: x.productName || "",
  price: x.productPrice != null ? Number(x.productPrice) : null,
  image: x.productImage || "",
  url: x.productUrl || "",
  rank: x.rank != null ? Number(x.rank) : null,
  isRocket: Boolean(x.isRocket),
  isFreeShipping: Boolean(x.isFreeShipping),
  categoryName: x.categoryName || "",
  ...extra,
});
const kst = (d = new Date()) => new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 10).replace(/-/g, "");

async function fetchBest(catId, subId) {
  const data = await call("GET", `/products/bestcategories/${catId}`, { limit: 100, subId, imageSize: "512x512" });
  return (Array.isArray(data) ? data : []).map((x, i) => norm(x, { rank: x.rank != null ? Number(x.rank) : i + 1, categoryId: Number(catId), categoryName: CATEGORIES[catId] }));
}
async function fetchGoldbox(subId) {
  const data = await call("GET", "/products/goldbox", { subId, imageSize: "512x512" });
  return (Array.isArray(data) ? data : []).map((x) => norm(x));
}
async function fetchOrders() {
  const end = new Date(), start = new Date(end.getTime() - 13 * 86400_000);
  const data = await call("GET", "/reports/orders", { startDate: kst(start), endDate: kst(end), page: 0 });
  // 필드 이름이 문서와 다를 수 있어 넉넉하게 읽음
  return (Array.isArray(data) ? data : []).map((x) => ({
    date: String(x.date || x.orderDate || ""),
    productId: String(x.productId ?? x.itemId ?? ""),
    name: x.productName || x.itemName || "",
    qty: Number(x.quantity ?? x.orderCount ?? x.count ?? 1) || 1,
    gmv: Number(x.gmv ?? x.orderAmount ?? 0) || 0,
  })).filter((x) => x.productId || x.name);
}

// ---------------- 순위 기록 ----------------
async function listSnapshots() {
  return (await readdir(SNAP_DIR).catch(() => [])).filter((f) => f.endsWith(".json")).sort();
}
async function latestSnapshot() {
  const f = (await listSnapshots()).at(-1);
  return f ? readJson(join(SNAP_DIR, f), null) : null;
}
/** ms 이상 지난 것 중 가장 최근 기록 */
async function snapshotBefore(ts, ms) {
  const files = await listSnapshots();
  for (let i = files.length - 1; i >= 0; i--) {
    const t = +files[i].replace(".json", "");
    if (t <= ts - ms) return readJson(join(SNAP_DIR, files[i]), null);
  }
  return null;
}
async function pruneSnapshots() {
  const files = await listSnapshots();
  const cutoff = Date.now() - 21 * 86400_000;
  for (const f of files) if (+f.replace(".json", "") < cutoff) await unlink(join(SNAP_DIR, f)).catch(() => {});
}

let busy = false;
/**
 * 리서치 1회: 고른 카테고리 베스트 + 골드박스 (+ 내 주문) 를 가져와 기록하고 급상승 점수를 매김
 * 호출 수 = 카테고리 수 + 1 (+1)
 */
export async function research({ categories, useOrders, reason = "수동" } = {}) {
  if (busy) throw new Error("이미 리서치 중입니다");
  const c = await creds();
  if (!c) throw new Error("먼저 쿠팡 파트너스를 연결해 주세요");
  const s = await getSettings();
  const cats = (categories?.length ? categories : s.categories).map(Number).filter((x) => CATEGORIES[x]);
  const withOrders = useOrders ?? s.useOrders;
  const need = cats.length + 1 + (withOrders ? 1 : 0);
  const left = await budget();
  if (need > left) throw new Error(`이번 리서치에 쿠팡 호출 ${need}회가 필요한데, 지금은 ${left}회만 남았습니다 (1시간에 ${HOURLY_LIMIT}회 제한). 카테고리를 줄이거나 잠시 뒤에 하세요.`);

  busy = true;
  const t = office.task("coupang", `쿠팡 리서치 (${reason})`);
  try {
    const snap = { ts: Date.now(), categories: {}, goldbox: [], orders: [], errors: [] };
    let n = 0;
    for (const id of cats) {
      t.step(["scout"], `쿠팡 「${CATEGORIES[id]}」 베스트 살펴보는 중 (${++n}/${cats.length})`, Math.round((n / need) * 80));
      try { snap.categories[id] = await fetchBest(id, c.subId); } catch (e) {
        snap.errors.push(`${CATEGORIES[id]}: ${e.message}`);
        if (/429|멈춰|제한|키가|거절/.test(e.message)) throw e;
      }
    }
    t.step(["scout"], "골드박스(오늘의 특가) 확인 중", 85);
    try { snap.goldbox = await fetchGoldbox(c.subId); } catch (e) { snap.errors.push(`골드박스: ${e.message}`); }
    if (withOrders) {
      t.step(["analyst"], "내 파트너스 주문 실적 확인 중", 90);
      try { snap.orders = await fetchOrders(); } catch (e) { snap.errors.push(`주문 리포트: ${e.message}`); }
    }
    await writeJson(join(SNAP_DIR, `${snap.ts}.json`), snap);
    await pruneSnapshots();
    t.step(["analyst"], "순위 변화로 급상승 상품 계산 중", 95);
    const result = await rank(snap);
    const top = result.items[0];
    t.done(top ? `급상승 1위: 「${top.name.slice(0, 18)}」 (${top.reasons[0]})` : "상품을 찾지 못했어요");
    return result;
  } catch (e) {
    t.fail(e.message);
    throw e;
  } finally {
    busy = false;
  }
}

/** 최근 기록 기준 결과 (호출 없음) */
export async function latest() {
  const snap = await latestSnapshot();
  return snap ? rank(snap) : { ts: null, items: [], history: 0, errors: [] };
}

// ---------------- 급상승 점수 ----------------
async function rank(snap) {
  const day = await snapshotBefore(snap.ts, 18 * 3600_000);     // 약 하루 전
  const recent = await snapshotBefore(snap.ts, 4 * 3600_000);   // 몇 시간 전
  const week = await snapshotBefore(snap.ts, 5 * 86400_000);    // 약 일주일 전
  const produced = await readJson(PRODUCED_FILE, {});
  const gold = new Set(snap.goldbox.map((g) => g.productId));
  const prevRank = (old, catId, pid) => old?.categories?.[catId]?.find((x) => x.productId === pid)?.rank ?? null;

  // 내 주문: 최근 7일 vs 그 전 7일
  const cut = kst(new Date(snap.ts - 7 * 86400_000));
  const ord = {};
  for (const o of snap.orders || []) {
    const k = o.productId || o.name;
    ord[k] ||= { recent: 0, before: 0 };
    ord[k][o.date > cut ? "recent" : "before"] += o.qty;
  }

  const items = [];
  const seen = new Set();
  for (const [catId, list] of Object.entries(snap.categories)) {
    for (const p of list) {
      if (!p.productId || seen.has(p.productId)) continue;
      seen.add(p.productId);
      const reasons = [];
      let score = (101 - p.rank) * 0.25; // 지금 순위 자체도 조금 반영
      const base = day || recent;
      const r0 = prevRank(base, catId, p.productId);
      if (base) {
        const span = day ? "하루" : "몇 시간";
        if (r0 == null) { score += p.rank <= 30 ? 45 : 25; reasons.push(`${span} 사이 베스트 새로 진입 (${p.rank}위)`); }
        else if (r0 - p.rank > 0) { const up = r0 - p.rank; score += up * (day ? 1.2 : 1.6); reasons.push(`${span} 사이 ${r0}위 → ${p.rank}위 (${up}계단 ↑)`); }
        else if (r0 - p.rank < 0) { score -= (p.rank - r0) * 0.5; reasons.push(`${r0}위 → ${p.rank}위 (↓)`); }
        else reasons.push(`${p.rank}위 유지`);
      }
      const rw = prevRank(week, catId, p.productId);
      if (week && rw != null && rw - p.rank >= 15) { score += (rw - p.rank) * 0.5; reasons.push(`일주일 전 ${rw}위에서 꾸준히 상승`); }
      if (week && rw == null && base && r0 != null) { score += 10; reasons.push("이번 주 새로 뜬 상품"); }
      if (gold.has(p.productId)) { score += 15; reasons.push("골드박스 특가"); }
      const o = ord[p.productId] || ord[p.name];
      if (o?.recent) { score += Math.min(35, o.recent * 3 + Math.max(0, o.recent - o.before) * 4); reasons.push(`내 링크 주문 최근 7일 ${o.recent}건${o.before ? ` (그 전 ${o.before}건)` : ""}`); }
      if (!base) reasons.unshift(`${CATEGORIES[catId]} 베스트 ${p.rank}위`);
      if (p.isRocket) score += 2;
      items.push({ ...p, categoryName: CATEGORIES[catId], prevRank: r0, score: Math.round(score * 10) / 10, reasons, goldbox: gold.has(p.productId), produced: produced[p.productId] || null });
    }
  }
  // 베스트에 없는 골드박스 상품도 후보로
  for (const g of snap.goldbox) {
    if (!g.productId || seen.has(g.productId)) continue;
    items.push({ ...g, categoryName: g.categoryName || "골드박스", rank: null, prevRank: null, score: 12, reasons: ["골드박스 특가 (오늘만)"], goldbox: true, produced: produced[g.productId] || null });
  }
  items.sort((a, b) => b.score - a.score);
  const files = await listSnapshots();
  return {
    ts: snap.ts,
    history: files.length,
    trendReady: Boolean(day || recent),
    compared: day ? "하루 전" : recent ? "몇 시간 전" : null,
    errors: snap.errors || [],
    items: items.slice(0, 120),
  };
}

// ---------------- 기획 ----------------
const PlanSchema = z.object({
  plans: z.array(z.object({
    productId: z.string(),
    shortName: z.string().describe("영상에 쓸 짧은 상품명(20자 이내, 브랜드·용량 등 군더더기 제거)"),
    angle: z.string().describe("이 상품을 어떤 관점으로 팔지 한 줄"),
    target: z.string().describe("주요 타깃 고객"),
    hook: z.string().describe("첫 2초 훅 문구(15자 이내)"),
    features: z.array(z.string()).describe("영상에서 말할 장점 3~4개. 상품명에서 확실히 알 수 있는 것만"),
    tone: z.enum(["friendly", "review", "urgent", "info"]),
  })),
});

/** 고른 상품들의 영상 기획 (Claude 연결 시 AI, 아니면 규칙 기반) */
export async function plan(products) {
  const t = office.task("script", `쿠팡 상품 ${products.length}개 기획`);
  try {
    t.step(["writer"], hasClaudeCredentials() ? `Claude로 상품 ${products.length}개 기획 중` : `상품 ${products.length}개 기획 중`);
    let plans = null;
    if (hasClaudeCredentials()) {
      try { plans = await claudePlan(products); } catch (e) { console.error("[coupang] 기획 실패, 기본 기획 사용:", e.message); }
    }
    const out = products.map((p) => ({ ...ruleBasedPlan(p), ...(plans?.find((x) => x.productId === p.productId) || {}), productId: p.productId }));
    t.done(`상품 ${out.length}개 기획 완료! 이대로 만들어요.`);
    return out;
  } catch (e) {
    t.fail(e.message);
    throw e;
  }
}

async function claudePlan(products) {
  const client = new Anthropic();
  const list = products.map((p) => `- productId: ${p.productId}\n  상품명: ${p.name}\n  가격: ${p.price ?? "?"}원\n  카테고리: ${p.categoryName}\n  로켓배송: ${p.isRocket ? "예" : "아니오"}\n  최근 흐름: ${(p.reasons || []).join(", ")}`).join("\n");
  const r = await client.messages.parse({
    model: process.env.CLAUDE_MODEL || "claude-opus-5-5",
    max_tokens: 8000,
    output_config: { effort: "low", format: zodOutputFormat(PlanSchema) },
    messages: [{
      role: "user",
      content: `당신은 쿠팡 파트너스 쇼핑 쇼츠 기획자입니다. 아래 상품마다 30초 세로 쇼츠 기획을 세우세요.

${list}

규칙:
- 상품명·카테고리에서 확실히 알 수 있는 사실만 장점으로 쓰세요. 용량·성능 수치, 효능, "최저가" 같은 단정은 상품명에 있을 때만.
- "최근 흐름"은 '요즘 많이 찾는', '인기 급상승' 정도로만 활용하고 순위 숫자를 지어내지 마세요.
- 건강식품은 질병 치료·예방 효과를 말하지 마세요.
- productId는 그대로 돌려주세요.`,
    }],
  });
  if (r.stop_reason === "refusal") throw new Error("모델이 거절했습니다");
  return r.parsed_output?.plans || null;
}

function shortName(n = "") {
  return n.replace(/\[[^\]]*\]|\([^)]*\)/g, " ").replace(/\s*,.*$/, "").replace(/\s+\d+(개|팩|세트|매|입|ea|EA)\b.*$/, "").replace(/\s+/g, " ").trim().slice(0, 22) || n.slice(0, 22);
}
function ruleBasedPlan(p) {
  // Claude 없이 만들 때: 상품명·가격·배송처럼 확실한 사실만 씀 (카테고리로 장점을 짐작하지 않음)
  const name = shortName(p.name);
  const rising = (p.reasons || []).some((r) => /↑|진입|상승/.test(r));
  const feats = [
    `요즘 쿠팡 ${p.categoryName || ""}에서 ${rising ? "인기 급상승 중" : "많이 찾는 상품"}`.replace(/\s+/g, " "),
    p.price != null ? `${Number(p.price).toLocaleString("ko-KR")}원에 구매 가능` : null,
    p.isRocket ? "로켓배송으로 빠르게 받아요" : p.isFreeShipping ? "무료배송" : null,
    p.goldbox ? "오늘의 골드박스 특가" : null,
    "상세 구성과 후기는 링크에서 확인하세요",
  ].filter(Boolean).slice(0, 4);
  return {
    shortName: name,
    angle: `요즘 많이 찾는 ${p.categoryName || ""} 인기 상품 소개`.replace(/\s+/g, " "),
    target: "",
    hook: rising ? "요즘 이거 난리예요" : "요즘 다들 이거 사요",
    features: feats,
    tone: p.goldbox ? "urgent" : "friendly",
  };
}

// ---------------- 제작 (일괄 제작으로 넘김) ----------------
/** 기획된 상품들을 일괄 제작용 상품 목록으로 바꿈 */
export function toBatchProducts(products, plans) {
  return products.map((p, i) => {
    const pl = plans.find((x) => x.productId === p.productId) || ruleBasedPlan(p);
    return {
      row: i + 1,
      name: pl.shortName || shortName(p.name),
      price: p.price != null ? `${Number(p.price).toLocaleString("ko-KR")}원` : "",
      features: (pl.features || []).join("\n"),
      target: pl.target || "",
      affiliateLink: p.url,
      url: "", // 쿠팡 페이지는 자동 분석을 막아 두었으므로 API 정보만 씀
      images: p.image ? [p.image] : [],
      description: [`원래 상품명: ${p.name}`, `기획: ${pl.angle}`, `첫 훅 아이디어: ${pl.hook}`, p.reasons?.length ? `요즘 흐름: ${p.reasons.join(", ")}` : ""].filter(Boolean).join("\n"),
      tone: pl.tone || "",
      sceneCount: 0,
      privacy: "",
      publishAt: "",
      warnings: [],
      coupang: { productId: p.productId },
    };
  });
}
export async function markProduced(products, batchId) {
  const m = await readJson(PRODUCED_FILE, {});
  for (const p of products) m[p.productId] = { at: Date.now(), batchId, name: p.name };
  await writeJson(PRODUCED_FILE, m);
}

/**
 * 고른 상품(productId 목록)을 기획하고 바로 일괄 제작 시작
 * opts: 일괄 제작 설정 (tone, duration, voice, rate, aiImages, upload, instagram, tiktok, referenceId)
 */
export async function produce({ productIds = [], plans: given, opts = {} } = {}) {
  const cur = await latest();
  const pick = productIds.map(String).map((id) => cur.items.find((x) => x.productId === id)).filter(Boolean);
  if (!pick.length) throw new Error("만들 상품을 골라 주세요 (먼저 리서치가 필요합니다)");
  if (pick.length > 10) throw new Error("한 번에 10개까지만 만들 수 있어요");
  const plans = given?.length ? given : await plan(pick);
  const products = toBatchProducts(pick, plans);
  const a = { ...DEFAULT_SETTINGS.auto, ...opts };
  const settings = {
    referenceId: a.referenceId || "",
    tone: a.tone, duration: +a.duration || 30, voice: a.voice, rate: a.rate,
    aiImages: a.aiImages,
    upload: a.upload,
    instagram: { enabled: Boolean(a.instagram), comment: true, shareToFeed: true },
    tiktok: { enabled: Boolean(a.tiktok) },
  };
  const b = batch.startBatch({ products, files: {}, settings, label: `쿠팡 급상승 상품 ${products.length}개` });
  await markProduced(pick, b.id);
  return { id: b.id, plans };
}

// ---------------- 자동 실행 (앱이 켜져 있는 동안) ----------------
let timer = null;
let lastAutoDay = "";
const log = (...a) => console.log("[쿠팡 자동]", ...a);

async function tick() {
  if (busy || !(await creds())) return;
  const s = await getSettings();
  const now = new Date();
  const snap = await latestSnapshot();
  const age = snap ? now - snap.ts : Infinity;

  // 1) 순위 기록: 정해진 간격마다 (추세 계산의 재료)
  if (s.track.enabled && age > s.track.everyHours * 3600_000) {
    const need = s.categories.length + 1 + (s.useOrders ? 1 : 0);
    if ((await budget()) >= need) {
      try { await research({ reason: "자동 순위 기록" }); } catch (e) { log("순위 기록 실패:", e.message); }
    }
    return;
  }

  // 2) 매일 정해진 시간에 급상승 상품 자동 제작
  const [hh, mm] = s.auto.time.split(":").map(Number);
  const today = now.toLocaleDateString("sv-SE");
  const state = await readJson(join(DIR, "auto.json"), {});
  if (!s.auto.enabled || state.lastDay === today || lastAutoDay === today) return;
  if (now.getHours() * 60 + now.getMinutes() < hh * 60 + mm) return;
  lastAutoDay = today;
  await writeJson(join(DIR, "auto.json"), { lastDay: today });
  try {
    // 기록이 2시간 넘게 지났으면 새로 리서치
    let r = age > 2 * 3600_000 ? await research({ reason: "매일 자동 제작" }) : await latest();
    const fresh = r.items.filter((x) => !x.produced && x.image && x.url).slice(0, s.auto.count);
    if (!fresh.length) { office.say("director", "오늘은 새로 만들 쿠팡 상품이 없네요."); return; }
    office.say("director", `오늘의 쿠팡 급상승 상품 ${fresh.length}개, 자동으로 만들어요!`);
    const out = await produce({ productIds: fresh.map((x) => x.productId), opts: s.auto });
    await writeJson(join(DIR, "auto.json"), { lastDay: today, batchId: out.id, at: Date.now() });
  } catch (e) {
    log("자동 제작 실패:", e.message);
    office.say("director", `쿠팡 자동 제작 실패: ${e.message}`);
  }
}
export function startScheduler() {
  if (timer || process.env.COUPANG_NO_SCHEDULER) return;
  timer = setInterval(() => tick().catch((e) => log(e.message)), 60_000);
  timer.unref?.();
  setTimeout(() => tick().catch((e) => log(e.message)), 15_000).unref?.();
}
export async function autoState() {
  return readJson(join(DIR, "auto.json"), {});
}
