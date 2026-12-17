// AI 대본 생성: 상품 정보 → 쇼핑 쇼츠 대본(장면별 나레이션/자막) + 업로드용 메타데이터
import { disclosure } from "./disclosure.js";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const SceneSchema = z.object({
  narration: z.string().describe("성우가 읽을 문장. 1~2문장, 구어체"),
  caption: z.string().describe("화면에 크게 띄울 짧은 자막(15자 이내 권장)"),
  imageIndex: z.number().int().describe("사용할 상품 이미지 번호(0부터)"),
});

const ScriptSchema = z.object({
  hook: z.string().describe("첫 1~2초 시선을 잡는 상단 제목 문구(12자 이내)"),
  scenes: z.array(SceneSchema),
  youtubeTitle: z.string(),
  description: z.string(),
  hashtags: z.array(z.string()),
});

const TONES = {
  friendly: "친한 친구가 추천해주듯 친근하고 신나는 말투",
  review: "실사용 후기처럼 솔직하고 구체적인 말투",
  urgent: "지금 안 사면 손해라는 느낌의 빠르고 긴박한 홈쇼핑 말투",
  info: "차분하게 핵심 스펙과 장점을 정리해주는 정보형 말투",
};

export function hasClaudeCredentials() {
  return Boolean(
    process.env.ANTHROPIC_API_KEY ||
      process.env.ANTHROPIC_AUTH_TOKEN ||
      process.env.ANTHROPIC_PROFILE ||
      existsSync(join(homedir(), ".config", "anthropic")) // `ant auth login` 프로필
  );
}

export async function generateScript(product) {
  if (!hasClaudeCredentials()) return templateScript(product);
  try {
    return await claudeScript(product);
  } catch (err) {
    console.error("[script] Claude 호출 실패, 템플릿 대본으로 대체:", err.message);
    const fallback = templateScript(product);
    fallback.warning = `AI 대본 생성 실패(${err.message}) - 기본 템플릿 대본을 사용했습니다.`;
    return fallback;
  }
}

async function claudeScript(p) {
  const client = new Anthropic();
  const imageCount = Math.max(1, p.imageCount || 1);
  const ref = p.reference;
  const sceneCount = Math.min(10, Math.max(3, Number(p.sceneCount) || ref?.structure?.length || 6));

  const prompt = `당신은 판매 전환율이 높은 유튜브 쇼츠/릴스 쇼핑 영상 전문 작가입니다.
아래 상품으로 ${p.duration || 30}초 내외의 세로형 쇼핑 쇼츠 대본을 작성하세요.

[상품 정보]
- 상품명: ${p.name || "(미입력)"}
- 가격: ${p.price || "(미입력)"}
- 핵심 특징/셀링포인트: ${p.features || "(미입력)"}
- 타깃 고객: ${p.target || "(미입력)"}
- 추가 설명: ${(p.description || "").slice(0, 2000)}
- 사용 가능한 이미지 수: ${imageCount}장 (imageIndex는 0~${imageCount - 1})

[작성 규칙]
- 장면 수: 정확히 ${sceneCount}개
- 말투: ${TONES[p.tone] || TONES.friendly}
${ref ? referenceRules(ref, sceneCount) : `- 1번 장면은 3초 안에 스크롤을 멈추게 하는 훅(문제 제기, 반전, 질문 등)
- 중간 장면은 고객의 불편 → 상품의 해결 → 구체적 장점 순서
- 마지막 장면은 행동 유도(CTA): "고정 댓글/설명란 링크에서 확인하세요" 류`}
- 과장·허위 효능, 의학적 효과 단정, 최저가 단정 표현 금지
- 나레이션은 한 장면당 1~2문장, 자연스럽게 읽히는 구어체
- caption은 나레이션의 핵심만 담은 짧은 문구
- 이미지는 장면 흐름에 맞게 골고루 배분
- description에는 상품 소개 2~3줄과 ${p.affiliateLink ? `구매 링크(${p.affiliateLink})` : "구매 링크 자리 표시 [구매링크]"}를 포함하고, 제휴 링크인 경우 "${disclosure(p.affiliateLink)}" 문구를 마지막 줄에 그대로 넣으세요
- hashtags는 # 포함 5~8개, 첫 번째는 #shorts`;

  const response = await client.messages.parse({
    model: process.env.CLAUDE_MODEL || "claude-opus-5-5",
    max_tokens: 16000,
    output_config: { effort: "low", format: zodOutputFormat(ScriptSchema) },
    messages: [{ role: "user", content: prompt }],
  });

  if (response.stop_reason === "refusal") throw new Error("모델이 요청을 거절했습니다");
  const out = response.parsed_output;
  if (!out) throw new Error("대본 JSON 파싱 실패");

  out.scenes = out.scenes.map((s) => ({
    ...s,
    imageIndex: clamp(s.imageIndex, 0, imageCount - 1),
  }));
  out.source = "claude";
  if (ref) out.referenceName = ref.name;
  return out;
}

