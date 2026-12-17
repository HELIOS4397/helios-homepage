// 파일 위치 한곳에서 관리
// - 개발 실행(npm start): 모두 이 폴더 아래 (work/, output/, credentials/ ...)
// - 데스크톱 앱: 앱 폴더는 읽기 전용이라 데스크톱 앱이 환경변수로 사용자 폴더를 알려 줌
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dirname, "..");
export const DATA_DIR = process.env.SHORTS_DATA_DIR || ROOT;
export const WORK = join(DATA_DIR, "work");
export const OUTPUT = process.env.SHORTS_OUTPUT_DIR || join(DATA_DIR, "output");
export const CRED_DIR = join(DATA_DIR, "credentials");
export const REF_DIR = join(DATA_DIR, "references");
export const ART_DIR = join(DATA_DIR, "office-art");
export const FONTS_DIR = process.env.SHORTS_FONTS_DIR || join(ROOT, "fonts");
export const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
export const FFPROBE = process.env.FFPROBE_PATH || "ffprobe";

for (const d of [WORK, OUTPUT]) mkdirSync(d, { recursive: true });

// 설정 파일(.env): ANTHROPIC_API_KEY 같은 키를 환경변수 대신 넣을 수 있음
export const ENV_FILE = join(DATA_DIR, ".env");
if (existsSync(ENV_FILE)) {
  try { process.loadEnvFile(ENV_FILE); } catch (e) { console.warn("[.env] 읽기 실패:", e.message); }
}
