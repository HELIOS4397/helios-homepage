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

// 2) 대본 생성
app.post("/api/script", async (req, res) => {
  try {
    res.json(await generateScript(req.body));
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
        status: "done",
        progress: 100,
        message: "완료",
        video: `/output/${encodeURIComponent(base)}.mp4`,
        duration: result.duration,
        warning: result.warning,
      });
    } catch (e) {
      console.error(e);
      Object.assign(job, { status: "error", message: e.message });
    }
  }
);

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
      return { name: base, video: `/output/${encodeURIComponent(f)}`, uploadText: txt, mtime: (await stat(join(OUTPUT, f))).mtimeMs };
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
app.listen(PORT, () => {
  console.log(`\n🎬 쇼핑 쇼츠 자동 제작기 실행 중 → http://localhost:${PORT}`);
  console.log(`   AI 대본: ${hasClaudeCredentials() ? "Claude 연결됨" : "API 키 없음 → 템플릿 대본 사용"}`);
  if (!existsSync(join(FONTS_DIR, "NotoSansKR-900.ttf"))) console.log("   ⚠ 폰트 없음: npm run fonts 실행");
});
