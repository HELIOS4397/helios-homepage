// 무료 Edge 신경망 TTS(한국어) → mp3. 실패 시 null 반환(무음 + 예상 길이로 대체)
import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";
import { mkdir, rename } from "node:fs/promises";
import { join } from "node:path";

export const VOICES = {
  "ko-KR-SunHiNeural": "선희 (여성, 밝음)",
  "ko-KR-InJoonNeural": "인준 (남성, 차분)",
  "ko-KR-HyunsuMultilingualNeural": "현수 (남성, 다국어)",
};

export async function synthesize(text, outPath, { voice = "ko-KR-SunHiNeural", rate = "+15%" } = {}) {
  const tmpDir = outPath + ".d";
  await mkdir(tmpDir, { recursive: true });
  const tts = new MsEdgeTTS();
  try {
    await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    const { audioFilePath } = await withTimeout(tts.toFile(tmpDir, text, { rate }), 30000);
    await rename(audioFilePath, outPath);
    return outPath;
  } finally {
    try { tts.close(); } catch {}
  }
}

function withTimeout(p, ms) {
  return Promise.race([
    p,
    new Promise((_, rej) => setTimeout(() => rej(new Error("TTS 시간 초과")), ms)),
  ]);
}

// 한국어 낭독 속도 기준 예상 길이(초)
export function estimateSeconds(text) {
  const chars = String(text).replace(/\s/g, "").length;
  return Math.max(1.8, chars / 7.5 + 0.4);
}

export { join };