// 레퍼런스 공식을 대본 작성 규칙으로 변환
function referenceRules(ref, sceneCount) {
  const beats = (ref.structure || [])
    .map((b, i) => `  ${i + 1}. ${b.beat} (약 ${b.seconds}초): ${b.purpose}`)
    .join("\n");
  return `- 아래 [레퍼런스 공식]을 따르세요. 잘 된 쇼츠에서 뽑은 구조이므로 흐름·호흡·훅 방식은 따르되, 문장은 이 상품에 맞게 새로 쓰세요(원본 표현 복사 금지).
- 장면 구성이 ${sceneCount}개와 다르면 비트를 합치거나 나눠서 맞추세요.
- 마지막 장면은 반드시 구매 링크로 유도하는 CTA

[레퍼런스 공식: ${ref.name}]
- 요약: ${ref.summary || ""}
- 훅 유형: ${ref.hookType} / 훅 공식: ${ref.hookFormula}
- 훅 예시(참고만): ${(ref.hookExamples || []).join(" / ")}
- 장면 흐름:
${beats}
- 자막 스타일: ${ref.captionStyle} (caption 필드에 반영)
- 제목 공식: ${ref.titleFormula} (youtubeTitle에 반영)
- CTA 방식: ${ref.ctaStyle}
- 주의: ${ref.cautions || "과장·허위 표현 금지"}`;
}

// API 키가 없을 때 쓰는 규칙 기반 대본
export function templateScript(p) {
  const name = p.name || "이 상품";
  const imageCount = Math.max(1, p.imageCount || 1);
  const feats = String(p.features || "")
    .split(/\n|,(?!\d{3})|·|•/) // 24,600원 같은 숫자 쉼표는 나누지 않음
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 4);
  if (!feats.length) feats.push("한 번 쓰면 계속 손이 가는 편리함", "가성비까지 챙긴 구성");

  const style = templateStyle(p.reference, name, p.price);
  const scenes = [
    style.opener,
    ...feats.map((f, i) => ({
      narration: `${f}. ${["직접 써보면 바로 차이가 느껴져요.", "이게 진짜 편해요.", "한 번 쓰면 못 돌아갑니다.", "생각보다 훨씬 만족스러워요."][i % 4]}`,
      caption: f.slice(0, 18),
    })),
    p.price
      ? { narration: `가격은 ${p.price}. 이 정도면 고민할 이유가 없죠.`, caption: `${p.price}` }
      : { narration: "이 가격에 이 퀄리티, 고민할 이유가 없죠.", caption: "가성비 끝판왕" },
    ...(style.extra ? [style.extra] : []),
    { narration: "구매 링크는 고정 댓글과 설명란에 있어요. 품절 전에 확인하세요!", caption: "링크는 고정 댓글 👇" },
  ].map((s, i) => ({ ...s, imageIndex: i % imageCount }));

  return {
    hook: style.hook || (name.length > 14 ? "이거 진짜 물건" : name),
    scenes,
    youtubeTitle: style.title || `${name} 이거 하나면 끝 #shorts`,
    referenceName: p.reference?.name,
    description:
      `${name} 실사용 추천!\n${feats.map((f) => `✔ ${f}`).join("\n")}\n\n` +
      `👉 구매 링크: ${p.affiliateLink || "[구매링크]"}\n\n` +
      (p.affiliateLink
        ? disclosure(p.affiliateLink)
        : ""),
    hashtags: ["#shorts", "#쇼핑", "#추천템", "#꿀템", "#내돈내산"],
    source: "template",
  };
}

// 템플릿 대본에서 레퍼런스 공식별 첫 장면/제목
function templateStyle(ref, name, price) {
  const key = ref?.id?.startsWith("ref-") ? matchPreset(ref) : ref?.id;
  const P = price || "이 가격";
  switch (key) {
    case "price-shock":
      return {
        opener: { narration: `이게 ${P}이라고요? ${name}, 이 가격 실화예요.`, caption: `이게 ${P}?` },
        hook: "이 가격 실화?",
        title: `${P}에 이 퀄리티? ${name} #shorts`,
      };
    case "outcome-first":
      return {
        opener: { narration: `이 차이 보이세요? 전부 ${name} 하나로 한 거예요.`, caption: "이 차이 보이세요?" },
        hook: "결과 보고 바로 삼",
        title: `${name} 쓰고 달라진 것 #shorts`,
      };
    case "honest-review":
      return {
        opener: { narration: `반신반의하고 샀는데, ${name} 이건 인정합니다.`, caption: "반신반의했는데 인정" },
        hook: "내돈내산 솔직 후기",
        title: `반신반의하고 산 ${name} 솔직 후기 #shorts`,
        extra: { narration: "굳이 아쉬운 점을 꼽자면, 너무 자주 손이 간다는 거?", caption: "아쉬운 점? 🤔" },
      };
    case "before-after":
      return {
        opener: { narration: `쓰기 전이랑 쓴 후, 차이 보이세요? ${name}입니다.`, caption: "전 vs 후" },
        hook: "전 vs 후 차이",
        title: `${name} 쓰기 전 vs 후 #shorts`,
      };
    default:
      return {
        opener: { narration: `아직도 이거 없이 사세요? ${name}, 진짜 물건입니다.`, caption: "아직도 이거 없이 사세요?" },
      };
  }
}
function matchPreset(ref) {
  const t = `${ref.hookType} ${ref.name}`;
  if (/가격|가성비/.test(t)) return "price-shock";
  if (/비교|vs|전후/i.test(t)) return "before-after";
  if (/후기|솔직|내돈내산/.test(t)) return "honest-review";
  if (/결과|변화/.test(t)) return "outcome-first";
  return "problem-solution";
}

function clamp(n, lo, hi) {
  n = Number.isFinite(n) ? n : 0;
  return Math.min(hi, Math.max(lo, n));
}
