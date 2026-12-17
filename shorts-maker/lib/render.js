// FFmpeg 렌더링: 장면별(이미지 + 줌 효과 + 나레이션) 클립 → 이어붙이기 → 자막(ASS)·BGM 합성 → 1080x1920 MP4
import { spawn } from "node:child_process";
import { writeFile, mkdir, copyFile, readdir, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { synthesize, estimateSeconds } from "./tts.js";

const W = 1080;
const H = 1920;
const FPS = 30;
import { FONTS_DIR, FFMPEG, FFPROBE } from "./paths.js";
export { FONTS_DIR };

// 자막 필터에는 상대 경로만 안전하게 넘길 수 있음 (Windows 드라이브 문자·공백·한글 경로 문제)
// → 글꼴을 작업 폴더 옆(work/_fonts)에 한 번 복사해 두고 그 상대 경로를 씀
async function localFonts(jobDir) {
  const dir = join(jobDir, "..", "_fonts");
  if (!existsSync(dir)) await mkdir(dir, { recursive: true });
  for (const f of await readdir(FONTS_DIR).catch(() => [])) {
    if (!/\.(ttf|otf)$/i.test(f)) continue;
    const dest = join(dir, f);
    if (!existsSync(dest) || (await stat(dest)).size !== (await stat(join(FONTS_DIR, f))).size) await copyFile(join(FONTS_DIR, f), dest);
  }
  return dir;
}

export function run(cmd, args, { cwd } = {}) {
  return new Promise((res, rej) => {
    const p = spawn(cmd, args, { cwd });
    let err = "";
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", rej);
    p.on("close", (code) =>
      code === 0 ? res(out) : rej(new Error(`${cmd} 실패 (code ${code}): ${err.slice(-1500)}`))
    );
  });
}

async function probeDuration(file) {
  const out = await run(FFPROBE, [
    "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file,
  ]);
  return parseFloat(out) || 0;
}

/**
 * @param {object} opts
 * @param {string} opts.jobDir   작업 폴더
 * @param {string[]} opts.images 이미지 파일 경로들
 * @param {object} opts.script   generateScript 결과(편집 가능)
 * @param {object} opts.product  { name, price }
 * @param {string} [opts.bgm]    배경음악 파일 경로
 * @param {string} [opts.voice]  TTS 목소리
 * @param {string} [opts.rate]   말하기 속도 (예: "+15%")
 * @param {(p:number,msg:string)=>void} [opts.onProgress]
 */
export async function renderShort(opts) {
  const { jobDir, images, script, product = {}, bgm, voice, rate, onProgress = () => {} } = opts;
  if (!images.length) throw new Error("이미지가 최소 1장 필요합니다");
  if (!script?.scenes?.length) throw new Error("대본 장면이 없습니다");
  await mkdir(jobDir, { recursive: true });

  const scenes = script.scenes;
  const total = scenes.length;
  const timeline = [];
  let voiceFailed = 0;

  // 1) 장면별 음성 + 영상 클립
  for (let i = 0; i < total; i++) {
    const s = scenes[i];
    onProgress(5 + Math.round((i / total) * 70), `장면 ${i + 1}/${total} 음성·영상 생성 중`);
    const audioPath = join(jobDir, `voice_${i}.mp3`);
    let audioDur = 0;
    let hasVoice = false;
    if (voice !== "none") {
      try {
        await synthesize(s.narration, audioPath, { voice, rate });
        audioDur = await probeDuration(audioPath);
        hasVoice = audioDur > 0;
      } catch (e) {
        voiceFailed++;
        console.warn(`[tts] 장면 ${i + 1} 음성 생성 실패: ${e.message}`);
      }
    }
    const dur = +(hasVoice ? audioDur + 0.35 : estimateSeconds(s.narration)).toFixed(2);
    const img = images[Math.min(images.length - 1, Math.max(0, s.imageIndex ?? i % images.length))];
    const clip = join(jobDir, `clip_${i}.mp4`);
    await renderSceneClip({ img, audio: hasVoice ? audioPath : null, dur, out: clip, zoomIn: i % 2 === 0 });
    timeline.push({ ...s, dur, clip });
  }

  // 2) 이어붙이기
  onProgress(80, "클립 이어붙이는 중");
  const listFile = join(jobDir, "list.txt");
  await writeFile(listFile, timeline.map((t) => `file '${t.clip.replace(/'/g, "'\\''")}'`).join("\n"));
  const joined = join(jobDir, "joined.mp4");
  await run(FFMPEG, ["-y", "-f", "concat", "-safe", "0", "-i", listFile, "-c", "copy", joined]);

  // 3) 자막 + BGM 최종 합성
  onProgress(88, "자막·배경음악 합성 중");
  const ass = buildASS({ timeline, hook: script.hook || product.name || "", price: product.price });
  await writeFile(join(jobDir, "subs.ass"), ass);

  const fontsRel = relative(jobDir, await localFonts(jobDir)).split("\\").join("/");
  const args = ["-y", "-i", "joined.mp4"];
  let filter = `[0:v]subtitles=subs.ass:fontsdir=${fontsRel}[v]`;
  let amap = "0:a";
  if (bgm && existsSync(bgm)) {
    const bgmLocal = join(jobDir, "bgm" + (bgm.match(/\.\w+$/)?.[0] || ".mp3"));
    if (resolve(bgm) !== resolve(bgmLocal)) await copyFile(bgm, bgmLocal);
    args.push("-stream_loop", "-1", "-i", relative(jobDir, bgmLocal));
    filter += `;[1:a]volume=0.13[b];[0:a][b]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[a]`;
    amap = "[a]";
  }
  args.push(
    "-filter_complex", filter, "-map", "[v]", "-map", amap,
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", "-shortest", "final.mp4"
  );
  await run(FFMPEG, args, { cwd: jobDir });

  const duration = timeline.reduce((a, t) => a + t.dur, 0);
  onProgress(100, "완료");
  return {
    output: join(jobDir, "final.mp4"),
    duration,
    warning: voiceFailed
      ? `${voiceFailed}개 장면의 음성 생성에 실패해 무음으로 처리했습니다 (인터넷 연결/Edge TTS 접속 확인).`
      : undefined,
  };
}

export async function renderSceneClip({ img, audio, dur, out, zoomIn }) {
  const frames = Math.ceil(dur * FPS);
  // 1.5배 해상도로 합성 후 zoompan으로 축소 → 줌 떨림 감소
  const SW = W * 1.5;
  const SH = H * 1.5;
  const z = zoomIn ? `min(1+0.10*on/${frames},1.10)` : `max(1.10-0.10*on/${frames},1.0)`;
  const vf =
    `[0:v]scale=${SW}:${SH}:force_original_aspect_ratio=increase,crop=${SW}:${SH},boxblur=40:3,eq=brightness=-0.18[bg];` +
    `[0:v]scale=${Math.round(SW * 0.92)}:${Math.round(SH * 0.62)}:force_original_aspect_ratio=decrease[fg];` +
    `[bg][fg]overlay=(W-w)/2:(H-h)/2-${Math.round(SH * 0.02)},` +
    `zoompan=z='${z}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${W}x${H}:fps=${FPS},format=yuv420p[v]`;
  const args = ["-y", "-i", img];
  if (audio) args.push("-i", audio);
  else args.push("-f", "lavfi", "-t", String(dur), "-i", "anullsrc=r=44100:cl=stereo");
  args.push(
    "-filter_complex", vf + `;[1:a]aresample=44100,aformat=channel_layouts=stereo,apad[a]`,
    "-map", "[v]", "-map", "[a]", "-t", String(dur),
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-r", String(FPS),
    "-c:a", "aac", "-b:a", "160k", "-ar", "44100", out
  );
  await run(FFMPEG, args);
}

// ---------- 자막(ASS) ----------
function ts(sec) {
  const cs = Math.round(sec * 100);
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs % 100).padStart(2, "0")}`;
}
const esc = (t) => String(t ?? "").replace(/\p{Extended_Pictographic}|\uFE0F/gu, "").trim().replace(/[{}]/g, "").replace(/\\/g, "＼").replace(/\r?\n/g, "\\N");

// 나레이션을 짧은 자막 덩어리로 나누고 글자 수 비율로 시간 배분
function chunkNarration(text, maxLen = 16) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const chunks = [];
  let cur = "";
  for (const w of words) {
    if ((cur + " " + w).trim().length > maxLen && cur) {
      chunks.push(cur);
      cur = w;
    } else cur = (cur + " " + w).trim();
    if (/[.!?…~]$/.test(cur)) {
      chunks.push(cur);
      cur = "";
    }
  }
  if (cur) chunks.push(cur);
  return chunks;
}

export function buildASS({ timeline, hook, price }) {
  const total = timeline.reduce((a, t) => a + t.dur, 0);
  const font = "Noto Sans KR";
  // 색상: &HAABBGGRR
  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Hook,${font},92,&H00FFFFFF,&H00FFFFFF,&H002E2EE8,&H00000000,1,0,0,0,100,100,0,0,3,18,0,8,60,60,170,1
Style: Price,${font},62,&H00111111,&H00111111,&H0000E5FF,&H00000000,1,0,0,0,100,100,0,0,3,14,0,8,60,60,330,1
Style: Caption,${font},96,&H0000E5FF,&H0000E5FF,&H00000000,&H96000000,1,0,0,0,100,100,0,0,1,8,4,2,60,60,520,1
Style: Sub,${font},62,&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,1,0,0,0,100,100,0,0,1,6,2,2,70,70,260,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
  const ev = [];
  if (hook) ev.push(`Dialogue: 2,${ts(0)},${ts(total)},Hook,,0,0,0,,${esc(hook)}`);
  if (price) ev.push(`Dialogue: 2,${ts(0)},${ts(total)},Price,,0,0,0,,${esc(price)}`);

  let t0 = 0;
  for (const s of timeline) {
    const start = t0;
    const end = t0 + s.dur;
    if (s.caption) {
      ev.push(
        `Dialogue: 1,${ts(start)},${ts(end)},Caption,,0,0,0,,{\\fscx70\\fscy70\\t(0,140,\\fscx100\\fscy100)}${esc(s.caption)}`
      );
    }
    const chunks = chunkNarration(s.narration);
    const totalChars = chunks.reduce((a, c) => a + c.length, 0) || 1;
    const speak = Math.max(0.5, s.dur - 0.35);
    let c0 = start;
    for (const c of chunks) {
      const d = (c.length / totalChars) * speak;
      ev.push(`Dialogue: 0,${ts(c0)},${ts(Math.min(end, c0 + d))},Sub,,0,0,0,,${esc(c)}`);
      c0 += d;
    }
    t0 = end;
  }
  return header + ev.join("\n") + "\n";
}
