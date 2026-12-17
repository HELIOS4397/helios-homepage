// 앱 아이콘 만들기 (AI 오피스 도트 로봇 얼굴) → build/icon.png (1024x1024)
import { PNG } from "pngjs";
import { writeFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

const N = 32, S = 32; // 32x32 도트, 한 도트 32px
const grid = Array.from({ length: N }, () => Array(N).fill(null));
const C = { D: [35, 30, 64], bg: [43, 40, 68], bg2: [56, 52, 88], gold: [255, 211, 92], W: [255, 246, 228], mint: [163, 255, 246], pink: [255, 132, 152], mintD: [108, 245, 211] };
const r = (x, y, w, h, c) => { for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) if (i >= 0 && j >= 0 && i < N && j < N) grid[j][i] = c; };
const box = (x, y, w, h, c) => { r(x, y, w, h, "D"); r(x + 1, y + 1, w - 2, h - 2, c); };
// 둥근 배경
box(1, 1, 30, 30, "bg"); r(0, 2, 1, 28, null); r(31, 2, 1, 28, null);
for (const [x, y] of [[1, 1], [30, 1], [1, 30], [30, 30]]) r(x, y, 1, 1, null);
r(2, 2, 28, 1, "D"); r(2, 29, 28, 1, "D"); r(2, 3, 1, 26, "bg2");
// 왕관
r(11, 4, 10, 3, "gold"); r(11, 3, 2, 1, "gold"); r(15, 2, 2, 2, "gold"); r(19, 3, 2, 1, "gold"); r(15, 5, 2, 1, "pink");
// 귀 · 머리
box(4, 12, 24, 9, "gold");
box(6, 7, 20, 17, "gold"); r(9, 9, 10, 1, "W");
// 바이저 · 눈
r(8, 11, 16, 10, "D");
r(11, 13, 3, 5, "mint"); r(18, 13, 3, 5, "mint");
r(14, 19, 4, 1, "mint");
// 몸통 일부
box(10, 24, 12, 5, "W"); r(14, 25, 4, 2, "mintD");

const png = new PNG({ width: N * S, height: N * S });
for (let y = 0; y < N * S; y++) for (let x = 0; x < N * S; x++) {
  const c = grid[(y / S) | 0][(x / S) | 0], i = (y * N * S + x) * 4;
  if (!c) { png.data[i + 3] = 0; continue; }
  const [R, G, B] = C[c]; png.data[i] = R; png.data[i + 1] = G; png.data[i + 2] = B; png.data[i + 3] = 255;
}
const out = resolve(import.meta.dirname, "..", "build");
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "icon.png"), PNG.sync.write(png));
console.log("✔ build/icon.png");
