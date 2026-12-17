// 레퍼런스: 잘 된 쇼핑 쇼츠의 "공식"(훅·구조·호흡·제목)을 뽑아 대본 생성에 적용
//  1) 기본 공식(PRESETS): 공개된 숏폼 분석 자료에서 반복되는 패턴을 정리한 것
//  2) 유튜브 검색: 최근 N일 안에 올라온 조회수 M회 이상 쇼츠를 찾음 (YouTube Data API)
//  3) 분석: 고른 영상들의 제목·설명·태그·통계·썸네일을 Claude가 분석해 공식으로 저장
import { youtube as ytApi } from "@googleapis/youtube";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { readdir, readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { getReadClient } from "./youtube.js";
import { hasClaudeCredentials } from "./script.js";

import { REF_DIR } from "./paths.js";

// ---------------- 기본 공식 ----------------
export const PRESETS = [
  {
    id: "outcome-first",
    name: "결과 먼저 보여주기",
    summary: "첫 2초에 완성된 결과·변화를 보여주고, 어떻게 했는지 거꾸로 풀어가는 구조",
    hookType: "결과/변화 선공개",
    hookFormula: "[놀라운 결과 장면] + '이거 ○○로 한 거예요'",
    hookExamples: ["이거 10초 만에 된 거 실화?", "이 차이 보이세요?", "청소 전후 실화냐"],
    structure: [
      { beat: "결과 선공개 훅", purpose: "완성된 결과·변화를 바로 보여줘서 스크롤을 멈추게 함", seconds: 2 },
      { beat: "원래의 불편", purpose: "이게 없었을 때 얼마나 번거로웠는지 공감", seconds: 3 },
      { beat: "제품 등장·사용", purpose: "제품으로 해결하는 과정을 보여줌", seconds: 6 },
      { beat: "디테일 장점", purpose: "구체적인 장점 1~2개", seconds: 5 },
      { beat: "결과 재확인 + 가격", purpose: "결과를 다시 보여주고 가격으로 확신", seconds: 4 },
      { beat: "CTA", purpose: "고정 댓글/설명란 링크로 유도", seconds: 3 },
    ],
    pacing: { sceneCount: 6, avgSceneSeconds: 3.8 },
    captionStyle: "결과를 강조하는 짧은 감탄형 자막, 숫자(시간·횟수) 크게",
    titleFormula: "[결과/변화] + [걸린 시간 또는 쉬운 정도] + #shorts",
    ctaStyle: "결과를 원하면 링크 확인",
    whyItWorks: "숏폼 분석 자료들에서 첫 2초에 결과나 변화를 보여주는 훅이 가장 높은 시청 지속률을 보인다는 결과가 반복해서 나옴",
    source: "preset",
  },
  {
    id: "price-shock",
    name: "가격 반전 (가성비 충격)",
    summary: "가격을 화면에 바로 띄우고 '이 가격에 이게 된다고?' 반전을 주는 구조",
    hookType: "가격 노출/반전",
    hookFormula: "'이게 ○○원이라고?' + 제품 클로즈업",
    hookExamples: ["이게 9,900원이라고?", "만 원도 안 하는데 이 퀄리티?", "비싼 거 살 필요 없었네"],
    structure: [
      { beat: "가격 반전 훅", purpose: "가격을 첫 장면에 크게 노출하고 놀라움 유도", seconds: 2 },
      { beat: "기대 이상 포인트 1", purpose: "가격 대비 놀라운 기능", seconds: 4 },
      { beat: "기대 이상 포인트 2", purpose: "두 번째 장점, 빠른 컷", seconds: 4 },
      { beat: "비싼 제품과 비교", purpose: "비싼 제품과 비교해 가성비 강조", seconds: 4 },
      { beat: "CTA", purpose: "품절/가격 변동 전에 확인 유도", seconds: 3 },
    ],
    pacing: { sceneCount: 5, avgSceneSeconds: 3.4 },
    captionStyle: "가격 숫자를 가장 크게, 감탄 자막('실화?', '미쳤다') 짧게",
    titleFormula: "[가격] + [놀라운 점] + #shorts",
    ctaStyle: "가격 바뀌기 전에 링크 확인",
    whyItWorks: "100만 뷰를 넘긴 저가 추천템 영상들이 가격(대부분 5천원 이하)을 화면에 그대로 노출하며 빠르게 나열하는 공통점이 보고됨",
    source: "preset",
  },
  {
    id: "problem-solution",
    name: "문제 → 해결 → 결과",
    summary: "누구나 겪는 불편을 먼저 보여주고 제품으로 해결, 결과로 마무리하는 정석 구조",
    hookType: "공감/문제 제기",
    hookFormula: "'○○할 때 이거 진짜 짜증나죠?' + 불편 장면",
    hookExamples: ["아직도 이렇게 하세요?", "이거 매일 겪는 사람 손", "○○ 때문에 스트레스 받는 분"],
    structure: [
      { beat: "문제 제기 훅", purpose: "타깃이 바로 공감할 불편 상황", seconds: 3 },
      { beat: "해결책 등장", purpose: "제품 소개, 한 문장으로 무엇을 해결하는지", seconds: 4 },
      { beat: "사용 시연", purpose: "실제로 쓰는 모습, 쉬움 강조", seconds: 6 },
      { beat: "결과", purpose: "해결된 결과 보여주기", seconds: 4 },
      { beat: "가격/구성", purpose: "가격과 구성으로 구매 이유", seconds: 3 },
      { beat: "CTA", purpose: "링크 유도", seconds: 3 },
    ],
    pacing: { sceneCount: 6, avgSceneSeconds: 3.8 },
    captionStyle: "문제는 의문형, 해결은 단정형 짧은 자막",
    titleFormula: "[문제 상황] + [해결 한 줄] + #shorts",
    ctaStyle: "같은 고민이면 링크 확인",
    whyItWorks: "숏폼 상품 영상에서 가장 흔한 고전환 템플릿(문제 2~3초, 해결 5~10초, 결과 3~5초)",
    source: "preset",
  },
  {
    id: "honest-review",
    name: "솔직 후기 (내돈내산)",
    summary: "광고 같지 않은 1인칭 후기 톤으로 신뢰를 주고, 단점도 살짝 언급하는 구조",
    hookType: "솔직 고백/반전 후기",
    hookFormula: "'내돈내산인데 솔직히 말할게요' / '반신반의하고 샀는데'",
    hookExamples: ["반신반의하고 샀는데 이건 인정", "광고 아니고 진짜 써본 후기", "이거 산 거 후회 안 하는 이유"],
    structure: [
      { beat: "고백형 훅", purpose: "실사용자 신뢰 확보", seconds: 3 },
      { beat: "산 이유", purpose: "어떤 고민 때문에 샀는지", seconds: 4 },
      { beat: "좋았던 점 1", purpose: "가장 큰 장점", seconds: 4 },
      { beat: "좋았던 점 2", purpose: "의외의 장점", seconds: 4 },
      { beat: "아쉬운 점(사소)", purpose: "작은 단점으로 신뢰도 상승", seconds: 3 },
      { beat: "총평 + CTA", purpose: "추천 대상과 링크", seconds: 4 },
    ],
    pacing: { sceneCount: 6, avgSceneSeconds: 3.7 },
    captionStyle: "대화체 자막, 핵심 단어만 강조",
    titleFormula: "[반신반의/솔직] + [제품] + 후기 #shorts",
    ctaStyle: "궁금하면 고정 댓글",
    whyItWorks: "광고 느낌이 덜해 끝까지 보는 비율과 댓글 반응이 높음",
    source: "preset",
  },
  {
    id: "before-after",
    name: "비교 (전 vs 후 / 이거 vs 저거)",
    summary: "기존 방식이나 비싼 제품과 나란히 비교해서 차이를 눈으로 확인시키는 구조",
    hookType: "비교/대결",
    hookFormula: "'○○ vs ○○, 차이 보이세요?'",
    hookExamples: ["10만원짜리 vs 1만원짜리", "쓰기 전 vs 쓴 후", "손으로 할 때 vs 이거 쓸 때"],
    structure: [
      { beat: "비교 훅", purpose: "두 가지를 나란히 놓고 질문", seconds: 2 },
      { beat: "기존 방식", purpose: "기존 방식의 한계", seconds: 4 },
      { beat: "제품 사용", purpose: "제품으로 했을 때", seconds: 5 },
      { beat: "차이 정리", purpose: "차이를 숫자/결과로 정리", seconds: 4 },
      { beat: "CTA", purpose: "링크 유도", seconds: 3 },
    ],
    pacing: { sceneCount: 5, avgSceneSeconds: 3.6 },
    captionStyle: "VS 자막, 전/후 라벨, 차이 수치 강조",
    titleFormula: "[A] vs [B] + 결과 #shorts",
    ctaStyle: "차이 직접 확인하려면 링크",
    whyItWorks: "눈으로 바로 비교가 되어 첫 장면에서 이해가 끝나고, 반복 시청이 많음",
    source: "preset",
  },
];

// ---------------- 유튜브 검색 ----------------
function parseISODuration(d) {
  const m = String(d || "").match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  return m ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : 0;
}

export function extractVideoIds(text) {
  const ids = new Set();
  for (const m of String(text).matchAll(/(?:shorts\/|v=|youtu\.be\/|embed\/)([\w-]{11})/g)) ids.add(m[1]);
  for (const t of String(text).split(/\s+/)) if (/^[\w-]{11}$/.test(t)) ids.add(t);
  return [...ids];
}

async function ytClient() {
  if (process.env.YOUTUBE_API_KEY) return ytApi({ version: "v3", auth: process.env.YOUTUBE_API_KEY });
  const auth = await getReadClient();
  if (!auth) {
    throw new Error("유튜브 검색에는 구글 계정 연결(5단계) 또는 YOUTUBE_API_KEY 환경변수가 필요합니다");
  }
  return ytApi({ version: "v3", auth });
}

async function videoDetails(yt, ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += 50) {
    const r = await yt.videos.list({ part: ["snippet", "statistics", "contentDetails"], id: ids.slice(i, i + 50) });
    for (const v of r.data.items || []) {
      const views = +v.statistics?.viewCount || 0;
      const days = Math.max(1, (Date.now() - new Date(v.snippet.publishedAt)) / 86400000);
      out.push({
        id: v.id,
        url: `https://youtube.com/shorts/${v.id}`,
        title: v.snippet.title,
        description: (v.snippet.description || "").slice(0, 1500),
        tags: (v.snippet.tags || []).slice(0, 20),
        channel: v.snippet.channelTitle,
        channelId: v.snippet.channelId,
        publishedAt: v.snippet.publishedAt,
        thumbnail: v.snippet.thumbnails?.high?.url || v.snippet.thumbnails?.default?.url,
        duration: parseISODuration(v.contentDetails?.duration),
        views,
        likes: +v.statistics?.likeCount || 0,
        comments: +v.statistics?.commentCount || 0,
        viewsPerDay: Math.round(views / days),
      });
    }
  }
  return out;
}

