// 쇼핑 쇼츠 자동 제작기 - 로컬 웹 서버
import { DATA_DIR } from "./lib/paths.js"; // 가장 먼저: .env 읽기
import express from "express";
import multer from "multer";
import { mkdir, readdir, readFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, extname } from "node:path";
import { randomUUID } from "node:crypto";
import { scrapeProduct } from "./lib/scrape.js";
import { generateScript, hasClaudeCredentials } from "./lib/script.js";
import { FONTS_DIR } from "./lib/render.js";
import { VOICES } from "./lib/tts.js";
import * as youtube from "./lib/youtube.js";
import * as refs from "./lib/references.js";
import * as batch from "./lib/batch.js";
import { ROOT, WORK, OUTPUT, fetchImages, produceShort, uploadToYouTube, uploadToInstagram, uploadToTikTok } from "./lib/pipeline.js";
import * as instagram from "./lib/instagram.js";
import * as tiktok from "./lib/tiktok.js";
import * as imagegen from "./lib/imagegen.js";
import * as office from "./lib/office.js";
import * as officeArt from "./lib/officeArt.js";
import * as coupang from "./lib/coupang.js";
import * as topic from "./lib/topic.js";

const app = express();
app.use(express.json({ limit: "2mb" }));
app.use(express.static(join(ROOT, "public")));
app.use("/output", express.static(OUTPUT));
app.use("/gen", express.static(join(WORK, "gen")));
app.use("/fonts", express.static(FONTS_DIR));
app.use("/office-art", express.static(officeArt.ART_DIR));

// AI 오피스 실시간 이벤트 (Server-Sent Events)
app.get("/api/office/stream", office.stream);

const upload = multer({
  storage: multer.diskStorage({
    destination: async (req, _f, cb) => {
      req.jobId ||= randomUUID().slice(0, 8);
      const dir = join(WORK, req.jobId, "uploads");
      await mkdir(dir, { recursive: true });
      cb(null, dir);
    },
    filename: (_r, f, cb) => cb(null, `${Date.now()}_${Math.random().toString(36).slice(2, 7)}${extname(f.originalname).toLowerCase()}`),
  }),
  limits: { fileSize: 30 * 1024 * 1024 },
});

app.get("/api/status", (_req, res) => {
  res.json({
    ai: hasClaudeCredentials(),
    fonts: existsSync(join(FONTS_DIR, "NotoSansKR-900.ttf")),
    voices: VOICES,
  });
});

// 1) 상품 URL 분석
app.post("/api/scrape", async (req, res) => {
  const t = office.task("scrape", hostOf(req.body?.url));
  try {
    t.step(["scout"], "상품 페이지 분석 중");
    const p = await scrapeProduct(req.body.url);
    t.done(`「${p.name || "상품"}」 정보 찾았어요. 이미지 ${p.images?.length || 0}장!`);
    res.json(p);
  } catch (e) {
    t.fail(e.message);
    res.status(400).json({ error: e.message });
  }
});
function hostOf(u) {
  try {
    return new URL(u).hostname.replace(/^www\./, "") + " 상품";
  } catch {
    return "상품 페이지";
  }
}

