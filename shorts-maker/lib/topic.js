// 주제 영상: 쇼핑이 아닌 아무 주제로 → 인기 영상(쇼츠·롱폼) 조사 → 형식 추천 → 기획·대본 → 화면 → 영상
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { FFMPEG } from "./paths.js";
import { hasClaudeCredentials } from "./script.js";
import { searchTopic } from "./references.js";
import * as imagegen from "./imagegen.js";
import * as office from "./office.js";

export const SHORT_SECONDS = [30, 45, 60];
export const LONG_MINUTES = [3, 5, 8, 10];
// 롱폼 조회 1회는 시청 시간·광고 수익이 쇼츠보다 훨씬 큼 → 비교할 때 5배로 침 (대략적인 가정)
const LONG_WEIGHT = 5;

// ---------------- 조사 ----------------
const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0;
};
function stats(list) {
  const outs = list.map((v) => v.outlier).filter((x) => x != null);
  return {
    count: list.length,
    medianViews: Math.round(median(list.map((v) => v.views))),
    medianPerDay: Math.round(median(list.map((v) => v.viewsPerDay))),
    topViews: list[0]?.views || 0,
    medianOutlier: outs.length ? Math.round(median(outs) * 10) / 10 : null,
    smallChannelHits: list.filter((v) => v.outlier != null && v.outlier >= 3).length,
    avgDuration: Math.round(list.reduce((a, v) => a + v.duration, 0) / (list.length || 1)),
  };
}
const fmt = (n) => (n >= 10000 ? `${Math.round(n / 1000) / 10}만` : n.toLocaleString("ko-KR"));

/** 두 형식의 성과를 비교해 추천 (이유를 함께 돌려줌) */
export function recommend(shorts, longs) {
  const s = stats(shorts), l = stats(longs);
  const reasons = [];
  if (!s.count && !l.count) return { format: "short", reasons: ["비교할 영상이 없어 쇼츠로 시작하는 것을 권합니다 (만들기 쉽고 빠름)."], shorts: s, long: l };
  if (!l.count) return { format: "short", reasons: ["이 주제는 최근 인기 롱폼이 거의 없습니다. 쇼츠로 시작하세요."], shorts: s, long: l };
  if (!s.count) return { format: "long", reasons: ["이 주제는 최근 인기 쇼츠가 거의 없습니다. 롱폼이 맞는 주제입니다."], shorts: s, long: l };
  const sScore = s.medianPerDay, lScore = l.medianPerDay * LONG_WEIGHT;
  reasons.push(`쇼츠: 보통 조회수 ${fmt(s.medianViews)}회, 하루 ${fmt(s.medianPerDay)}회`);
  reasons.push(`롱폼: 보통 조회수 ${fmt(l.medianViews)}회, 하루 ${fmt(l.medianPerDay)}회 (평균 ${Math.round(l.avgDuration / 60)}분)`);
  if (s.smallChannelHits || l.smallChannelHits)
    reasons.push(`구독자보다 3배 이상 조회된 영상: 쇼츠 ${s.smallChannelHits}개 · 롱폼 ${l.smallChannelHits}개 (작은 채널도 터질 수 있다는 신호)`);
  let format = sScore >= lScore ? "short" : "long";
  // 작은 채널 터짐이 한쪽에 몰려 있으면 그쪽에 가산
  if (l.smallChannelHits >= s.smallChannelHits + 3) format = "long";
  if (s.smallChannelHits >= l.smallChannelHits + 3) format = "short";
  reasons.push(
    format === "short"
      ? "→ 쇼츠 추천: 하루 조회 속도가 롱폼(조회 1회를 5배로 쳐도)보다 빠릅니다."
      : "→ 롱폼 추천: 롱폼 조회 1회의 가치(시청 시간·광고)를 감안하면 롱폼 쪽이 더 유리합니다."
  );
  return { format, reasons, shorts: s, long: l };
}

export async function research({ topic, days = 180 }) {
  const t = office.task("reference", `주제 조사: ${topic}`);
  try {
    t.step(["analyst"], `「${topic}」 인기 쇼츠 찾는 중`, 20);
    const shorts = await searchTopic({ query: topic, kind: "short", days });
    t.step(["analyst"], `「${topic}」 인기 롱폼 찾는 중`, 60);
    const longs = await searchTopic({ query: topic, kind: "long", days });
    const rec = recommend(shorts, longs);
    t.done(`조사 끝! ${rec.format === "short" ? "쇼츠" : "롱폼"} 쪽이 유리해 보여요.`);
    return { topic, shorts, longs, recommend: rec };
  } catch (e) {
    t.fail(e.message);
    throw e;
  }
}

