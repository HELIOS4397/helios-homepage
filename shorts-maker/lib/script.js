// AI 대본 생성: 상품 정보 → 쇼핑 쇼츠 대본(장면별 나레이션/자막) + 업로드용 메타데이터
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
  const sceneCount = Math.min(10, Math.max(3, Number(p.sceneCount) || 6));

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
- 1번 장면은 3초 안에 스크롤을 멈추게 하는 훅(문제 제기, 반전, 질문 등)
- 중간 장면은 고객의 불편 → 상품의 해결 → 구체적 장점 순서
- 마지막 장면은 행동 유도(CTA): "고정 댓글/설명란 링크에서 확인하세요" 류
- 과장·허위 효능, 의학적 효과 단정, 최저가 단정 표현 금지
- 나레이션은 한 장면당 1~2문장, 자연스럽게 읽히는 구어체
- caption은 나레이션의 핵심만 담은 짧은 문구
- 이미지는 장면 흐름에 맞게 골고루 배분
- description에는 상품 소개 2~3줄과 ${p.affiliateLink ? `구매 링크(${p.affiliateLink})` : "구매 링크 자리 표시 [구매링크]"}를 포함하고, 제휴 링크인 경우 "이 포스팅은 제휴 마케팅 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다." 문구를 마지막 줄에 넣으세요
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
  return out;
}

// API 키가 없을 때 쓰는 규칙 기반 대본
export function templateScript(p) {
  const name = p.name || "이 상품";
  const imageCount = Math.max(1, p.imageCount || 1);
  const feats = String(p.features || "")
    .split(/\n|,|·|•/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 4);
  if (!feats.length) feats.push("한 번 쓰면 계속 손이 가는 편리함", "가성비까지 챙긴 구성");

  const scenes = [
    { narration: `아직도 이거 없이 사세요? ${name}, 진짜 물건입니다.`, caption: "아직도 이거 없이 사세요?" },
    ...feats.map((f, i) => ({
      narration: `${f}. ${["직접 써보면 바로 차이가 느껴져요.", "이게 진짜 편해요.", "한 번 쓰면 못 돌아갑니다.", "생각보다 훨씬 만족스러워요."][i % 4]}`,
      caption: f.slice(0, 18),
    })),
    p.price
      ? { narration: `가격은 ${p.price}. 이 정도면 고민할 이유가 없죠.`, caption: `${p.price}` }
      : { narration: "이 가격에 이 퀄리티, 고민할 이유가 없죠.", caption: "가성비 끝판왕" },
    { narration: "구매 링크는 고정 댓글과 설명란에 있어요. 품절 전에 확인하세요!", caption: "링크는 고정 댓글 👇" },
  ].map((s, i) => ({ ...s, imageIndex: i % imageCount }));

  return {
    hook: name.length > 14 ? "이거 진짜 물건" : name,
    scenes,
    youtubeTitle: `${name} 이거 하나면 끝 #shorts`,
    description:
      `${name} 실사용 추천!\n${feats.map((f) => `✔ ${f}`).join("\n")}\n\n` +
      `👉 구매 링크: ${p.affiliateLink || "[구매링크]"}\n\n` +
      (p.affiliateLink
        ? "이 포스팅은 제휴 마케팅 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다."
        : ""),
    hashtags: ["#shorts", "#쇼핑", "#추천템", "#꿀템", "#내돈내산"],
    source: "template",
  };
}

function clamp(n, lo, hi) {
  n = Number.isFinite(n) ? n : 0;
  return Math.min(hi, Math.max(lo, n));
}
