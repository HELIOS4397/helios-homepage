// CSV 일괄 제작: 상품 여러 개를 한 번에 대본 → 영상 → (선택) 유튜브 업로드
import { mkdir, writeFile, readFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, basename } from "node:path";
import { randomUUID } from "node:crypto";
import { scrapeProduct } from "./scrape.js";
import { generateScript } from "./script.js";
import { listPatterns, getPattern } from "./references.js";
import { WORK, OUTPUT, fetchImages, produceShort, uploadToYouTube, uploadToInstagram, uploadToTikTok, affiliateComment } from "./pipeline.js";
import { buildPrompts, generate as generateImages } from "./imagegen.js";
import * as office from "./office.js";

const BATCH_DIR = join(WORK, "batches");
await mkdir(BATCH_DIR, { recursive: true });

// ---------------- CSV ----------------
/** 엑셀 "CSV(쉼표로 분리)"는 한글이 CP949(EUC-KR)로 저장되므로 자동 판별 */
export function decodeCsv(buf) {
  let text = new TextDecoder("utf-8").decode(buf);
  if (text.includes("\uFFFD")) {
    try {
      text = new TextDecoder("euc-kr").decode(buf);
    } catch {}
  }
  return text.replace(/^\uFEFF/, "");
}

/** RFC 4180 CSV 파서 (따옴표 안 쉼표·줄바꿈 지원) */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') (field += '"'), i++;
      else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ",") row.push(field), (field = "");
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field || row.length) row.push(field), rows.push(row);
  return rows.filter((r) => r.some((v) => v.trim()));
}

const HEADERS = {
  상품명: "name", 제품명: "name", name: "name",
  가격: "price", price: "price",
  특징: "features", 셀링포인트: "features", 핵심특징: "features", features: "features",
  타깃: "target", 타겟: "target", 타깃고객: "target", target: "target",
  제휴링크: "affiliateLink", 구매링크: "affiliateLink", 링크: "affiliateLink", affiliatelink: "affiliateLink", affiliate_link: "affiliateLink",
  상품url: "url", 상품주소: "url", 상품페이지: "url", url: "url",
  이미지: "images", 이미지파일: "images", images: "images",
  설명: "description", 상세설명: "description", description: "description",
  말투: "tone", tone: "tone",
  공식: "reference", 레퍼런스: "reference", reference: "reference",
  장면수: "sceneCount", scenecount: "sceneCount",
  공개범위: "privacy", 업로드: "privacy", privacy: "privacy",
  예약공개: "publishAt", 예약: "publishAt", publishat: "publishAt", publish_at: "publishAt",
};
const TONES = { 친근: "friendly", 추천: "friendly", 후기: "review", 솔직: "review", 홈쇼핑: "urgent", 긴박: "urgent", 정보: "info", 차분: "info" };
const PRIVACY = { 비공개: "private", 일부공개: "unlisted", 공개: "public", 안함: "none", 없음: "none" };

export const TEMPLATE_CSV =
  "\uFEFF상품명,가격,특징,타깃,제휴링크,상품URL,이미지,설명,말투,공식,공개범위,예약공개\n" +
  '무선 텀블러 블렌더,"29,900원",USB-C 충전 | 30초 스무디 | 물로 10초 세척,바쁜 직장인,https://link.coupang.com/a/예시1,,blender1.jpg | blender2.jpg,,친근,결과 먼저 보여주기,비공개,\n' +
  '실리콘 주방 집게,"3,900원",열에 강함 | 미끄럼 방지 | 식세기 가능,자취생,https://link.coupang.com/a/예시2,,https://example.com/tongs.jpg,,홈쇼핑,가격 반전,,\n' +
  "접이식 캠핑 의자,,초경량 900g | 5초 설치,캠린이,https://link.coupang.com/a/예시3,https://www.example-shop.com/product/123,,,후기,,일부공개,2026-12-24 18:00\n";

