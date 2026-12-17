// ChatGPT(Codex CLI) 이미지 생성
//
// OpenAI Codex CLI(`codex`)에 ChatGPT 계정으로 로그인해 두면, 내장 image_gen 도구로
// API 키 없이 ChatGPT 구독 한도 안에서 이미지를 만들 수 있습니다.
// 이 모듈은 `codex exec`를 비대화식으로 실행해 이미지를 만들고, 결과 파일을 모아 옵니다.
//
//   설치:  npm i -g @openai/codex
//   로그인: codex login   (ChatGPT로 로그인 선택)
//
// Codex는 만든 이미지를 $CODEX_HOME/generated_images/<세션>/ 아래에 저장합니다.
// 작업 폴더로 복사해 달라고 요청하고, 복사가 안 됐으면 그 폴더에서 새로 생긴 파일을 찾아옵니다.
import { spawn } from "node:child_process";
import { mkdir, readdir, stat, copyFile, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const BIN = process.env.CODEX_BIN || "codex";
const IS_WIN = process.platform === "win32";
export const codexHome = () => process.env.CODEX_HOME || join(homedir(), ".codex");
const GEN_DIR = () => join(codexHome(), "generated_images");

const PER_IMAGE_MS = 150_000; // 이미지 한 장에 보통 40~70초, 넉넉히
const BASE_MS = 90_000;

// ---------------- 실행 도우미 ----------------
function winQuote(a) {
  return /[\s"&|<>^()%!]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a;
}

/** codex 실행. stdin으로 프롬프트를 넘겨 셸 인용 문제를 피함 */
function runCodex(args, { input, cwd, timeoutMs = 20_000, onLine } = {}) {
  return new Promise((resolvePromise) => {
    let child;
    try {
      child = IS_WIN
        ? spawn([BIN, ...args].map(winQuote).join(" "), { cwd, shell: true, windowsHide: true })
        : spawn(BIN, args, { cwd });
    } catch (e) {
      return resolvePromise({ code: -1, stdout: "", stderr: e.message, notFound: true });
    }
    let stdout = "";
    let stderr = "";
    let buf = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 5000).unref();
    }, timeoutMs);
    child.stdout.on("data", (d) => {
      const s = d.toString();
      stdout += s;
      if (onLine) {
        buf += s;
        const lines = buf.split("\n");
        buf = lines.pop();
        lines.forEach((l) => l.trim() && onLine(l));
      }
    });
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", (e) => {
      clearTimeout(timer);
      resolvePromise({ code: -1, stdout, stderr: stderr + e.message, notFound: e.code === "ENOENT" });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      // Windows 셸에서 명령이 없으면 9009 / "not recognized"
      const notFound = IS_WIN && (code === 9009 || /not recognized|인식되지 않/.test(stderr));
      resolvePromise({ code, stdout, stderr, timedOut, notFound });
    });
    if (input != null) child.stdin.end(input);
    else child.stdin.end();
  });
}

// ---------------- 상태 ----------------
let cache = { at: 0, value: null };

/** Codex CLI 설치·로그인 상태 */
export async function status({ fresh = false } = {}) {
  if (!fresh && cache.value && Date.now() - cache.at < 30_000) return cache.value;
  const v = await runCodex(["--version"], { timeoutMs: 15_000 });
  let value;
  if (v.notFound || v.code !== 0) {
    value = {
      installed: false,
      loggedIn: false,
      message: "Codex CLI가 설치되어 있지 않습니다. 터미널에서 npm i -g @openai/codex 를 실행하세요.",
    };
  } else {
    const version = (v.stdout.match(/(\d+\.\d+\.\d+)/) || [])[1] || v.stdout.trim();
    const l = await runCodex(["login", "status"], { timeoutMs: 15_000 });
    const text = (l.stdout + l.stderr).trim();
    const loggedIn = l.code === 0 && !/not logged in/i.test(text);
    const chatgpt = /chatgpt/i.test(text);
    value = {
      installed: true,
      version,
      loggedIn,
      method: loggedIn ? (chatgpt ? "chatgpt" : /api key/i.test(text) ? "apikey" : "other") : null,
      message: !loggedIn
        ? "ChatGPT 로그인이 필요합니다. 터미널에서 codex login 을 실행하고 'Sign in with ChatGPT'를 고르세요."
        : chatgpt
          ? `ChatGPT 계정으로 연결됨 (Codex ${version})`
          : `Codex ${version} 로그인됨 (${text.split("\n")[0]}). API 키 로그인은 사용량이 API 요금으로 청구될 수 있습니다.`,
    };
    if (version && cmpVersion(version, "0.123.0") < 0) {
      value.outdated = true;
      value.message += " · Codex 버전이 낮아 이미지 생성이 안 될 수 있습니다: npm i -g @openai/codex@latest";
    }
  }
  cache = { at: Date.now(), value };
  return value;
}

