// 쇼핑 쇼츠 자동 제작기 - 로컬 웹 서버
import express from "express";
import multer from "multer";
import { mkdir, readdir, readFile, writeFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve, extname } from "node:path";
import { randomUUID } from "node:crypto";
import { scrapeProduct, downloadImage } from "./lib/scrape.js";
import { generateScript, hasClaudeCredentials } from "./lib/script.js";
import { renderShort, FONTS_DIR } from "./lib/render.js";
import { VOICES } from "./lib/tts.js";
import * as youtube from "./lib/youtube.js";
import * as refs from "./lib/references.js";

const ROOT = import.meta.dirname;
const WORK = resolve(ROOT, "work");
const OUTPUT = resolve(ROOT, "output");
await mkdir(WORK, { recursive: true });
await mkdir(OUTPUT, { recursive: true });

const app = express();
app.use(express.json({ limit: "2mb" }));
app.use(express.static(join(ROOT, "public")));
app.use("/output", express.static(OUTPUT));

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
  try {
    res.json(await scrapeProduct(req.body.url));
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// 1.5) 레퍼런스(잘 된 쇼츠 공식)
app.get("/api/references", async (_req, res) => res.json(await refs.listPatterns()));
app.post("/api/references/search", async (req, res) => {
  try {
    const { query, days, minViews } = req.body || {};
    res.json(await refs.findViral({ query: query || "추천템", days: +days || 90, minViews: +minViews || 1_000_000 }));
  } catch (e) {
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
  try {
    res.json(await refs.analyzeReferences(req.body?.videos, req.body?.notes));
  } catch (e) {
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
  try {
    const body = { ...req.body, reference: await refs.getPattern(req.body?.referenceId) };
    res.json(await generateScript(body));
  } catch (e) {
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

    const job = { id: jobId, status: "running", progress: 0, message: "준비 중", createdAt: Date.now() };
    jobs.set(jobId, job);
    res.json({ jobId });

    try {
      // 업로드 이미지 + URL 이미지(분석 결과에서 선택한 것) 순서대로
      const images = (req.files?.images || []).map((f) => f.path);
      for (const [i, url] of (payload.imageUrls || []).entries()) {
        try {
          const p = join(jobDir, "uploads", `remote_${i}${guessExt(url)}`);
          images.push(await downloadImage(url, p));
        } catch (e) {
          console.warn(e.message);
        }
      }
      const result = await renderShort({
        jobDir,
        images,
        script: payload.script,
        product: payload.product,
        bgm: req.files?.bgm?.[0]?.path,
        voice: payload.voice,
        rate: payload.rate,
        onProgress: (p, m) => Object.assign(job, { progress: p, message: m }),
      });

      const base = `${new Date().toISOString().slice(0, 10)}_${slug(payload.product?.name)}_${jobId}`;
      const outVideo = join(OUTPUT, base + ".mp4");
      await writeFile(outVideo, await readFile(result.output));
      const s = payload.script;
      const uploadText =
        `${s.youtubeTitle || ""}\n\n${s.description || ""}\n\n${(s.hashtags || []).join(" ")}\n`;
      await writeFile(join(OUTPUT, base + ".txt"), uploadText);
      await writeFile(join(OUTPUT, base + ".json"), JSON.stringify({ product: payload.product, script: s }, null, 2));
      Object.assign(job, {
        base,
        video: `/output/${encodeURIComponent(base)}.mp4`,
        duration: result.duration,
        warning: result.warning,
      });

      // 완성 후 자동 업로드
      if (payload.autoUpload) {
        try {
          job.youtube = await uploadToYouTube(base, payload.autoUpload, job);
        } catch (e) {
          job.uploadError = e.message;
        }
      }
      Object.assign(job, { status: "done", progress: 100, message: "완료" });
    } catch (e) {
      console.error(e);
      Object.assign(job, { status: "error", message: e.message });
    }
  }
);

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
  const job = { id: jobId, status: "running", progress: 0, message: "유튜브 업로드 준비 중", createdAt: Date.now() };
  jobs.set(jobId, job);
  res.json({ jobId });
  try {
    job.youtube = await uploadToYouTube(name, opts, job);
    Object.assign(job, { status: "done", progress: 100, message: "업로드 완료" });
  } catch (e) {
    Object.assign(job, { status: "error", message: e.message });
  }
});

async function uploadToYouTube(base, opts, job) {
  const metaFile = join(OUTPUT, base + ".json");
  const meta = existsSync(metaFile) ? JSON.parse(await readFile(metaFile, "utf8")) : {};
  if (meta.youtube?.id && !opts.force) throw new Error(`이미 업로드된 영상입니다: ${meta.youtube.url}`);
  const s = meta.script || {};
  job.message = "유튜브 업로드 중 0%";
  const result = await youtube.uploadVideo({
    file: join(OUTPUT, base + ".mp4"),
    title: opts.title ?? s.youtubeTitle,
    description: opts.description ?? s.description,
    hashtags: opts.hashtags ?? s.hashtags,
    privacy: opts.privacy,
    publishAt: opts.publishAt,
    synthetic: opts.synthetic,
    comment: opts.comment,
    onProgress: (p) => Object.assign(job, { progress: p, message: `유튜브 업로드 중 ${p}%` }),
  });
  meta.youtube = result;
  await writeFile(metaFile, JSON.stringify(meta, null, 2));
  return result;
}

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
      let youtube = null;
      try {
        youtube = JSON.parse(await readFile(join(OUTPUT, base + ".json"), "utf8")).youtube || null;
      } catch {}
      return { name: base, video: `/output/${encodeURIComponent(f)}`, uploadText: txt, youtube, mtime: (await stat(join(OUTPUT, f))).mtimeMs };
    })
  );
  res.json(items.sort((a, b) => b.mtime - a.mtime));
});

function guessExt(url) {
  const m = String(url).split("?")[0].match(/\.(jpe?g|png|webp|gif)$/i);
  return m ? "." + m[1].toLowerCase() : ".jpg";
}
function slug(s) {
  return String(s || "short").replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 30);
}

const PORT = process.env.PORT || 3939;
youtube.setRedirectUri(`http://localhost:${PORT}/auth/google/callback`);
app.listen(PORT, () => {
  console.log(`\n🎬 쇼핑 쇼츠 자동 제작기 실행 중 → http://localhost:${PORT}`);
  console.log(`   AI 대본: ${hasClaudeCredentials() ? "Claude 연결됨" : "API 키 없음 → 템플릿 대본 사용"}`);
  if (!existsSync(join(FONTS_DIR, "NotoSansKR-900.ttf"))) console.log("   ⚠ 폰트 없음: npm run fonts 실행");
});