/** CSV → 상품 목록 + 검증 */
export async function parseProducts(buf, uploadedNames = []) {
  const table = parseCsv(decodeCsv(buf));
  if (table.length < 2) throw new Error("CSV에 머리글과 상품이 1줄 이상 있어야 합니다");
  const keys = table[0].map((h) => HEADERS[h.trim().toLowerCase().replace(/\s+/g, "")] || null);
  if (!keys.includes("name") && !keys.includes("url")) {
    throw new Error("머리글에 '상품명' 또는 '상품URL' 열이 필요합니다. 양식을 내려받아 사용해 주세요.");
  }
  const { presets, saved } = await listPatterns();
  const patterns = [...presets, ...saved];
  const names = new Set(uploadedNames.map((n) => basename(n).toLowerCase()));

  return table.slice(1).map((cells, i) => {
    const r = {};
    keys.forEach((k, j) => k && cells[j]?.trim() && (r[k] = cells[j].trim()));
    const p = {
      row: i + 2,
      name: r.name || "",
      price: r.price || "",
      features: (r.features || "").split(/\s*[|;]\s*|\n/).filter(Boolean).join("\n"),
      target: r.target || "",
      affiliateLink: r.affiliateLink || "",
      url: r.url || "",
      images: (r.images || "").split(/\s*[|;]\s*|\n/).filter(Boolean),
      description: r.description || "",
      tone: TONES[Object.keys(TONES).find((k) => (r.tone || "").includes(k))] || (r.tone in { friendly: 1, review: 1, urgent: 1, info: 1 } ? r.tone : ""),
      sceneCount: +r.sceneCount || 0,
      privacy: PRIVACY[(r.privacy || "").replace(/\s/g, "")] || (["private", "unlisted", "public"].includes(r.privacy) ? r.privacy : ""),
      publishAt: parseLocalDate(r.publishAt),
      warnings: [],
    };
    if (r.reference) {
      const ref = patterns.find((x) => x.id === r.reference || x.name === r.reference) ||
        patterns.find((x) => x.name.replace(/\s/g, "").includes(r.reference.replace(/\s/g, "")));
      if (ref) p.referenceId = ref.id;
      else p.warnings.push(`공식 '${r.reference}'을(를) 찾지 못해 공통 설정을 사용`);
    }
    if (r.publishAt && !p.publishAt) p.warnings.push(`예약공개 '${r.publishAt}' 형식 오류 (예: 2026-12-24 18:00)`);
    if (!p.name && !p.url) p.errors = ["상품명 또는 상품URL 필요"];
    const local = p.images.filter((x) => !/^https?:\/\//i.test(x));
    const missing = local.filter((x) => !names.has(basename(x).toLowerCase()));
    if (missing.length) p.warnings.push(`이미지 파일 없음: ${missing.join(", ")} (함께 선택해 주세요)`);
    if (!p.images.length && !p.url) p.warnings.push("이미지·상품URL이 없음 → 건너뜀 (ChatGPT 이미지 '없는 상품만'을 고르면 AI로 만듦)");
    return p;
  });
}

function parseLocalDate(s) {
  if (!s) return "";
  const m = String(s).match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?/);
  if (!m) return "";
  const [y, mo, da, h, mi] = [+m[1], +m[2], +m[3], +(m[4] ?? 9), +(m[5] ?? 0)];
  const d = new Date(y, mo - 1, da, h, mi);
  // 13월 45일처럼 넘친 날짜를 자동으로 넘기지 않도록 그대로인지 확인
  if (isNaN(d) || d.getMonth() !== mo - 1 || d.getDate() !== da || h > 23 || mi > 59) return "";
  return d.toISOString();
}

// ---------------- 실행 ----------------
const batches = new Map();

/**
 * @param {object} o
 * @param {object[]} o.products   parseProducts 결과
 * @param {Record<string,string>} o.files  업로드한 이미지 파일명(소문자) → 경로
 * @param {object} o.settings     { voice, rate, tone, referenceId, duration, sceneCount, bgm,
 *                                  upload: { mode, startAt, intervalHours, synthetic, comment } }
 */
