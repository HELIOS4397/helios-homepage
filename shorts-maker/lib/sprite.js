// AI가 만든 그림을 게임용 스프라이트로 다듬기
import { FFMPEG } from "./paths.js";
//  1) 배경이 투명하지 않으면 테두리 색(단색·그라데이션·체크무늬)을 찾아 지움
//  2) 빈 여백을 잘라냄
//  3) 원하는 크기로 부드럽게 축소 (알파를 고려한 면적 평균 → 가장자리 번짐 없음)
import { readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { PNG } from "pngjs";

async function decode(file) {
  const buf = await readFile(file);
  if (buf[0] === 0x89 && buf[1] === 0x50) return PNG.sync.read(buf);
  // JPEG/WEBP 등은 ffmpeg로 PNG 변환
  const out = await new Promise((resolve, reject) => {
    const p = spawn(FFMPEG, ["-v", "error", "-i", file, "-f", "image2pipe", "-vcodec", "png", "-"]);
    const chunks = [];
    p.stdout.on("data", (d) => chunks.push(d));
    p.on("error", reject);
    p.on("close", (c) => (c === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error("이미지를 읽을 수 없습니다"))));
  });
  return PNG.sync.read(out);
}

const dist = (d, i, c) => Math.hypot(d[i] - c[0], d[i + 1] - c[1], d[i + 2] - c[2]);

/** 배경이 이미 투명한지 */
function hasTransparency(png) {
  const { data, width, height } = png;
  let clear = 0;
  let border = 0;
  const check = (x, y) => {
    border++;
    if (data[(y * width + x) * 4 + 3] < 40) clear++;
  };
  for (let x = 0; x < width; x += 2) { check(x, 0); check(x, height - 1); }
  for (let y = 0; y < height; y += 2) { check(0, y); check(width - 1, y); }
  return clear / border > 0.6;
}

/** 테두리에서 가장 흔한 색 1~2개 (체크무늬 가짜 투명 배경 대응) */
function borderColors(png) {
  const { data, width, height } = png;
  const counts = new Map();
  const add = (x, y) => {
    const i = (y * width + x) * 4;
    const k = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);
    const c = counts.get(k) || { n: 0, r: 0, g: 0, b: 0 };
    c.n++; c.r += data[i]; c.g += data[i + 1]; c.b += data[i + 2];
    counts.set(k, c);
  };
  for (let x = 0; x < width; x++) { add(x, 0); add(x, height - 1); add(x, 1); add(x, height - 2); }
  for (let y = 0; y < height; y++) { add(0, y); add(width - 1, y); add(1, y); add(width - 2, y); }
  const total = [...counts.values()].reduce((s, c) => s + c.n, 0);
  const top = [...counts.values()].sort((a, b) => b.n - a.n).slice(0, 3).map((c) => ({ share: c.n / total, color: [c.r / c.n, c.g / c.n, c.b / c.n] }));
  const picked = [top[0]];
  if (top[1] && top[1].share > 0.15) picked.push(top[1]);
  return picked.map((t) => t.color);
}

/** 테두리에서 시작해 배경색과 비슷한 픽셀을 지움 */
function removeBackground(png, tol = 52) {
  const { data, width, height } = png;
  const bgs = borderColors(png);
  const near = (i) => bgs.some((c) => dist(data, i, c) < tol);
  const seen = new Uint8Array(width * height);
  const stack = [];
  const push = (x, y) => {
    const k = y * width + x;
    if (seen[k]) return;
    seen[k] = 1;
    if (near(k * 4)) stack.push(k);
  };
  for (let x = 0; x < width; x++) { push(x, 0); push(x, height - 1); }
  for (let y = 0; y < height; y++) { push(0, y); push(width - 1, y); }
  const removed = new Uint8Array(width * height);
  while (stack.length) {
    const k = stack.pop();
    removed[k] = 1;
    const x = k % width, y = (k / width) | 0;
    if (x > 0) push(x - 1, y);
    if (x < width - 1) push(x + 1, y);
    if (y > 0) push(x, y - 1);
    if (y < height - 1) push(x, y + 1);
  }
  for (let k = 0; k < width * height; k++) if (removed[k]) data[k * 4 + 3] = 0;
  // 가장자리 부드럽게: 지운 픽셀 옆인데 배경색에 꽤 가까우면 반투명
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
    const k = y * width + x;
    if (removed[k]) continue;
    if (!(removed[k - 1] || removed[k + 1] || removed[k - width] || removed[k + width])) continue;
    const d = Math.min(...bgs.map((c) => dist(data, k * 4, c)));
    if (d < tol * 1.8) data[k * 4 + 3] = Math.round(data[k * 4 + 3] * Math.min(1, (d - tol * 0.6) / (tol * 1.2)));
  }
}

function bbox(png, minAlpha = 24) {
  const { data, width, height } = png;
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (data[(y * width + x) * 4 + 3] >= minAlpha) {
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) throw new Error("그림에서 대상을 찾지 못했습니다 (배경만 있음)");
  return { x0, y0, x1, y1 };
}

/** 알파를 고려한 면적 평균 축소 */
function resize(src, box, W, H) {
  const out = new PNG({ width: W, height: H });
  const sw = box.x1 - box.x0 + 1, sh = box.y1 - box.y0 + 1;
  const fx = sw / W, fy = sh / H;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const sx0 = box.x0 + x * fx, sy0 = box.y0 + y * fy;
    const sx1 = Math.max(sx0 + 1, box.x0 + (x + 1) * fx), sy1 = Math.max(sy0 + 1, box.y0 + (y + 1) * fy);
    let r = 0, g = 0, b = 0, a = 0, n = 0;
    for (let yy = Math.floor(sy0); yy < Math.ceil(sy1); yy++) for (let xx = Math.floor(sx0); xx < Math.ceil(sx1); xx++) {
      if (xx < 0 || yy < 0 || xx >= src.width || yy >= src.height) continue;
      const i = (yy * src.width + xx) * 4;
      const al = src.data[i + 3];
      r += src.data[i] * al; g += src.data[i + 1] * al; b += src.data[i + 2] * al; a += al; n++;
    }
    const o = (y * W + x) * 4;
    if (a > 0) { out.data[o] = r / a; out.data[o + 1] = g / a; out.data[o + 2] = b / a; }
    out.data[o + 3] = n ? a / n : 0;
  }
  return out;
}

/**
 * @param {string} inFile   생성된 원본
 * @param {string} outFile  저장할 PNG
 * @param {{maxW:number, maxH:number, density?:number}} o  화면에 그릴 최대 크기(월드 px). density배 해상도로 저장
 * @returns {{w:number,h:number,removedBackground:boolean}} 화면 크기(월드 px)
 */
export async function processSprite(inFile, outFile, { maxW, maxH, density = 2 }) {
  const png = await decode(inFile);
  let removedBackground = false;
  if (!hasTransparency(png)) {
    removeBackground(png);
    removedBackground = true;
  }
  const box = bbox(png);
  const sw = box.x1 - box.x0 + 1, sh = box.y1 - box.y0 + 1;
  const scale = Math.min(maxW / sw, maxH / sh);
  const w = Math.max(4, Math.round(sw * scale)), h = Math.max(4, Math.round(sh * scale));
  const out = resize(png, box, Math.round(w * density), Math.round(h * density));
  await writeFile(outFile, PNG.sync.write(out));
  return { w, h, removedBackground };
}
