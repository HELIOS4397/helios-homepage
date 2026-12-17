// AI 오피스 꾸미기: ChatGPT(Codex CLI) 이미지 생성으로 가구·안드로이드 로봇 그림을 만들어 적용
//
// 1) 기준 그림 2장(책상, 대표 로봇)을 먼저 만들고
// 2) 나머지는 그 2장을 참고 이미지로 넘겨 같은 화풍으로 맞춤
// 3) 배경 제거·여백 자르기·축소 후 office-art/ 에 저장, manifest.json 갱신
import { mkdir, readFile, writeFile, rm, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ROOT, WORK } from "./pipeline.js";
import { generate } from "./imagegen.js";
import { processSprite } from "./sprite.js";

export const ART_DIR = join(ROOT, "office-art");
const RAW_DIR = join(WORK, "office-art-raw");
const MANIFEST = join(ART_DIR, "manifest.json");

const STYLE =
  "Crisp retro pixel art sprite for a cozy office-management game (16-bit era look, chunky readable pixels, no anti-aliasing blur). " +
  "Front-facing 3/4 top-down view. Every shape has a thick dark navy outline (#231E40). Palette: warm peach and terracotta wood (#FFCC92, #97576A), " +
  "dusty purple (#63588B), cream white (#FFF6E4), mint (#6CF5D3), sky blue (#78BEFF), pink (#FF91AE), gold (#FFD35C). Flat colors with one highlight tone, no gradients. " +
  "One single isolated object, centered, with generous empty margin around it, on a fully transparent background (PNG alpha). " +
  "If transparency is impossible, use one flat solid pure green (#00FF00) background with no shadow, gradient or pattern. " +
  "No text, letters, numbers, logos, watermark, floor tiles or cast floor shadow.";

const ANDROID =
  "A cute boxy little robot character, full body from antenna to feet, standing and facing the viewer. " +
  "Wide rounded-square head in {accent} with small side ear blocks and a white highlight stripe on top, " +
  "a dark navy visor screen face with two tall glowing {eye} pixel eyes, cream-white small body with a {accent} chest light, " +
  "cream-white block arms, short {accent} block legs, and (unless told otherwise) a thin dark antenna with a small {accent} block on top.";

const ROBOTS = {
  director: { label: "대표", accent: "gold (#FFD35C)", eye: "pale mint (#A3FFF6)", extra: "Leader of the company: a small gold pixel crown with a pink gem on top of the head, no antenna." },
  planner: { label: "기획팀장", accent: "sky blue (#78BEFF)", eye: "pale mint (#A3FFF6)", extra: "Team leader, no antenna: dark headset with a small mic, gold chest light, holding a clipboard." },
  scout: { label: "상품분석봇", accent: "light cyan (#8FE3FF)", eye: "pale mint (#A3FFF6)", extra: "Holding a big magnifying glass, a small shopping bag icon hologram near the hand." },
  analyst: { label: "트렌드분석봇", accent: "lavender (#BF9AFF)", eye: "pale mint (#A3FFF6)", extra: "A small floating holographic bar chart with an upward arrow next to one hand." },
  writer: { label: "대본작가봇", accent: "mint (#6CF5D3)", eye: "pale mint (#A3FFF6)", extra: "Holding a big pencil and an open notebook, a tiny beret." },
  producer: { label: "제작팀장", accent: "orange (#FFA25C)", eye: "pale mint (#A3FFF6)", extra: "Team leader, no antenna: dark headset with a small mic, gold chest light, holding a megaphone." },
  painter: { label: "이미지봇", accent: "lime (#C8F27A)", eye: "pale mint (#A3FFF6)", extra: "Wearing an artist beret, holding a paintbrush and a color palette." },
  voice: { label: "성우봇", accent: "pink (#FF91AE)", eye: "pale mint (#A3FFF6)", extra: "Wearing big studio headphones, holding a vintage microphone." },
  editor: { label: "편집봇", accent: "coral red (#FF7B6B)", eye: "pale mint (#A3FFF6)", extra: "Holding a film clapperboard, a small film-reel shoulder decoration." },
  publisher: { label: "배포팀장", accent: "emerald mint (#4FE0A8)", eye: "pale mint (#A3FFF6)", extra: "Team leader, no antenna: dark headset with a small mic, gold chest light, holding a paper airplane." },
  yt: { label: "유튜브봇", accent: "red (#FF6A7A)", eye: "pale mint (#A3FFF6)", extra: "Carrying a compact video camera on the shoulder." },
  ig: { label: "인스타봇", accent: "bubblegum pink (#FF9EE0)", eye: "pale mint (#A3FFF6)", extra: "Holding a smartphone up taking a photo, a small camera icon hologram (generic, not a brand logo)." },
  tt: { label: "틱톡봇", accent: "aqua (#7FF0F0)", eye: "pale mint (#A3FFF6)", extra: "Wearing DJ headphones around the neck, a floating music note hologram." },
};