function cmpVersion(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
}

// ---------------- 프롬프트 ----------------
export const KINDS = {
  lifestyle: "사용 장면 (사람이 쓰는 모습)",
  hero: "깔끔한 제품 단독 컷",
  detail: "디테일 클로즈업",
  problem: "문제 상황 (훅용, 제품 없이)",
  scenes: "대본 장면에 맞춰",
  custom: "직접 입력",
};

const COMMON =
  "Vertical portrait image (2:3, 1024x1536) for a Korean shopping short video. " +
  "Photorealistic, natural smartphone-photo look, soft daylight, Korean everyday setting. " +
  "Keep the main subject in the center; leave the top 20% and bottom 25% of the frame simple and uncluttered because captions are overlaid there. " +
  "Absolutely no text, letters, numbers, logos, watermarks, price tags, stickers or UI elements.";

function productLine(p = {}) {
  const feats = (Array.isArray(p.features) ? p.features : String(p.features || "").split(/\n|\|/))
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 5);
  return [
    `Product: ${p.name || "the product"}`,
    feats.length ? `Key features: ${feats.join("; ")}` : "",
    p.target ? `Target customer: ${p.target}` : "",
  ]
    .filter(Boolean)
    .join(". ");
}

const KIND_SHOT = {
  lifestyle: [
    "A person naturally using the product in a real home or daily-life situation that shows its main benefit.",
    "Close, over-the-shoulder view of hands using the product, showing how easy it is.",
    "The product in use in a cozy, tidy Korean apartment, warm and relatable mood.",
    "A satisfied person after using the product, the result of using it clearly visible.",
  ],
  hero: [
    "Clean hero shot of the product alone on a simple light background, centered, soft shadow.",
    "The product on a tidy table with minimal props, shallow depth of field.",
    "The product held in one hand against a plain background, showing its real size.",
    "Two angles of the same product side by side on a plain background.",
  ],
  detail: [
    "Macro close-up of the product's most important detail or material texture.",
    "Close-up of the product's buttons, connectors or mechanism in use.",
    "Close-up showing the product's build quality and finish.",
    "Close-up of the product's key feature being demonstrated.",
  ],
  problem: [
    "A frustrated person facing the everyday problem this product solves. Do not show the product.",
    "The annoying situation before having this product, slightly messy and relatable. Do not show the product.",
    "A tired person struggling with the old, inconvenient way of doing this task. Do not show the product.",
    "A close-up of the mess or inconvenience caused by the problem. Do not show the product.",
  ],
};

/**
 * 만들 이미지 목록(영문 프롬프트) 생성
 * @param {object} o { product, kind, count, scenes:[{narration,caption}], custom, hasRef }
 * @returns {{prompt:string, label:string}[]}
 */
export function buildPrompts({ product = {}, kind = "lifestyle", count = 2, scenes = [], custom = "", hasRef = false }) {
  const n = Math.min(Math.max(1, +count || 1), 6);
  const ref = hasRef
    ? "The attached reference photo(s) show the real product. Keep the product's shape, colors, materials, proportions and details exactly as in the reference. Do not invent extra features, accessories or branding."
    : "";
  const base = productLine(product);
  const make = (shot, label) => ({ prompt: [shot, base, ref, COMMON].filter(Boolean).join("\n"), label });

  if (kind === "custom") {
    const t = String(custom || "").trim();
    if (!t) throw new Error("만들 이미지 설명을 입력해 주세요");
    return Array.from({ length: n }, (_, i) => make(`${t}${n > 1 ? ` (variation ${i + 1} of ${n}, different angle/composition)` : ""}`, `직접 입력 ${i + 1}`));
  }
  if (kind === "scenes") {
    const list = (scenes || []).filter((s) => s?.narration || s?.caption).slice(0, 8);
    if (!list.length) throw new Error("대본 장면이 없습니다. 먼저 AI 대본을 만들어 주세요");
    return list.map((s, i) => {
      const noProduct = i === 0 && /고민|불편|힘들|짜증|문제|귀찮|아직도/.test(`${s.narration} ${s.caption}`);
      const shot =
        `Scene ${i + 1} of a shopping short. Visualize this narration (Korean): "${s.narration || ""}"` +
        (s.caption ? ` / on-screen caption: "${s.caption}"` : "") +
        ". Show it as one clear, realistic moment." +
        (noProduct ? " This is the hook about the problem; the product does not need to appear." : "");
      return make(shot, `장면 ${i + 1}`);
    });
  }
  const shots = KIND_SHOT[kind] || KIND_SHOT.lifestyle;
  return Array.from({ length: n }, (_, i) => make(shots[i % shots.length], `${KINDS[kind] || kind} ${i + 1}`));
}