/** 최근 days일 안에 올라온, 조회수 minViews 이상인 쇼츠 검색 (search.list 1회 = 할당량 100) */
export async function findViral({ query = "추천템", days = 90, minViews = 1_000_000, max = 24 } = {}) {
  const yt = await ytClient();
  const publishedAfter = new Date(Date.now() - days * 86400000).toISOString();
  const r = await yt.search.list({
    part: ["id"],
    q: `${query} #shorts`,
    type: ["video"],
    videoDuration: "short",
    order: "viewCount",
    publishedAfter,
    regionCode: "KR",
    relevanceLanguage: "ko",
    maxResults: 50,
  });
  const ids = (r.data.items || []).map((i) => i.id?.videoId).filter(Boolean);
  const videos = await videoDetails(yt, ids);
  return videos
    .filter((v) => v.duration > 0 && v.duration <= 180 && v.views >= minViews)
    .sort((a, b) => b.views - a.views)
    .slice(0, max);
}

/** URL로 직접 고른 영상 정보 (videos.list = 할당량 1) */
export async function lookupVideos(text) {
  const ids = extractVideoIds(text);
  if (!ids.length) throw new Error("유튜브 영상 주소를 찾지 못했습니다");
  return videoDetails(await ytClient(), ids.slice(0, 10));
}