/** 유튜브 연결 없이 화면을 시연하기 위한 예시 결과 (지어낸 값, 링크 없음) */
export function demoResearch(topic) {
  const mk = (kind, i, views, days, subs, dur) => ({
    id: `demo-${kind}-${i}`, kind, url: "", demo: true,
    title: kind === "short" ? [`${topic} 이거 하나만 알면 끝`, `${topic} 90%가 모르는 사실`, `${topic} 1분 정리`, `${topic} 하지 마세요`, `${topic} 현실 꿀팁`, `${topic} 처음이라면`][i % 6]
      : [`${topic} 완벽 정리 (초보자 필수)`, `${topic} 제가 1년 해보고 알게 된 것`, `${topic} 실패하는 이유 5가지`, `${topic} A부터 Z까지`, `${topic} 현직자가 알려주는 진짜 이야기`][i % 5],
    channel: `예시 채널 ${i + 1}`, views, viewsPerDay: Math.round(views / days), likes: Math.round(views * 0.03), comments: Math.round(views * 0.002),
    duration: dur, subscribers: subs, outlier: Math.round((views / subs) * 10) / 10, thumbnail: "", publishedAt: new Date(Date.now() - days * 86400000).toISOString(),
  });
  const shorts = [[2100000, 40, 120000], [1500000, 25, 30000], [980000, 60, 450000], [720000, 15, 8000], [560000, 90, 210000], [430000, 30, 52000]].map(([v, d, s], i) => mk("short", i, v, d, s, 35 + i * 7));
  const longs = [[890000, 120, 310000], [610000, 70, 45000], [420000, 150, 680000], [310000, 40, 21000], [190000, 60, 90000]].map(([v, d, s], i) => mk("long", i, v, d, s, 480 + i * 140));
  return { topic, shorts, longs, recommend: recommend(shorts, longs), demo: true };
}

// ---------------- 기획 · 대본 ----------------
const TopicPlan = z.object({
  angle: z.string().describe("이 영상이 다룰 관점 한 줄 (참고 영상과 겹치지 않는 차별점 포함)"),
  whyRefsWorked: z.string().describe("참고 영상들이 잘 된 이유 2~3문장 (제목·주제·구성 근거)"),
  titleCandidates: z.array(z.string()).describe("유튜브 제목 후보 3개"),
  hook: z.string().describe("화면 위쪽에 띄울 제목 문구 (14자 이내)"),
  thumbnailText: z.string().describe("썸네일 큰 글씨 (10자 이내)"),
  scenes: z.array(z.object({
    chapter: z.string().describe("롱폼: 이 장면이 속한 장(章) 이름. 쇼츠: 빈 문자열"),
    narration: z.string().describe("성우가 읽을 문장 (구어체)"),
    caption: z.string().describe("화면에 크게 띄울 핵심 단어·짧은 문구 (12자 이내)"),
    visual: z.string().describe("이 장면에 어울리는 그림 설명 (영어 한 문장, 글자 없는 장면)"),
  })),
  description: z.string().describe("유튜브 설명란 (롱폼이면 장별 요약 포함)"),
  hashtags: z.array(z.string()).describe("#으로 시작하는 해시태그 5~8개"),
});

const TONE = {
  friendly: "친한 친구가 알려주듯 친근한 말투",
  expert: "전문가가 차분하게 설명하는 신뢰감 있는 말투",
  story: "이야기를 들려주듯 몰입감 있는 말투",
  energetic: "빠르고 텐션 높은 말투",
};

export function targetSeconds(format, length) {
  return format === "long" ? (LONG_MINUTES.includes(+length) ? +length : 5) * 60 : SHORT_SECONDS.includes(+length) ? +length : 45;
}

export async function plan({ topic, format = "short", length, tone = "friendly", refs = [], notes = "" }) {
  if (!String(topic || "").trim()) throw new Error("주제를 입력해 주세요");
  const sec = targetSeconds(format, length);
  const t = office.task("script", `${format === "long" ? "롱폼" : "쇼츠"} 기획: ${topic}`);
  try {
    t.step(["writer", "analyst"], hasClaudeCredentials() ? "참고 영상 분석하고 대본 쓰는 중" : "대본 뼈대 만드는 중");
    let out;
    if (hasClaudeCredentials()) {
      try { out = await claudePlan({ topic, format, sec, tone, refs, notes }); }
      catch (e) { out = templatePlan({ topic, format, sec, refs }); out.warning = `AI 기획 실패(${e.message}) — 뼈대 대본을 넣었습니다. 대본을 직접 채워 주세요.`; }
    } else out = templatePlan({ topic, format, sec, refs });
    Object.assign(out, { kind: "topic", topic, format, targetSeconds: sec });
    out.youtubeTitle = out.titleCandidates?.[0] || topic;
    t.done(`${out.scenes.length}개 장면 대본 완성!`);
    return out;
  } catch (e) {
    t.fail(e.message);
    throw e;
  }
}