const PROPS = {
  desk: { label: "책상", box: [112, 84], prompt: "A pixel-art peach wooden office desk with a mauve front panel, wide (about 3 times wider than deep), with one computer monitor showing a dark screen facing the viewer, a keyboard, a coffee mug, a tiny potted succulent and a few papers. No chair." },
  desk_director: { label: "대표 책상", box: [120, 92], prompt: "A large dark plum wooden executive desk with a gold trim, wide, with two monitors facing the viewer, a brass desk lamp, a small golden trophy and a blank nameplate. No chair." },
  table: { label: "회의 테이블", box: [200, 100], prompt: "A long rounded rectangular meeting table (about 3 times longer than wide) in light wood, with 8 modern office chairs around it, two laptops, notebooks and coffee cups on top." },
  sofa: { label: "소파", box: [104, 60], prompt: "A comfy modern two-seat lavender sofa with soft cushions and a knitted throw blanket." },
  coffee: { label: "커피바", box: [104, 76], prompt: "A small office coffee bar counter with an espresso machine, a stack of cups, a jar of cookies and a small potted plant." },
  server: { label: "서버랙", box: [104, 96], prompt: "A neat row of three tall black server racks with glowing blue and green status LEDs and tidy cables." },
  cooler: { label: "정수기", box: [36, 64], prompt: "A modern office water cooler with a blue water bottle on top." },
  plant: { label: "화분", box: [40, 58], prompt: "A lush potted monstera plant in a round terracotta pot." },
  shelf: { label: "책장", box: [72, 76], prompt: "A wooden bookshelf with colorful books, a small globe and a trophy, three shelves." },
};

export const ASSETS = [
  ...Object.entries(ROBOTS).map(([id, r]) => ({
    id: `robot_${id}`,
    kind: "robot",
    label: r.label,
    box: [56, 64],
    prompt: `${ANDROID.replaceAll("{accent}", r.accent).replaceAll("{eye}", r.eye)} ${r.extra}\n${STYLE}`,
  })),
  ...Object.entries(PROPS).map(([id, p]) => ({ id: `prop_${id}`, kind: "prop", label: p.label, box: p.box, prompt: `${p.prompt}\n${STYLE}` })),
];
const ANCHORS = ["prop_desk", "robot_director"];

// ---------------- manifest ----------------
export async function readManifest() {
  try {
    return JSON.parse(await readFile(MANIFEST, "utf8"));
  } catch {
    return { version: 0, assets: {} };
  }
}
async function saveManifest(m) {
  await mkdir(ART_DIR, { recursive: true });
  m.version = Date.now();
  await writeFile(MANIFEST, JSON.stringify(m, null, 2));
}

export async function artStatus() {
  const m = await readManifest();
  return {
    version: m.version,
    assets: ASSETS.map((a) => ({ id: a.id, kind: a.kind, label: a.label, ...(m.assets[a.id] || {}), has: Boolean(m.assets[a.id]?.file) })),
  };
}

