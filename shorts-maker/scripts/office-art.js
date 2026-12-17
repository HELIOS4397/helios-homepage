// 터미널에서 AI 오피스 그림 만들기: npm run office-art [-- --missing] [-- robot_director prop_desk ...]
import { generateArt, ASSETS } from "../lib/officeArt.js";
import { status } from "../lib/imagegen.js";

const args = process.argv.slice(2);
const missingOnly = args.includes("--missing");
const ids = args.filter((a) => !a.startsWith("--"));
const bad = ids.filter((id) => !ASSETS.some((a) => a.id === id));
if (bad.length) {
  console.error(`모르는 그림 id: ${bad.join(", ")}\n쓸 수 있는 id: ${ASSETS.map((a) => a.id).join(", ")}`);
  process.exit(1);
}
const st = await status({ fresh: true });
console.log(st.message);
if (!st.installed || !st.loggedIn) process.exit(1);
console.log(`그림 ${ids.length || ASSETS.length}장을 만듭니다. 장당 30초~1분 걸려요.\n`);
try {
  const r = await generateArt({ ids, missingOnly, onProgress: (p, m) => process.stdout.write(`\r[${String(p).padStart(3)}%] ${m}`.padEnd(110)) });
  console.log(`\n\n완료: ${r.made}/${r.total}장`);
  if (r.failed.length) console.log("실패:\n - " + r.failed.join("\n - "));
  console.log("서버가 켜져 있으면 AI 오피스 화면에 바로 반영됩니다 (새로고침).");
} catch (e) {
  console.error("\n실패: " + e.message);
  process.exit(1);
}