async function claudePlan({ topic, format, sec, tone, refs, notes }) {
  const long = format === "long";
  const sceneCount = long ? Math.round(sec / 12) : Math.max(5, Math.round(sec / 5));
  const refText = refs.slice(0, 12).map((v, i) =>
    `${i + 1}. [${v.kind === "long" ? "롱폼" : "쇼츠"} ${Math.round(v.duration / (v.kind === "long" ? 60 : 1))}${v.kind === "long" ? "분" : "초"}] "${v.title}" — 조회 ${v.views?.toLocaleString("ko-KR")}회, 하루 ${v.viewsPerDay?.toLocaleString("ko-KR")}회${v.outlier ? `, 구독자의 ${v.outlier}배` : ""}${v.tags?.length ? `, 태그: ${v.tags.slice(0, 8).join(", ")}` : ""}${v.description ? `\n   설명: ${v.description.slice(0, 300).replace(/\s+/g, " ")}` : ""}`
  ).join("\n");
  const prompt = `당신은 조회수가 잘 나오는 한국어 유튜브 ${long ? "롱폼(가로 영상)" : "쇼츠(세로 영상)"} 기획자이자 작가입니다.
주제: ${topic}
목표 길이: ${long ? `약 ${sec / 60}분` : `약 ${sec}초`}
말투: ${TONE[tone] || TONE.friendly}
${notes ? `추가 요청: ${notes}\n` : ""}
${refText ? `최근 이 주제에서 잘 된 영상들:\n${refText}\n\n이 영상들의 제목·주제 선택·구성에서 통하는 요소를 뽑아 적용하되, 문장과 내용을 그대로 베끼지 말고 새로운 관점으로 만드세요.` : "참고 영상 없이 이 주제에서 사람들이 궁금해할 관점으로 기획하세요."}

규칙:
- 장면 ${sceneCount}개 안팎. 나레이션 전체 글자 수는 약 ${Math.round(sec * 7)}자 (1초에 7자 정도로 읽음).
- ${long ? "인트로(무엇을 알게 되는지 약속) → 3~6개의 장(chapter) → 요약·구독 유도 순서. 각 장면 chapter에 장 이름을 넣으세요. 나레이션은 장면당 2~3문장." : "첫 장면 2초 안에 궁금증을 만드는 훅 → 핵심 내용 빠르게 → 마지막에 저장·팔로우 유도. chapter는 빈 문자열. 나레이션은 장면당 1~2문장."}
- 확실하지 않은 수치·통계·인명·날짜를 지어내지 마세요. 건강·금융·법률은 일반적인 정보로만, 단정하지 마세요.
- visual은 그 장면을 보여 줄 그림 설명(영어, 글자·로고 없이).`;
  const client = new Anthropic();
  // 롱폼은 출력이 길어서 스트리밍으로 받음 (스트리밍이 아니면 10분 넘는 요청으로 보고 SDK가 거절함)
  const stream = client.messages.stream({
    model: process.env.CLAUDE_MODEL || "claude-opus-5-5",
    max_tokens: long ? 32000 : 8000,
    output_config: { effort: "medium", format: zodOutputFormat(TopicPlan) },
    messages: [{ role: "user", content: prompt }],
  });
  const r = await stream.finalMessage();
  if (r.stop_reason === "max_tokens") throw new Error("대본이 너무 길어 중간에 끊겼습니다. 길이를 줄여 보세요");
  if (r.stop_reason === "refusal") throw new Error("모델이 이 주제를 거절했습니다");
  if (!r.parsed_output) throw new Error("대본을 읽지 못했습니다");
  return r.parsed_output;
}

/** Claude 키가 없을 때: 구조만 잡힌 뼈대 (사용자가 내용을 채워야 함) */
function templatePlan({ topic, format, sec, refs }) {
  const long = format === "long";
  const scenes = [];
  const add = (chapter, narration, caption) => scenes.push({ chapter, narration, caption, visual: `An illustrative scene about ${topic}` });
  if (long) {
    const n = Math.max(3, Math.min(6, Math.round(sec / 90)));
    add("인트로", `오늘은 ${topic}에 대해 이야기해 볼게요. 끝까지 보시면 꼭 알아야 할 핵심을 정리해 드립니다.`, topic);
    for (let i = 1; i <= n; i++) {
      add(`${i}. 핵심 포인트`, `${i}번째 핵심 내용을 여기에 적어 주세요.`, `포인트 ${i}`);
      add(`${i}. 핵심 포인트`, `이 내용을 뒷받침하는 설명이나 예시를 여기에 적어 주세요.`, `예시`);
    }
    add("정리", `오늘 내용 정리해 볼게요. 도움이 되셨다면 구독과 좋아요 부탁드립니다.`, "정리");
  } else {
    add("", `${topic}, 이거 모르면 손해예요.`, "이거 모르면 손해");
    for (let i = 1; i <= Math.max(3, Math.round(sec / 12)); i++) add("", `${i}번째 핵심을 한 문장으로 적어 주세요.`, `핵심 ${i}`);
    add("", "도움 됐다면 저장해 두세요!", "저장 필수");
  }
  return {
    angle: `${topic} 핵심 정리`,
    whyRefsWorked: refs.length ? `참고 영상 제목 예: ${refs.slice(0, 3).map((v) => `"${v.title}"`).join(", ")}` : "",
    titleCandidates: [`${topic} 이것만 알면 됩니다`, `${topic} 핵심 정리`, `${topic} 모르면 손해`],
    hook: `${topic}`.slice(0, 14),
    thumbnailText: "핵심 정리",
    scenes,
    description: `${topic} 핵심을 정리했습니다.`,
    hashtags: [`#${topic.replace(/\s+/g, "")}`, "#정보", "#꿀팁"],
    needsEdit: true,
    warning: "Claude 키가 없어 대본 뼈대만 만들었습니다. 아래 대본 칸을 직접 채워 주세요.",
  };
}