export async function resetArt() {
  if (existsSync(ART_DIR)) for (const f of await readdir(ART_DIR)) await rm(join(ART_DIR, f), { force: true });
  await saveManifest({ assets: {} });
}

// ---------------- 생성 ----------------
let running = null;
export const isRunning = () => Boolean(running);

/**
 * @param {object} o
 * @param {string[]} [o.ids]     만들 그림 id (없으면 전부)
 * @param {boolean} [o.missingOnly]  이미 있는 그림은 건너뜀
 * @param {(pct:number,msg:string)=>void} [o.onProgress]
 */
export async function generateArt({ ids, missingOnly = false, onProgress } = {}) {
  if (running) throw new Error("이미 사무실 그림을 만드는 중입니다");
  running = true;
  try {
    const m = await readManifest();
    let targets = ASSETS.filter((a) => !ids?.length || ids.includes(a.id));
    if (missingOnly) targets = targets.filter((a) => !m.assets[a.id]?.file);
    if (!targets.length) throw new Error("새로 만들 그림이 없습니다");
    await mkdir(ART_DIR, { recursive: true });
    await mkdir(RAW_DIR, { recursive: true });

    // 화풍 기준: 이미 만든 기준 그림이 있으면 재사용, 없으면 먼저 만듦
    const anchorFiles = () => ANCHORS.map((id) => m.assets[id]?.raw).filter((f) => f && existsSync(f));
    const needAnchors = ANCHORS.filter((id) => targets.some((t) => t.id === id) || !m.assets[id]?.raw);
    const anchorTargets = ASSETS.filter((a) => needAnchors.includes(a.id));
    const rest = targets.filter((t) => !needAnchors.includes(t.id));
    const batches = [];
    if (anchorTargets.length) batches.push({ items: anchorTargets, anchor: true });
    for (let i = 0; i < rest.length; i += 4) batches.push({ items: rest.slice(i, i + 4) });

    const total = anchorTargets.length + rest.length;
    let done = 0;
    const failed = [];
    for (const [bi, batch] of batches.entries()) {
      const refs = batch.anchor ? [] : anchorFiles();
      const label = batch.items.map((a) => a.label).join(", ");
      const outDir = join(RAW_DIR, `${Date.now()}-${bi}`);
      let results = [];
      try {
        results = await generate({
          items: batch.items.map((a) => ({ prompt: a.prompt, label: a.id })),
          refs,
          refNote:
            "They are the established art style for this game. Match their style exactly (outline weight, shading, palette, perspective, level of detail, character design language). Do not copy their subject.",
          outDir,
          onProgress: (p, msg) => onProgress?.(Math.round(((done + (p / 100) * batch.items.length) / total) * 100), `ChatGPT로 사무실 그림 (${done}/${total}) · ${label} · ${msg}`),
        });
      } catch (e) {
        // 로그인·한도 문제는 계속해도 같으므로 중단
        if (/로그인|설치|한도|사용할 수 없습니다/.test(e.message)) throw e;
        failed.push(`${label}: ${e.message}`);
      }
      for (const r of results) {
        const a = ASSETS.find((x) => x.id === r.label);
        try {
          const file = `${a.id}.png`;
          const info = await processSprite(r.file, join(ART_DIR, file), { maxW: a.box[0], maxH: a.box[1] });
          m.assets[a.id] = { file, w: info.w, h: info.h, raw: r.file, generatedAt: new Date().toISOString(), removedBackground: info.removedBackground };
        } catch (e) {
          failed.push(`${a.label}: ${e.message}`);
        }
      }
      for (const a of batch.items) if (!results.some((r) => r.label === a.id) && !failed.some((f) => f.startsWith(a.label))) failed.push(`${a.label}: 그림이 만들어지지 않았습니다`);
      done += batch.items.length;
      await saveManifest(m); // 한 묶음 끝날 때마다 화면에 바로 반영
      onProgress?.(Math.round((done / total) * 100), `사무실 그림 ${done}/${total} 처리됨`);
    }
    return { made: total - failed.length, total, failed };
  } finally {
    running = null;
  }
}