export function startBatch({ products, files, settings, label }) {
  const id = "b" + randomUUID().slice(0, 7);
  const b = {
    id,
    status: "running",
    createdAt: Date.now(),
    settings: { ...settings, bgm: settings.bgm ? "(업로드됨)" : "" },
    ...(label && { label }),
    items: products.map((p, i) =>
      office.track(
        {
          row: p.row,
          name: p.name || p.url,
          status: p.errors ? "error" : "waiting",
          progress: 0,
          message: p.errors ? p.errors.join(", ") : "대기 중",
        },
        { kind: "batch", title: `[${i + 1}/${products.length}] ${p.name || "상품"}` }
      )
    ),
  };
  office.say("director", `${label || `CSV 일괄 제작 ${products.length}개`} 들어왔어요! 하나씩 갑니다.`);
  batches.set(id, b);
  run(b, products, files, settings).catch((e) => {
    b.status = "error";
    b.message = e.message;
  });
  return b;
}

async function run(b, products, files, s) {
  const up = s.upload || { mode: "none" };
  let uploadIndex = 0;
  let uploadBlocked = "";
  let igBlocked = "";
  let ttBlocked = "";
  let aiBlocked = "";

  for (let i = 0; i < products.length; i++) {
    const p = products[i];
    const it = b.items[i];
    if (b.cancelled) break;
    if (it.status === "error") continue;
    const set = (status, message, progress) => Object.assign(it, { status, message, ...(progress != null && { progress }) });
    const jobDir = join(WORK, `${b.id}_${i}`);
    try {
      // 1) 상품 페이지 분석으로 빈 칸 채우기
      const product = { ...p };
      let scrapedImages = [];
      if (p.url && (!p.name || !p.images.length || !p.price)) {
        set("scraping", "상품 페이지 분석 중", 2);
        try {
          const sc = await scrapeProduct(p.url);
          product.name ||= sc.name;
          product.price ||= sc.price;
          product.description ||= sc.description;
          scrapedImages = sc.images || [];
        } catch (e) {
          it.warning = `페이지 분석 실패: ${e.message}`;
        }
      }
      it.name = product.name || it.name;

      // 2) 이미지 모으기 (업로드한 파일 → 이미지 URL → 페이지 이미지)
      set("images", "이미지 준비 중", 5);
      const dir = join(jobDir, "uploads");
      const local = p.images.filter((x) => !/^https?:\/\//i.test(x)).map((x) => files[basename(x).toLowerCase()]).filter(Boolean);
      const remote = p.images.filter((x) => /^https?:\/\//i.test(x));
      let images = [...local, ...(await fetchImages(remote, dir, "img"))];
      if (!images.length) images = await fetchImages(scrapedImages.slice(0, 6), dir, "page");

      // 2-1) ChatGPT(Codex CLI) 이미지: 없는 상품만 / 모든 상품에 연출 컷 추가
      const ai = s.aiImages;
      if (ai && ai.mode !== "none" && !aiBlocked && (ai.mode === "add" || !images.length)) {
        set("images", "ChatGPT로 이미지 만드는 중", 6);
        try {
          const items = buildPrompts({
            product,
            kind: ai.kind || "lifestyle",
            count: Math.min(3, +ai.count || 2),
            hasRef: images.length > 0,
          });
          const made = await generateImages({
            items,
            refs: ai.kind === "problem" ? [] : images.slice(0, 1),
            outDir: join(jobDir, "ai"),
            onProgress: (_pct, m) => set("images", m, 6),
          });
          images = [...images, ...made.map((m) => m.file)];
          it.aiImages = made.length;
        } catch (e) {
          const w = `AI 이미지 실패: ${e.message}`;
          it.warning = [it.warning, w].filter(Boolean).join(" / ");
          // 로그인·설치·한도 문제는 다음 상품도 똑같이 실패하므로 그만 시도
          if (/로그인|설치|한도|사용할 수 없습니다/.test(e.message)) aiBlocked = e.message;
        }
      } else if (ai && ai.mode !== "none" && aiBlocked && (ai.mode === "add" || !images.length)) {
        it.warning = [it.warning, `AI 이미지 건너뜀: ${aiBlocked}`].filter(Boolean).join(" / ");
      }
      if (!images.length) throw new Error("사용할 이미지가 없습니다 (이미지 열 또는 상품URL 확인)");

      // 3) 대본
      set("script", "AI 대본 작성 중", 10);
      const reference = await getPattern(p.referenceId || s.referenceId);
      const script = await generateScript({
        ...product,
        tone: p.tone || s.tone || "friendly",
        sceneCount: p.sceneCount || +s.sceneCount || 0,
        duration: +s.duration || 30,
        imageCount: images.length,
        reference,
      });
      if (script.warning) it.warning = script.warning;

      // 4) 렌더링
      const made = await produceShort({
        id: `${b.id}-${i + 1}`,
        jobDir,
        images,
        script,
        product: { name: product.name, price: product.price, affiliateLink: product.affiliateLink, url: product.url },
        bgm: s.bgmPath,
        voice: s.voice,
        rate: s.rate,
        onProgress: (pct, m) => set("render", m, 12 + Math.round(pct * 0.73)),
      });
      Object.assign(it, { base: made.base, video: made.video, duration: made.duration });
      if (made.warning) it.warning = [it.warning, made.warning].filter(Boolean).join(" / ");

      // 5) 업로드: 유튜브 → 인스타 → 틱톡. 플랫폼별 결과를 모아 한 줄로 표시
      const notes = [];
      const errors = [];
      const withProgress = async (label, base, fn) => {
        const job = {};
        set("upload", `${label} 업로드 중`, base);
        const timer = setInterval(() => set("upload", job.message || `${label} 업로드 중`, base + Math.round((job.progress || 0) * 0.04)), 800);
        try {
          return await fn(job);
        } finally {
          clearInterval(timer);
        }
      };
      const comment = product.affiliateLink ? affiliateComment(product.affiliateLink) : undefined;

      const opts = uploadOptions(up, p, uploadIndex);
      if (opts) {
        if (b.cancelled) notes.push("유튜브: 취소되어 안 올림");
        else if (uploadBlocked) notes.push(`유튜브: 보류 (${uploadBlocked})`);
        else {
          try {
            if (up.comment !== false && comment) opts.comment = comment;
            it.youtube = await withProgress("유튜브", 86, (job) => uploadToYouTube(made.base, opts, job));
            uploadIndex++;
            notes.push("유튜브 ✓");
          } catch (e) {
            if (/할당량|한도|quota/i.test(e.message)) uploadBlocked = e.message;
            errors.push(`유튜브: ${e.message}`);
          }
        }
      }
      if (s.instagram?.enabled) {
        if (b.cancelled) notes.push("인스타: 취소되어 안 올림");
        else if (igBlocked) notes.push(`인스타: 보류 (${igBlocked})`);
        else {
          try {
            it.instagram = await withProgress("인스타", 90, (job) =>
              uploadToInstagram(made.base, { comment: s.instagram.comment !== false ? comment : undefined, shareToFeed: s.instagram.shareToFeed }, job)
            );
            notes.push("인스타 ✓");
          } catch (e) {
            if (/한도|limit/i.test(e.message)) igBlocked = e.message;
            errors.push(`인스타: ${e.message}`);
          }
        }
      }
      if (s.tiktok?.enabled) {
        if (b.cancelled) notes.push("틱톡: 취소되어 안 보냄");
        else if (ttBlocked) notes.push(`틱톡: 보류 (${ttBlocked})`);
        else {
          try {
            it.tiktok = await withProgress("틱톡", 94, (job) =>
              uploadToTikTok(made.base, { ...s.tiktok, duration: made.duration }, job)
            );
            notes.push(it.tiktok.mode === "inbox" ? "틱톡 초안 ✓" : "틱톡 ✓");
          } catch (e) {
            if (/한도|cap|too_many/i.test(e.message)) ttBlocked = e.message;
            errors.push(`틱톡: ${e.message}`);
          }
        }
      }
      if (errors.length) it.uploadError = errors.join(" / ");
      set("done", ["완료", ...notes, ...errors.map((x) => x + " ✕")].join(" · "), 100);
    } catch (e) {
      console.error(`[batch ${b.id}] ${i + 1}행`, e);
      set("error", e.message, it.progress);
    }
    await saveBatch(b);
  }

  for (const it of b.items) if (it.status === "waiting") Object.assign(it, { status: "skipped", message: "취소됨" });
  b.status = b.cancelled ? "cancelled" : "done";
  b.finishedAt = Date.now();
  const ok = b.items.filter((x) => x.status === "done").length;
  office.say("director", b.cancelled ? `일괄 제작 취소됨. ${ok}개까지 만들었어요.` : `일괄 제작 끝! 완료 ${ok} · 실패 ${b.items.filter((x) => x.status === "error").length}개. 모두 수고했어요 🎉`);
  b.resultCsv = await writeResultCsv(b);
  await saveBatch(b);
}

// 업로드 방식별 옵션. null이면 업로드 안 함
function uploadOptions(up, p, n) {
  const common = { synthetic: up.synthetic !== false };
  switch (up.mode) {
    case "private":
    case "unlisted":
    case "public":
      return { ...common, privacy: up.mode };
    case "schedule": {
      const start = new Date(up.startAt);
      if (isNaN(start)) return { ...common, privacy: "private" };
      const at = new Date(start.getTime() + n * (+up.intervalHours || 24) * 3600000);
      return { ...common, privacy: "private", publishAt: at.toISOString() };
    }
    case "row":
      if (p.publishAt) return { ...common, privacy: "private", publishAt: p.publishAt };
      if (["private", "unlisted", "public"].includes(p.privacy)) return { ...common, privacy: p.privacy };
      return null;
    default:
      return null;
  }
}

async function saveBatch(b) {
  await writeFile(join(BATCH_DIR, b.id + ".json"), JSON.stringify(b, null, 2));
}

const STATUS_KO = { done: "완료", error: "실패", skipped: "건너뜀", waiting: "대기" };

async function writeResultCsv(b) {
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = [
    ["행", "상품명", "상태", "메시지", "영상 파일", "길이(초)", "유튜브 주소", "공개 예약", "인스타 주소", "틱톡", "경고"].map(esc).join(","),
    ...b.items.map((it) =>
      [
        it.row, it.name, STATUS_KO[it.status] || it.status, it.message, it.base ? it.base + ".mp4" : "",
        it.duration ? it.duration.toFixed(1) : "", it.youtube?.url || "", it.youtube?.publishAt || "",
        it.instagram?.url || "", it.tiktok ? it.tiktok.url || (it.tiktok.mode === "inbox" ? "앱 받은편지함에 초안" : it.tiktok.status) : "",
        [it.warning, it.uploadError].filter(Boolean).join(" / "),
      ].map(esc).join(",")
    ),
  ];
  const name = `batch_${new Date().toISOString().slice(0, 10)}_${b.id}.csv`;
  await writeFile(join(OUTPUT, name), "\uFEFF" + lines.join("\r\n") + "\r\n");
  return `/output/${name}`;
}

export function getBatch(id) {
  return batches.get(id) || null;
}

export function cancelBatch(id) {
  const b = batches.get(id);
  if (b && b.status === "running") b.cancelled = true;
  return b;
}

/** 최근 일괄 작업 (서버 재시작 전 기록 포함) */
export async function listBatches() {
  const out = [...batches.values()];
  for (const f of (await readdir(BATCH_DIR)).filter((f) => f.endsWith(".json"))) {
    const id = f.slice(0, -5);
    if (batches.has(id)) continue;
    try {
      const b = JSON.parse(await readFile(join(BATCH_DIR, f), "utf8"));
      if (b.status === "running") b.status = "interrupted"; // 서버가 중간에 꺼진 작업
      out.push(b);
    } catch {}
  }
  return out
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 10)
    .map(({ id, status, createdAt, items, resultCsv }) => ({
      id, status, createdAt, resultCsv,
      total: items.length,
      done: items.filter((i) => i.status === "done").length,
    }));
}

export function loadBatchFromDisk(id) {
  const f = join(BATCH_DIR, id + ".json");
  if (!/^b[\w-]+$/.test(id) || !existsSync(f)) return null;
  return readFile(f, "utf8").then(JSON.parse);
}