// 1.5) 레퍼런스(잘 된 쇼츠 공식)
app.get("/api/references", async (_req, res) => res.json(await refs.listPatterns()));
app.post("/api/references/search", async (req, res) => {
  const t = office.task("reference", "인기 쇼츠 검색");
  try {
    const { query, days, minViews } = req.body || {};
    t.step(["analyst"], `「${query || "추천템"}」 인기 쇼츠 찾는 중`);
    const found = await refs.findViral({ query: query || "추천템", days: +days || 90, minViews: +minViews || 1_000_000 });
    t.done(`조회수 높은 쇼츠 ${found.length ?? found.videos?.length ?? 0}개 찾았어요.`);
    res.json(found);
  } catch (e) {
    t.fail(e.message);
    res.status(400).json({ error: e.message });
  }
});
app.post("/api/references/lookup", async (req, res) => {
  try {
    res.json(await refs.lookupVideos(req.body?.urls || ""));
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
app.post("/api/references/analyze", async (req, res) => {
  const t = office.task("reference", "레퍼런스 분석");
  try {
    t.step(["analyst"], `인기 쇼츠 ${req.body?.videos?.length || 0}개 공식 분석 중`);
    const r = await refs.analyzeReferences(req.body?.videos, req.body?.notes);
    t.done(`새 공식 「${r.name || r.pattern?.name || "레퍼런스"}」 저장했어요.`);
    res.json(r);
  } catch (e) {
    t.fail(e.message);
    res.status(400).json({ error: e.message });
  }
});
app.delete("/api/references/:id", async (req, res) => {
  try {
    await refs.deletePattern(req.params.id);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// 2) 대본 생성 (referenceId가 있으면 해당 공식 적용)
app.post("/api/script", async (req, res) => {
  const t = office.task("script", req.body?.name);
  try {
    const body = { ...req.body, reference: await refs.getPattern(req.body?.referenceId) };
    if (body.reference) t.step(["analyst"], `「${body.reference.name}」 공식 꺼내는 중`);
    t.step(["writer"], hasClaudeCredentials() ? "Claude로 대본 쓰는 중" : "템플릿으로 대본 쓰는 중");
    const s = await generateScript(body);
    t.done(`대본 완성! 장면 ${s.scenes?.length || 0}개${s.source === "claude" ? " (Claude)" : ""}`);
    res.json(s);
  } catch (e) {
    t.fail(e.message);
    res.status(500).json({ error: e.message });
  }
});

// 3) 렌더링 (비동기 작업)
const jobs = new Map();

app.post(
  "/api/render",
  upload.fields([{ name: "images", maxCount: 12 }, { name: "bgm", maxCount: 1 }]),
  async (req, res) => {
    const jobId = req.jobId || randomUUID().slice(0, 8);
    const jobDir = join(WORK, jobId);
    await mkdir(join(jobDir, "uploads"), { recursive: true });
    let payload;
    try {
      payload = JSON.parse(req.body.payload || "{}");
    } catch {
      return res.status(400).json({ error: "payload JSON 오류" });
    }

    const job = office.track({ id: jobId, status: "running", progress: 0, message: "준비 중", createdAt: Date.now() }, { kind: "render", title: payload.product?.name || "새 쇼츠" });
    jobs.set(jobId, job);
    res.json({ jobId });

    try {
      // 업로드 이미지 + URL 이미지(분석 결과에서 선택한 것) 순서대로
      const images = [
        ...(req.files?.images || []).map((f) => f.path),
        ...(await fetchImages(payload.imageUrls, join(jobDir, "uploads"))),
      ];
      const made = await produceShort({
        id: jobId,
        jobDir,
        images,
        script: payload.script,
        product: payload.product,
        bgm: req.files?.bgm?.[0]?.path,
        voice: payload.voice,
        rate: payload.rate,
        onProgress: (p, m) => Object.assign(job, { progress: p, message: m }),
      });
      const base = made.base;
      Object.assign(job, made);

      // 완성 후 자동 업로드 (유튜브 → 인스타 → 틱톡)
      const errs = [];
      if (payload.autoUpload) {
        try {
          job.youtube = await uploadToYouTube(base, payload.autoUpload, job);
        } catch (e) {
          errs.push("유튜브: " + e.message);
        }
      }
      if (payload.autoInstagram) {
        try {
          job.instagram = await uploadToInstagram(base, payload.autoInstagram, job);
        } catch (e) {
          errs.push("인스타: " + e.message);
        }
      }
      if (payload.autoTiktok) {
        try {
          job.tiktok = await uploadToTikTok(base, { ...payload.autoTiktok, duration: made.duration }, job);
        } catch (e) {
          errs.push("틱톡: " + e.message);
        }
      }
      if (errs.length) job.uploadError = errs.join(" / ");
      Object.assign(job, { status: "done", progress: 100, message: "완료" });
    } catch (e) {
      console.error(e);
      Object.assign(job, { status: "error", message: e.message });
    }
  }
);

// ---------- CSV 일괄 제작 ----------
// multer는 파일 이름을 latin1로 읽으므로 한글 파일명 복원
const fixName = (n) => {
  const u = Buffer.from(n, "latin1").toString("utf8");
  return u.includes("\uFFFD") ? n : u;
};
const batchUpload = upload.fields([
  { name: "csv", maxCount: 1 },
  { name: "images", maxCount: 300 },
  { name: "bgm", maxCount: 1 },
]);

app.get("/api/batch/template.csv", (_req, res) => {
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", "attachment; filename*=UTF-8''" + encodeURIComponent("쇼츠_일괄제작_양식.csv"));
  res.send(batch.TEMPLATE_CSV);
});

// CSV 미리보기·검증 (이미지는 파일 이름만 받음)
app.post("/api/batch/preview", batchUpload, async (req, res) => {
  try {
    const csv = req.files?.csv?.[0];
    if (!csv) throw new Error("CSV 파일을 선택해 주세요");
    const names = JSON.parse(req.body.imageNames || "[]");
    res.json(await batch.parseProducts(await readFile(csv.path), names));
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post("/api/batch/start", batchUpload, async (req, res) => {
  try {
    const csv = req.files?.csv?.[0];
    if (!csv) throw new Error("CSV 파일을 선택해 주세요");
    const images = req.files?.images || [];
    const files = Object.fromEntries(images.map((f) => [fixName(f.originalname).toLowerCase(), f.path]));
    const products = await batch.parseProducts(await readFile(csv.path), Object.keys(files));
    if (!products.length) throw new Error("CSV에 상품이 없습니다");
    const settings = JSON.parse(req.body.settings || "{}");
    settings.bgmPath = req.files?.bgm?.[0]?.path;
    const b = batch.startBatch({ products, files, settings });
    res.json({ id: b.id });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.get("/api/batches", async (_req, res) => res.json(await batch.listBatches()));
app.get("/api/batch/:id", async (req, res) => {
  const b = batch.getBatch(req.params.id) || (await batch.loadBatchFromDisk(req.params.id));
  if (!b) return res.status(404).json({ error: "작업 없음" });
  res.json(b);
});
app.post("/api/batch/:id/cancel", (req, res) => {
  const b = batch.cancelBatch(req.params.id);
  res.json({ ok: Boolean(b) });
});

// ---------- 유튜브 ----------
app.get("/auth/google", async (_req, res) => {
  try {
    res.redirect(await youtube.getAuthUrl());
  } catch (e) {
    res.status(400).send(e.message);
  }
});
app.get("/auth/google/callback", async (req, res) => {
  if (req.query.error) return res.redirect("/?yt=denied");
  try {
    await youtube.handleCallback(String(req.query.code));
    res.redirect("/?yt=connected");
  } catch (e) {
    res.status(400).send("구글 연결 실패: " + e.message);
  }
});
app.get("/api/youtube/status", async (_req, res) => res.json(await youtube.status()));
app.post("/api/youtube/disconnect", async (_req, res) => {
  await youtube.disconnect();
  res.json({ ok: true });
});

// 이미 만든 영상 업로드 (name = output 파일 이름, 확장자 제외)
app.post("/api/youtube/upload", async (req, res) => {
  const { name, ...opts } = req.body || {};
  if (!name || /[\\/]/.test(name) || !existsSync(join(OUTPUT, name + ".mp4"))) {
    return res.status(400).json({ error: "영상 파일을 찾을 수 없습니다" });
  }
  const jobId = randomUUID().slice(0, 8);
  const job = office.track({ id: jobId, status: "running", progress: 0, message: "유튜브 업로드 준비 중", createdAt: Date.now() }, { kind: "youtube", title: name.replace(/^\d{4}-\d{2}-\d{2}_/, "").replace(/_[0-9a-f-]+$/, "").replace(/_/g, " ") });
  jobs.set(jobId, job);
  res.json({ jobId });
  try {
    job.youtube = await uploadToYouTube(name, opts, job);
    Object.assign(job, { status: "done", progress: 100, message: "업로드 완료" });
  } catch (e) {
    Object.assign(job, { status: "error", message: e.message });
  }
});

// ---------- 인스타그램 / 틱톡 ----------
app.get("/api/instagram/status", async (_req, res) => res.json(await instagram.status()));
app.post("/api/instagram/connect", async (req, res) => {
  try {
    res.json(await instagram.connect(req.body || {}));
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
app.post("/api/instagram/select", async (req, res) => {
  try {
    await instagram.select(req.body?.igUserId);
    res.json(await instagram.status());
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
app.post("/api/instagram/disconnect", async (_req, res) => {
  await instagram.disconnect();
  res.json({ ok: true });
});

app.get("/api/tiktok/status", async (_req, res) => res.json(await tiktok.status()));
app.post("/api/tiktok/app", async (req, res) => {
  try {
    await tiktok.saveApp(req.body || {});
    res.json(await tiktok.status());
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
app.get("/auth/tiktok", async (_req, res) => {
  try {
    res.redirect(await tiktok.getAuthUrl());
  } catch (e) {
    res.status(400).send(e.message);
  }
});
app.get("/auth/tiktok/callback", async (req, res) => {
  if (req.query.error) return res.redirect("/?tt=denied");
  try {
    await tiktok.handleCallback({ code: String(req.query.code), state: String(req.query.state) });
    res.redirect("/?tt=connected");
  } catch (e) {
    res.status(400).send("틱톡 연결 실패: " + e.message);
  }
});
app.post("/api/tiktok/disconnect", async (_req, res) => {
  await tiktok.disconnect();
  res.json({ ok: true });
});

// 이미 만든 영상을 인스타/틱톡에 올리기 (작업 진행률은 /api/jobs/:id)
for (const [platform, fn] of [["instagram", uploadToInstagram], ["tiktok", uploadToTikTok]]) {
  app.post(`/api/${platform}/upload`, async (req, res) => {
    const { name, ...opts } = req.body || {};
    if (!name || /[\\/]/.test(name) || !existsSync(join(OUTPUT, name + ".mp4"))) {
      return res.status(400).json({ error: "영상 파일을 찾을 수 없습니다" });
    }
    const jobId = randomUUID().slice(0, 8);
    const job = office.track({ id: jobId, status: "running", progress: 0, message: "업로드 준비 중", createdAt: Date.now() }, { kind: platform, title: name.replace(/^\d{4}-\d{2}-\d{2}_/, "").replace(/_[0-9a-f-]+$/, "").replace(/_/g, " ") });
    jobs.set(jobId, job);
    res.json({ jobId });
    try {
      job.result = await fn(name, opts, job);
      Object.assign(job, { status: "done", progress: 100, message: "완료" });
    } catch (e) {
      Object.assign(job, { status: "error", message: e.message });
    }
  });
}

// ---------------- ChatGPT(Codex CLI) 이미지 생성 ----------------
app.get("/api/imagegen/status", async (req, res) => {
  res.json({ ...(await imagegen.status({ fresh: req.query.fresh === "1" })), kinds: imagegen.KINDS });
});

// multipart: refs(참고 이미지 파일) + kind, count, custom, product(JSON), scenes(JSON), refUrls(JSON)
app.post("/api/imagegen", upload.array("refs", 4), async (req, res) => {
  const id = req.jobId || randomUUID().slice(0, 8);
  const parse = (v, d) => {
    try {
      return v ? JSON.parse(v) : d;
    } catch {
      return d;
    }
  };
  let items;
  const refFiles = (req.files || []).map((f) => f.path);
  const refUrls = parse(req.body.refUrls, []).filter((u) => /^https?:\/\//i.test(u)).slice(0, 4 - refFiles.length);
  try {
    items = imagegen.buildPrompts({
      product: parse(req.body.product, {}),
      kind: req.body.kind,
      count: +req.body.count || 2,
      scenes: parse(req.body.scenes, []),
      custom: req.body.custom,
      hasRef: refFiles.length + refUrls.length > 0,
    });
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
  const job = office.track({ id, status: "running", progress: 0, message: "준비 중", createdAt: Date.now() }, { kind: "imagegen", title: `${parse(req.body.product, {}).name || "상품"} 이미지 ${items.length}장` });
  jobs.set(id, job);
  res.json({ jobId: id, count: items.length });
  try {
    const refs = [...refFiles, ...(await fetchImages(refUrls, join(WORK, id, "uploads"), "ref"))];
    const out = await imagegen.generate({
      items,
      refs,
      outDir: join(WORK, "gen", id),
      onProgress: (p, m) => Object.assign(job, { progress: p, message: m }),
    });
    job.result = { images: out.map((o) => ({ url: `/gen/${id}/${o.file.split(/[\\/]/).pop()}`, label: o.label })), requested: items.length };
    Object.assign(job, { status: "done", progress: 100, message: out.length < items.length ? `${out.length}/${items.length}장 완성` : "완료" });
  } catch (e) {
    Object.assign(job, { status: "error", message: e.message });
  }
});

// ---------------- AI 오피스 꾸미기 (ChatGPT로 가구·로봇 그림 생성) ----------------
let artJobId = null;
app.get("/api/office/art", async (_req, res) => {
  res.json({ ...(await officeArt.artStatus()), running: officeArt.isRunning(), jobId: officeArt.isRunning() ? artJobId : null });
});
app.post("/api/office/art", async (req, res) => {
  if (officeArt.isRunning()) return res.status(409).json({ error: "이미 사무실 그림을 만드는 중입니다", jobId: artJobId });
  const st = await imagegen.status({ fresh: true });
  if (!st.installed || !st.loggedIn) return res.status(400).json({ error: st.message });
  const { ids, missingOnly } = req.body || {};
  const id = randomUUID().slice(0, 8);
  const job = office.track({ id, status: "running", progress: 0, message: "ChatGPT로 사무실 그림 준비 중", createdAt: Date.now() }, { kind: "officeart", title: "사무실 리모델링" });
  jobs.set(id, job);
  artJobId = id;
  res.json({ jobId: id });
  try {
    const r = await officeArt.generateArt({ ids, missingOnly, onProgress: (p, m) => Object.assign(job, { progress: p, message: m }) });
    job.result = r;
    Object.assign(job, { status: "done", progress: 100, message: `${r.made}/${r.total}장 완성` + (r.failed.length ? ` · 실패: ${r.failed.join(" / ")}` : "") });
  } catch (e) {
    Object.assign(job, { status: "error", message: e.message });
  }
});
app.delete("/api/office/art", async (_req, res) => {
  if (officeArt.isRunning()) return res.status(409).json({ error: "그림을 만드는 중에는 되돌릴 수 없습니다" });
  await officeArt.resetArt();
  res.json({ ok: true });
});

// ---------------- 쿠팡 파트너스 자동화 ----------------
const cp = (fn) => async (req, res) => {
  try { res.json(await fn(req)); } catch (e) { res.status(400).json({ error: e.message }); }
};
app.get("/api/coupang/status", cp(async () => ({ ...(await coupang.status()), settings: await coupang.getSettings(), categories: coupang.CATEGORIES, auto: await coupang.autoState() })));
app.post("/api/coupang/connect", cp((req) => coupang.connect(req.body || {})));
app.post("/api/coupang/demo", cp(() => coupang.connectDemo()));
app.get("/api/coupang/demo-image/:key.png", async (req, res) => {
  try { res.sendFile(await coupang.demoImage(req.params.key)); } catch (e) { res.status(404).send(e.message); }
});
app.post("/api/coupang/disconnect", cp(async () => (await coupang.disconnect(), { ok: true })));
app.post("/api/coupang/settings", cp((req) => coupang.saveSettings(req.body || {})));
app.get("/api/coupang/candidates", cp(() => coupang.latest()));
app.post("/api/coupang/research", cp((req) => coupang.research({ ...(req.body || {}), reason: "수동" })));
app.post("/api/coupang/plan", cp(async (req) => {
  const ids = (req.body?.productIds || []).map(String);
  const cur = await coupang.latest();
  const pick = ids.map((id) => cur.items.find((x) => x.productId === id)).filter(Boolean);
  if (!pick.length) throw new Error("기획할 상품을 골라 주세요");
  return { plans: await coupang.plan(pick.slice(0, 10)) };
}));
app.post("/api/coupang/produce", cp((req) => coupang.produce(req.body || {})));

// ---------------- 주제 영상 (쇼츠·롱폼) ----------------
app.post("/api/topic/research", cp((req) => topic.research({ topic: String(req.body?.topic || "").trim(), days: +req.body?.days || 180 })));
app.post("/api/topic/demo", cp((req) => topic.demoResearch(String(req.body?.topic || "").trim() || "주제")));
app.post("/api/topic/lookup", cp(async (req) => (await refs.lookupVideos(req.body?.urls || "")).map((v) => ({ ...v, kind: v.duration > 180 ? "long" : "short" }))));
app.post("/api/topic/plan", cp((req) => topic.plan(req.body || {})));
app.post("/api/topic/produce", upload.fields([{ name: "images", maxCount: 20 }, { name: "bgm", maxCount: 1 }]), async (req, res) => {
  let p;
  try { p = JSON.parse(req.body.payload || "{}"); } catch { return res.status(400).json({ error: "요청 형식 오류" }); }
  const script = p.script;
  if (!script?.scenes?.length) return res.status(400).json({ error: "대본이 없습니다" });
  if (script.scenes.some((s) => !String(s.narration || "").trim())) return res.status(400).json({ error: "비어 있는 나레이션이 있습니다" });
  const jobId = "t" + randomUUID().slice(0, 7);
  const jobDir = join(WORK, jobId);
  const long = script.format === "long";
  const job = office.track({ id: jobId, status: "running", progress: 0, message: "준비 중", createdAt: Date.now() }, { kind: "render", title: `${long ? "롱폼" : "쇼츠"}: ${script.topic}` });
  jobs.set(jobId, job);
  res.json({ jobId });
  try {
    await mkdir(jobDir, { recursive: true });
    let images = (req.files?.images || []).map((f) => f.path);
    const warn = [];
    script.visual = "image";
    if (!images.length && p.visual === "ai") {
      job.message = "ChatGPT로 장면 그림 만드는 중";
      try {
        images = await topic.makeAiImages(join(jobDir, "ai"), script, Math.min(long ? 12 : 6, +p.aiCount || 4), { landscape: long, onProgress: (_x, m) => (job.message = m) });
      } catch (e) { warn.push(`AI 그림 실패(${e.message}) — 글자 카드로 대신 만들었습니다`); }
    }
    if (!images.length) {
      script.visual = "card";
      images = await topic.makeCards(join(jobDir, "cards"), Math.min(6, script.scenes.length), { landscape: long });
    }
    topic.assignImages(script, images.length);
    const made = await produceShort({
      id: jobId, jobDir, images, script,
      product: { name: script.topic },
      bgm: req.files?.bgm?.[0]?.path, voice: p.voice, rate: p.rate,
      onProgress: (pr, m) => Object.assign(job, { progress: Math.min(99, pr), message: m }),
    });
    Object.assign(job, made);
    if (p.upload && p.upload.mode !== "none") {
      try { job.youtube = await uploadToYouTube(made.base, { privacy: p.upload.mode, synthetic: true }, job); }
      catch (e) { warn.push("유튜브: " + e.message); }
    }
    if (warn.length) job.warning = [job.warning, ...warn].filter(Boolean).join(" / ");
    Object.assign(job, { status: "done", progress: 100, message: "완료" });
  } catch (e) {
    console.error(e);
    Object.assign(job, { status: "error", message: e.message });
  }
});

app.get("/api/jobs/:id", (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: "작업 없음" });
  res.json(job);
});

// 만든 영상 목록
app.get("/api/library", async (_req, res) => {
  const files = (await readdir(OUTPUT)).filter((f) => f.endsWith(".mp4"));
  const items = await Promise.all(
    files.map(async (f) => {
      const base = f.slice(0, -4);
      const txt = existsSync(join(OUTPUT, base + ".txt")) ? await readFile(join(OUTPUT, base + ".txt"), "utf8") : "";
      let meta = {};
      try {
        meta = JSON.parse(await readFile(join(OUTPUT, base + ".json"), "utf8"));
      } catch {}
      return {
        name: base, video: `/output/${encodeURIComponent(f)}`, uploadText: txt,
        youtube: meta.youtube || null, instagram: meta.instagram || null, tiktok: meta.tiktok || null,
        mtime: (await stat(join(OUTPUT, f))).mtimeMs,
      };
    })
  );
  res.json(items.sort((a, b) => b.mtime - a.mtime));
});

const PORT = process.env.PORT || 3939;
youtube.setRedirectUri(`http://localhost:${PORT}/auth/google/callback`);
tiktok.setRedirectUri(`http://localhost:${PORT}/auth/tiktok/callback`);
coupang.startScheduler();
app.listen(PORT, () => {
  console.log(`\n🎬 쇼핑 쇼츠 자동 제작기 실행 중 → http://localhost:${PORT}`);
  console.log(`   AI 대본: ${hasClaudeCredentials() ? "Claude 연결됨" : "API 키 없음 → 템플릿 대본 사용"}`);
  if (!existsSync(join(FONTS_DIR, "NotoSansKR-900.ttf"))) console.log("   ⚠ 폰트 없음: npm run fonts 실행");
});