// ---------------- 화면 ----------------
const PALETTES = [["0x231e40", "0x5b4bd6"], ["0x0f3d3e", "0x14a38b"], ["0x3a1c2e", "0xe0457b"], ["0x1d2b4f", "0x3f8efc"], ["0x2b2118", "0xf29e4c"], ["0x1b1b1b", "0x6b6b6b"]];

/** 글자 카드 배경 (그라데이션 + 가운데 판). 자막이 위에 크게 얹힘 */
export async function makeCards(dir, count, { landscape }) {
  await mkdir(dir, { recursive: true });
  const [w, h] = landscape ? [1920, 1080] : [1080, 1920];
  const files = [];
  for (let i = 0; i < count; i++) {
    const [a, b] = PALETTES[i % PALETTES.length];
    const out = join(dir, `card_${i}.png`);
    const pw = Math.round(w * (landscape ? 0.8 : 0.86)), ph = Math.round(h * (landscape ? 0.5 : 0.34));
    const vf = `drawbox=x=${(w - pw) / 2}:y=${(h - ph) / 2}:w=${pw}:h=${ph}:color=white@0.10:t=fill,drawbox=x=${(w - pw) / 2}:y=${(h - ph) / 2}:w=${pw}:h=${ph}:color=white@0.35:t=4,vignette=PI/5`;
    try {
      await ff(["-f", "lavfi", "-i", `gradients=s=${w}x${h}:c0=${a}:c1=${b}:x0=0:y0=0:x1=${w}:y1=${h}:d=1`, "-vf", vf, "-frames:v", "1", out]);
    } catch {
      await ff(["-f", "lavfi", "-i", `color=c=${b}:s=${w}x${h}`, "-vf", vf, "-frames:v", "1", out]); // 오래된 ffmpeg
    }
    files.push(out);
  }
  return files;
}
function ff(args) {
  return new Promise((res, rej) => {
    const p = spawn(FFMPEG, ["-loglevel", "error", "-y", ...args]);
    let err = "";
    p.stderr.on("data", (d) => (err += d));
    p.on("error", rej);
    p.on("close", (c) => (c === 0 ? res() : rej(new Error(err.slice(-300)))));
  });
}

/** ChatGPT(Codex CLI)로 장면 그림 n장 */
export async function makeAiImages(dir, script, n, { landscape, onProgress }) {
  const scenes = script.scenes;
  const pick = Array.from({ length: Math.min(n, scenes.length) }, (_, k) => scenes[Math.floor((k * scenes.length) / Math.min(n, scenes.length))]);
  const frame = landscape
    ? "Horizontal landscape image (3:2, 1536x1024) for a Korean YouTube video. Keep the bottom 25% simple because subtitles are overlaid there."
    : "Vertical portrait image (2:3, 1024x1536) for a Korean YouTube Shorts video. Keep the top 20% and bottom 30% simple because captions are overlaid there.";
  const items = pick.map((s, i) => ({
    label: `장면 그림 ${i + 1}`,
    prompt: [`Topic of the video: ${script.topic}.`, `Scene: ${s.visual || s.caption || s.narration}`, frame, "High quality, clean composition, consistent style across images. Absolutely no text, letters, numbers, logos or watermarks."].join("\n"),
  }));
  const made = await imagegen.generate({ items, outDir: dir, onProgress });
  return made.map((m) => m.file);
}

/** 장면마다 쓸 그림 번호를 고르게 배분 */
export function assignImages(script, count) {
  const n = script.scenes.length;
  script.scenes.forEach((s, i) => (s.imageIndex = Math.min(count - 1, Math.floor((i * count) / n))));
  return script;
}