// ---------------- 분석 ----------------
const PatternSchema = z.object({
  name: z.string().describe("이 공식의 짧은 이름 (예: '가격 반전 + 빠른 나열')"),
  summary: z.string().describe("한두 문장 요약"),
  hookType: z.string(),
  hookFormula: z.string().describe("다른 상품에도 쓸 수 있는 빈칸형 훅 공식"),
  hookExamples: z.array(z.string()).describe("공식을 응용한 새 예시 3개 (원본 문장 그대로 복사 금지)"),
  structure: z.array(
    z.object({ beat: z.string(), purpose: z.string(), seconds: z.number() })
  ),
  pacing: z.object({ sceneCount: z.number().int(), avgSceneSeconds: z.number() }),
  captionStyle: z.string(),
  titleFormula: z.string(),
  ctaStyle: z.string(),
  whyItWorks: z.string().describe("성과 지표와 근거를 들어 왜 잘 됐는지"),
  cautions: z.string().describe("따라 할 때 주의점 (과장 광고, 저작권, 원본 복제 금지 등)"),
});

export async function analyzeReferences(videos, notes = "") {
  if (!videos?.length) throw new Error("분석할 영상을 1개 이상 골라주세요");
  const pattern = hasClaudeCredentials() ? await claudeAnalyze(videos, notes) : heuristicAnalyze(videos);
  pattern.id = `ref-${Date.now().toString(36)}`;
  pattern.source = hasClaudeCredentials() ? "claude" : "heuristic";
  pattern.createdAt = new Date().toISOString();
  pattern.references = videos.map(({ id, url, title, channel, views, likes, comments, publishedAt, thumbnail }) => ({
    id, url, title, channel, views, likes, comments, publishedAt, thumbnail,
  }));
  await mkdir(REF_DIR, { recursive: true });
  await writeFile(join(REF_DIR, pattern.id + ".json"), JSON.stringify(pattern, null, 2));
  return pattern;
}

