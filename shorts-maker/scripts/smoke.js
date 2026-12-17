// 빠른 점검: 앱에 들어갈 FFmpeg가 자막(libass)을 지원하는지, 서버가 뜨고 화면을 주는지
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ffmpeg = process.env.FFMPEG_PATH || require("ffmpeg-static");
const ffprobe = process.env.FFPROBE_PATH || require("@ffprobe-installer/ffprobe").path;
const ok = (m) => console.log("✔", m);

console.log(execFileSync(ffmpeg, ["-version"], { encoding: "utf8" }).split("\n")[0]);
const filters = execFileSync(ffmpeg, ["-hide_banner", "-filters"], { encoding: "utf8" });
for (const f of ["subtitles", "zoompan"]) if (!new RegExp(`\\s${f}\\s`).test(filters)) throw new Error(`FFmpeg에 ${f} 필터 없음`);
ok("FFmpeg 자막·줌 필터");
execFileSync(ffprobe, ["-version"]);
ok("ffprobe");

const dir = mkdtempSync(join(tmpdir(), "shorts-smoke-"));
const port = String(39000 + Math.floor(Math.random() * 500));
const srv = spawn(process.execPath, ["server.js"], {
  cwd: join(import.meta.dirname, ".."),
  env: { ...process.env, PORT: port, SHORTS_DATA_DIR: dir, FFMPEG_PATH: ffmpeg, FFPROBE_PATH: ffprobe },
  stdio: ["ignore", "pipe", "pipe"],
});
let log = ""; srv.stdout.on("data", (d) => (log += d)); srv.stderr.on("data", (d) => (log += d));
try {
  let up = false;
  for (let i = 0; i < 100 && !up; i++) { await new Promise((r) => setTimeout(r, 150)); try { up = (await fetch(`http://localhost:${port}/`)).ok; } catch {} }
  if (!up) throw new Error("서버가 뜨지 않음\n" + log);
  for (const p of ["/", "/office.html", "/api/office/art", "/api/library"]) {
    const r = await fetch(`http://localhost:${port}${p}`);
    if (!r.ok) throw new Error(`${p} → ${r.status}`);
  }
  ok("서버 · 화면 · API");
} finally {
  srv.kill();
  rmSync(dir, { recursive: true, force: true });
}
console.log("모든 점검 통과");
