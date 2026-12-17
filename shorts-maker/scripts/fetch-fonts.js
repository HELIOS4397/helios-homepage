// Noto Sans KR(OFL 라이선스) 굵은 글꼴을 Google Fonts에서 내려받아 fonts/ 에 저장
import { mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

const dir = resolve(import.meta.dirname, "..", "fonts");
await mkdir(dir, { recursive: true });

for (const w of [700, 900]) {
  const dest = join(dir, `NotoSansKR-${w}.ttf`);
  if (existsSync(dest)) continue;
  try {
    // 구형 UA로 요청하면 woff2 대신 TTF URL을 돌려줌
    const css = await (
      await fetch(`https://fonts.googleapis.com/css2?family=Noto+Sans+KR:wght@${w}`, {
        headers: { "User-Agent": "Mozilla/4.0" },
      })
    ).text();
    const url = css.match(/url\((https:[^)]+\.ttf)\)/)?.[1];
    if (!url) throw new Error("TTF URL을 찾지 못함");
    const buf = Buffer.from(await (await fetch(url)).arrayBuffer());
    await writeFile(dest, buf);
    console.log(`✔ 폰트 다운로드: ${dest}`);
  } catch (e) {
    console.warn(`⚠ 폰트(${w}) 다운로드 실패: ${e.message}\n  직접 Noto Sans KR TTF를 fonts/ 폴더에 넣어주세요.`);
  }
}