async function claudeAnalyze(videos, notes) {
  const client = new Anthropic();
  const content = [];
  videos.slice(0, 8).forEach((v, i) => {
    if (v.thumbnail) content.push({ type: "image", source: { type: "url", url: v.thumbnail } });
    content.push({
      type: "text",
      text:
        `[레퍼런스 ${i + 1}] (위 이미지는 썸네일)\n제목: ${v.title}\n채널: ${v.channel}\n` +
        `조회수 ${v.views.toLocaleString()} · 좋아요 ${v.likes.toLocaleString()} · 댓글 ${v.comments.toLocaleString()} · ` +
        `하루 평균 ${v.viewsPerDay.toLocaleString()}회 · 길이 ${v.duration}초 · 업로드 ${v.publishedAt?.slice(0, 10)}\n` +
        `태그: ${(v.tags || []).join(", ")}\n설명: ${v.description}`,
    });
  });
  content.push({
    type: "text",
    text: `위 영상들은 최근 조회수가 크게 나온 쇼핑 쇼츠입니다.${notes ? `\n\n[사용자가 영상을 보고 적은 메모 / 대사]\n${notes.slice(0, 4000)}` : ""}

이 영상들의 공통된 성공 공식을 분석해서, **다른 상품에도 적용할 수 있는 재사용 가능한 공식**으로 정리하세요.
- 제목·썸네일 문구·구성·길이·참여율(좋아요/조회수, 댓글/조회수)을 근거로 삼으세요.
- 영상 내부 장면은 직접 볼 수 없으므로, 썸네일·제목·설명·메모로 합리적으로 추정하고 추정이라는 점이 드러나게 쓰세요.
- structure의 seconds 합이 영상 평균 길이와 비슷하게 하세요.
- 원본의 문장·연출을 그대로 베끼지 말고 '구조와 원리'만 추출하세요. hookExamples도 새로 만든 문장이어야 합니다.
- 모든 출력은 한국어.`,
  });

  const response = await client.messages.parse({
    model: process.env.CLAUDE_MODEL || "claude-opus-5-5",
    max_tokens: 16000,
    output_config: { effort: "medium", format: zodOutputFormat(PatternSchema) },
    messages: [{ role: "user", content }],
  });
  if (response.stop_reason === "refusal") throw new Error("모델이 분석을 거절했습니다");
  if (!response.parsed_output) throw new Error("분석 결과 파싱 실패");
  return response.parsed_output;
}