// ---------------- 생성 ----------------
let queue = Promise.resolve();

/** 동시에 여러 개 돌리면 새로 생긴 파일이 섞이므로 한 번에 하나씩 */
export function generate(opts) {
  const run = queue.then(() => generateNow(opts));
  queue = run.catch(() => {});
  return run;
}

async function listGenerated() {
  const root = GEN_DIR();
  const out = [];
  if (!existsSync(root)) return out;
  const walk = async (dir, depth) => {
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const p = join(dir, e.name);
      if (e.isDirectory() && depth < 3) await walk(p, depth + 1);
      else if (/\.(png|jpe?g|webp)$/i.test(e.name)) {
        const s = await stat(p).catch(() => null);
        if (s) out.push({ path: p, mtime: s.mtimeMs, dir });
      }
    }
  };
  await walk(root, 0);
  return out;
}

async function isImage(file) {
  try {
    const b = (await readFile(file)).subarray(0, 12);
    return (
      (b[0] === 0x89 && b[1] === 0x50) || // PNG
      (b[0] === 0xff && b[1] === 0xd8) || // JPEG
      (b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP")
    );
  } catch {
    return false;
  }
}

function friendlyError(text, code) {
  const t = text || "";
  if (/not logged in|please (log|sign) ?in|401|unauthorized|token.*(expired|invalid)|refresh token/i.test(t))
    return "ChatGPT 로그인이 만료되었거나 없습니다. 터미널에서 codex login 을 다시 실행하세요.";
  if (/usage limit|rate.?limit|429|quota|too many requests/i.test(t))
    return "ChatGPT 이미지 생성 한도에 도달했습니다. 잠시 후(또는 한도가 초기화된 뒤) 다시 시도하세요.";
  if (/IMAGEGEN_UNAVAILABLE|unknown tool|image_gen.*(not|un)available/i.test(t))
    return "이 Codex/계정에서 이미지 생성 도구를 쓸 수 없습니다. npm i -g @openai/codex@latest 로 업데이트하고, 이미지 생성이 되는 ChatGPT 요금제인지 확인하세요.";
  if (/content policy|safety|moderation|rejected/i.test(t))
    return "이미지 생성이 안전 정책에 걸렸습니다. 설명을 바꿔 다시 시도하세요.";
  if (/network|ENOTFOUND|ECONNRE|stream disconnected/i.test(t)) return "인터넷 연결 문제로 Codex가 응답하지 못했습니다.";
  const last = t.trim().split("\n").filter(Boolean).slice(-2).join(" ").slice(0, 300);
  return `Codex 실행 실패${code != null ? ` (코드 ${code})` : ""}: ${last || "알 수 없는 오류"}`;
}

/**
 * @param {object} o
 * @param {{prompt:string,label?:string}[]} o.items  만들 이미지
 * @param {string[]} [o.refs]   참고 이미지(상품 사진) 경로
 * @param {string} o.outDir     결과 저장 폴더 (Codex 작업 폴더로도 사용)
 * @param {(pct:number,msg:string)=>void} [o.onProgress]
 * @returns {Promise<{file:string,label:string,prompt:string}[]>}
 */
async function generateNow({ items, refs = [], outDir, onProgress, refNote = "They show the real product." }) {
  if (!items?.length) throw new Error("만들 이미지가 없습니다");
  const st = await status({ fresh: true });
  if (!st.installed || !st.loggedIn) throw new Error(st.message);

  outDir = resolve(outDir);
  await mkdir(outDir, { recursive: true });
  const n = items.length;
  const names = items.map((_, i) => `img-${i + 1}.png`);
  const refPaths = refs.filter((p) => p && existsSync(p)).slice(0, 4).map((p) => resolve(p));

  const prompt = [
    `Use $imagegen (the built-in image_gen tool) to create ${n} separate image${n > 1 ? "s" : ""}.`,
    `Make exactly one image_gen call per item below, in order. Do not ask questions; just generate.`,
    `After generating, copy each image into the current working directory with exactly these file names: ${names.join(", ")}.`,
    `Do not create or edit any other files, do not write code, and do not use the CLI fallback or OPENAI_API_KEY.`,
    `If the built-in image_gen tool is not available, reply with exactly IMAGEGEN_UNAVAILABLE and stop.`,
    refPaths.length ? `Reference images are attached (${refPaths.length}). ${refNote}` : "",
    "",
    ...items.map((it, i) => `### Item ${i + 1} → ${names[i]}\n${it.prompt}\n`),
  ]
    .filter((l) => l !== null)
    .join("\n");
  await writeFile(join(outDir, "prompt.txt"), prompt);

  const lastMsg = join(outDir, "last-message.txt");
  const args = [
    "exec",
    ...refPaths.flatMap((p) => ["--image", p]),
    "--skip-git-repo-check",
    "--sandbox", "workspace-write",
    "--cd", outDir,
    "--json",
    "--output-last-message", lastMsg,
  ];

  const startedAt = Date.now() - 2000;
  const before = new Set((await listGenerated()).map((f) => f.path));
  let threadId = "";
  let evError = "";
  let made = 0;
  const report = (m) => onProgress?.(Math.min(95, 5 + Math.round((made / n) * 85)), m);
  report(`ChatGPT로 이미지 ${n}장 만드는 중 (장당 30초~1분)`);

  // 진행률: 새로 생긴 파일 수를 주기적으로 셈
  const poll = setInterval(async () => {
    const now = (await listGenerated()).filter((f) => !before.has(f.path) && f.mtime >= startedAt);
    if (now.length !== made) {
      made = Math.min(n, now.length);
      report(`이미지 ${made}/${n}장 생성됨`);
    }
  }, 3000);

  let r;
  try {
    r = await runCodex(args, {
      input: prompt,
      cwd: outDir,
      timeoutMs: BASE_MS + PER_IMAGE_MS * n,
      onLine: (line) => {
        try {
          const ev = JSON.parse(line);
          if (ev.type === "thread.started" && ev.thread_id) threadId = ev.thread_id;
          if (ev.type === "error" || ev.type === "turn.failed") evError = ev.message || ev.error?.message || evError;
        } catch {
          /* JSON이 아닌 줄은 무시 */
        }
      },
    });
  } finally {
    clearInterval(poll);
  }
  const last = existsSync(lastMsg) ? await readFile(lastMsg, "utf8").catch(() => "") : "";

  // 결과 모으기: 작업 폴더의 img-N.png 우선, 없으면 generated_images에서 새 파일
  const fresh = (await listGenerated())
    .filter((f) => !before.has(f.path) && f.mtime >= startedAt)
    .sort((a, b) => {
      const ta = threadId && a.dir.includes(threadId) ? 0 : 1;
      const tb = threadId && b.dir.includes(threadId) ? 0 : 1;
      return ta - tb || a.mtime - b.mtime;
    });
  const used = new Set();
  const out = [];
  for (let i = 0; i < n; i++) {
    const target = join(outDir, names[i]);
    let ok = existsSync(target) && (await stat(target)).mtimeMs >= startedAt && (await isImage(target));
    if (ok) {
      // 복사된 원본은 후보에서 제외 (크기가 같은 파일)
      const size = (await stat(target)).size;
      for (const f of fresh) if (!used.has(f.path) && (await stat(f.path)).size === size) { used.add(f.path); break; }
    } else {
      const cand = fresh.find((f) => !used.has(f.path));
      if (cand && (await isImage(cand.path))) {
        used.add(cand.path);
        await copyFile(cand.path, target);
        ok = true;
      }
    }
    if (ok) out.push({ file: target, label: items[i].label || `이미지 ${i + 1}`, prompt: items[i].prompt });
  }

  if (!out.length) {
    if (r.timedOut) throw new Error(`시간 초과: ${Math.round((BASE_MS + PER_IMAGE_MS * n) / 1000)}초 안에 이미지가 만들어지지 않았습니다. 장 수를 줄여 다시 시도하세요.`);
    throw new Error(friendlyError([evError, last, r.stderr, r.stdout.slice(-2000)].filter(Boolean).join("\n"), r.code));
  }
  onProgress?.(100, out.length < n ? `이미지 ${out.length}/${n}장 완성 (일부 실패)` : `이미지 ${n}장 완성`);
  return out;
}