// Claude 없이: 제목 패턴으로 가장 가까운 기본 공식을 고르고 실제 수치로 보정
function heuristicAnalyze(videos) {
  const titles = videos.map((v) => v.title).join(" \n ");
  const score = {
    "price-shock": (titles.match(/\d[\d,]*\s*원|가성비|천원|만원|다이소|저렴/g) || []).length,
    "before-after": (titles.match(/vs|VS|전후|비교|차이|before|after/gi) || []).length,
    "honest-review": (titles.match(/내돈내산|솔직|후기|리뷰|후회/g) || []).length,
    "outcome-first": (titles.match(/실화|순삭|초만에|바로|변신|역대급/g) || []).length,
    "problem-solution": (titles.match(/\?|아직도|고민|불편|해결|꿀팁/g) || []).length,
  };
  const best = Object.entries(score).sort((a, b) => b[1] - a[1])[0][0];
  const base = structuredClone(PRESETS.find((p) => p.id === best));
  const avgDur = Math.round(videos.reduce((a, v) => a + v.duration, 0) / videos.length) || 30;
  const avgViews = Math.round(videos.reduce((a, v) => a + v.views, 0) / videos.length);
  // 장면 수는 공식의 비트 수에 맞추고, 비트별 시간을 실제 평균 길이에 맞게 비례 조정
  const baseTotal = base.structure.reduce((a, b) => a + b.seconds, 0);
  base.structure = base.structure.map((b) => ({ ...b, seconds: Math.max(1, Math.round((b.seconds / baseTotal) * avgDur)) }));
  const sceneCount = base.structure.length;
  return {
    ...base,
    name: `${base.name} (레퍼런스 ${videos.length}개 기반)`,
    pacing: { sceneCount, avgSceneSeconds: +(avgDur / sceneCount).toFixed(1) },
    whyItWorks:
      `레퍼런스 평균 조회수 ${avgViews.toLocaleString()}회, 평균 길이 ${avgDur}초. 제목 키워드 분석상 '${base.hookType}' 패턴이 가장 많았습니다. ` +
      `(AI 분석을 켜면 썸네일·설명까지 보고 더 구체적인 공식을 만듭니다)`,
    cautions: "원본 영상의 문장·장면을 그대로 복제하지 말고 구조만 응용하세요. 과장·허위 효능 표현은 피하세요.",
  };
}

// ---------------- 저장된 공식 ----------------
export async function listPatterns() {
  const saved = [];
  if (existsSync(REF_DIR)) {
    for (const f of (await readdir(REF_DIR)).filter((f) => f.endsWith(".json"))) {
      try {
        saved.push(JSON.parse(await readFile(join(REF_DIR, f), "utf8")));
      } catch {}
    }
  }
  saved.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return { presets: PRESETS, saved };
}

export async function getPattern(id) {
  if (!id) return null;
  const preset = PRESETS.find((p) => p.id === id);
  if (preset) return preset;
  if (!/^ref-[\w]+$/.test(id)) return null;
  const f = join(REF_DIR, id + ".json");
  return existsSync(f) ? JSON.parse(await readFile(f, "utf8")) : null;
}

export async function deletePattern(id) {
  if (!/^ref-[\w]+$/.test(id)) throw new Error("기본 공식은 삭제할 수 없습니다");
  await rm(join(REF_DIR, id + ".json"), { force: true });
}

// ---------------- 주제 영상: 쇼츠·롱폼 함께 찾기 ----------------
/**
 * 주제로 최근 인기 영상을 찾음. kind: "short"(3분 이하) | "long"(4분 이상)
 * 할당량: 검색 100 + 영상 정보 1 + 채널 정보 1
 */
export async function searchTopic({ query, kind = "short", days = 180, max = 20 } = {}) {
  if (!String(query || "").trim()) throw new Error("주제를 입력해 주세요");
  const yt = await ytClient();
  const r = await yt.search.list({
    part: ["id"],
    q: kind === "short" ? `${query} #shorts` : query,
    type: ["video"],
    videoDuration: kind === "short" ? "short" : "any",
    order: "viewCount",
    publishedAfter: new Date(Date.now() - days * 86400000).toISOString(),
    regionCode: "KR",
    relevanceLanguage: "ko",
    maxResults: 50,
  });
  const ids = (r.data.items || []).map((i) => i.id?.videoId).filter(Boolean);
  let videos = await videoDetails(yt, ids);
  videos = videos.filter((v) => (kind === "short" ? v.duration > 0 && v.duration <= 180 : v.duration >= 240));
  // 채널 구독자 수 → "구독자 대비 몇 배" (작은 채널에서 터진 영상일수록 주제 자체의 힘)
  const chIds = [...new Set(videos.map((v) => v.channelId).filter(Boolean))];
  const subs = {};
  for (let i = 0; i < chIds.length; i += 50) {
    const c = await yt.channels.list({ part: ["statistics"], id: chIds.slice(i, i + 50) });
    for (const ch of c.data.items || []) subs[ch.id] = ch.statistics?.hiddenSubscriberCount ? null : +ch.statistics?.subscriberCount || null;
  }
  return videos
    .map((v) => ({
      ...v,
      kind,
      url: kind === "short" ? `https://youtube.com/shorts/${v.id}` : `https://youtube.com/watch?v=${v.id}`,
      subscribers: subs[v.channelId] ?? null,
      outlier: subs[v.channelId] ? Math.round((v.views / subs[v.channelId]) * 10) / 10 : null,
    }))
    .sort((a, b) => b.views - a.views)
    .slice(0, max);
}
