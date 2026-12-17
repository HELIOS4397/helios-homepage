// 체험 모드: 쿠팡 키 없이 전체 흐름(연결 → 급상승 리서치 → 기획 → 영상)을 시연하기 위한 가짜 데이터
// 네트워크를 쓰지 않고, 쿠팡 호출 횟수에도 잡히지 않습니다. 모든 상품·순위는 지어낸 예시입니다.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DATA_DIR, FFMPEG, FONTS_DIR } from "./paths.js";

const IMG_DIR = join(DATA_DIR, "coupang", "demo-img");

// 카테고리별 예시 상품 (브랜드 없음)
const POOL = {
  1013: ["무선 핸디 블렌더", "스텐 에어프라이어 5L", "실리콘 주방 집게", "자동 회전 냄비 받침", "원터치 밀폐용기 세트", "전기 계란 찜기", "스마트 저울 주방용", "접이식 설거지 건조대", "세라믹 프라이팬 28cm", "진공 쌀통 10kg", "미니 와플 메이커", "전동 후추 그라인더"],
  1014: ["접이식 빨래 건조대", "무선 물걸레 청소기", "압축 수납 정리함", "욕실 미끄럼 방지 매트", "자동 센서 쓰레기통", "제습제 대용량 묶음", "먼지 제거 롤러", "다용도 정리 선반", "탈취 스프레이 대용량", "벽걸이 우산꽂이", "휴대용 세탁기", "옷걸이 정리 키트"],
  1016: ["미니 가습기 무드등", "무선 충전 거치대", "휴대용 선풍기 손풍기", "블루투스 미니 스피커", "전동 칫솔 음파", "무선 이어폰 케이스", "스마트 플러그", "LED 스탠드 조명", "보조배터리 20000mAh", "미니 제빙기", "목 마사지기", "전기 방석"],
  1010: ["톤업 선크림", "수분 크림 대용량", "헤어 롤 브러시", "클렌징 오일", "네일 케어 세트", "아이 패치 60매"],
  1029: ["고양이 자동 급식기", "강아지 산책 하네스", "고양이 숨숨집", "반려동물 자동 급수기", "펫 털 제거 브러시", "강아지 노즈워크 담요"],
  1017: ["캠핑 의자 초경량", "폼롤러 마사지", "요가 매트 10mm", "접이식 캠핑 테이블", "아령 세트", "등산 스틱"],
};
// 급상승 연출: 어제 순위 → 오늘 순위
const RISERS = { 1013: [[0, 48, 6], [4, null, 3]], 1014: [[1, 61, 4], [6, null, 9]], 1016: [[2, 35, 2], [8, 72, 11]], 1010: [[1, null, 5]], 1029: [[0, 44, 3]], 1017: [[0, 29, 8]] };
const VARIANTS = ["", " 대용량", " 2개 세트", " 프리미엄", " 미니", " 리필 포함"];
const BG = { 1013: "0xffb84d", 1014: "0x7cc6ff", 1016: "0x9b8cff", 1010: "0xff9ec4", 1029: "0x8be0a4", 1017: "0x5fd0c4" };

function list(cat, which) {
  const names = POOL[cat] || POOL[1014];
  const all = [];
  for (let v = 0; v < VARIANTS.length; v++) for (let i = 0; i < names.length; i++) all.push({ i, v, name: names[i] + VARIANTS[v] });
  let items = all.slice(0, 100).map((x, k) => ({ ...x, rank: k + 1 }));
  const risers = RISERS[cat] || [];
  const id = (x) => Number(`${cat}${x.v}${String(x.i).padStart(2, "0")}`);
  for (const [i, before, after] of risers) {
    const k = items.findIndex((x) => x.i === i && x.v === 0);
    const [it] = items.splice(k, 1);
    const at = which === "past" ? before : after;
    if (at == null) continue; // 어제는 베스트에 없던 상품
    items.splice(at - 1, 0, it);
  }
  // 오래된 기록(일주일 전)은 순위를 조금 섞어서 다르게
  if (which === "week") items = items.map((x, k) => ({ x, k: k + ((x.i * 7 + x.v * 3) % 9) - 4 })).sort((a, b) => a.k - b.k).map((o) => o.x);
  return items.slice(0, 100).map((x, k) => ({
    productId: id(x),
    productName: x.name,
    productPrice: 9900 + ((x.i * 3700 + x.v * 5100) % 60000),
    productImage: `/api/coupang/demo-image/${cat}-${x.i}.png`,
    productUrl: `https://link.coupang.com/a/demo${cat}${x.i}${x.v}`,
    isRocket: (x.i + x.v) % 3 !== 0,
    isFreeShipping: true,
    rank: k + 1,
  }));
}

/** 가짜 API 응답 (call()이 체험 모드일 때 대신 부름) */
export function respond(endpoint, origin) {
  const abs = (arr) => arr.map((x) => ({ ...x, productImage: origin + x.productImage }));
  const cat = /bestcategories\/(\d+)/.exec(endpoint)?.[1];
  if (cat) return abs(list(Number(cat), "now"));
  if (endpoint.endsWith("/goldbox")) return abs(list(1014, "now").slice(10, 13));
  if (endpoint.endsWith("/reports/orders")) {
    const d = (n) => new Date(Date.now() + 9 * 3600_000 - n * 86400_000).toISOString().slice(0, 10).replace(/-/g, "");
    const p = list(1016, "now")[1];
    return [{ date: d(1), productId: p.productId, productName: p.productName, quantity: 3 }, { date: d(2), productId: p.productId, productName: p.productName, quantity: 2 }, { date: d(10), productId: p.productId, productName: p.productName, quantity: 1 }];
  }
  return [];
}

/** 하루 전·일주일 전 기록을 미리 만들어, 첫 리서치부터 급상승이 보이게 함 */
export function seedSnapshots(cats, origin) {
  const now = Date.now();
  const make = (ts, which) => ({
    ts,
    categories: Object.fromEntries(cats.map((c) => [c, list(c, which).map((x) => ({ productId: String(x.productId), name: x.productName, price: x.productPrice, image: origin + x.productImage, url: x.productUrl, rank: x.rank, isRocket: x.isRocket, isFreeShipping: true, categoryId: c }))])),
    goldbox: [], orders: [], errors: [], demo: true,
  });
  return [make(now - 7 * 86400_000, "week"), make(now - 22 * 3600_000, "past")];
}
export const DEMO_CATEGORIES = Object.keys(POOL).map(Number);

/** 체험용 상품 그림 (글자 + 도형). 처음 한 번 만들고 저장해 둠 */
export async function image(key) {
  const m = /^(\d{4})-(\d{1,2})$/.exec(key);
  if (!m) throw new Error("잘못된 이미지");
  const [cat, i] = [Number(m[1]), Number(m[2])];
  const name = (POOL[cat] || [])[i];
  if (!name) throw new Error("없는 이미지");
  const out = join(IMG_DIR, `${key}.png`);
  if (existsSync(out)) return out;
  await mkdir(IMG_DIR, { recursive: true });
  // 윈도 경로의 ":" 문제를 피하려고 글꼴·글자 파일을 같은 폴더에 두고 상대 경로로 씀
  if (!existsSync(join(IMG_DIR, "f.ttf"))) await copyFile(join(FONTS_DIR, "NotoSansKR-900.ttf"), join(IMG_DIR, "f.ttf"));
  await writeFile(join(IMG_DIR, `${key}.txt`), name);
  const bg = BG[cat] || "0xcccccc";
  const vf = [
    `drawbox=x=212:y=150:w=600:h=600:color=white@0.95:t=fill`,
    `drawbox=x=262:y=200:w=500:h=500:color=${bg}@0.55:t=fill`,
    `drawbox=x=362:y=300:w=300:h=300:color=white@0.9:t=fill`,
    `drawtext=fontfile=f.ttf:textfile=${key}.txt:fontsize=64:fontcolor=0x231e40:x=(w-tw)/2:y=800`,
    `drawtext=fontfile=f.ttf:text=체험용 예시 이미지:fontsize=30:fontcolor=0x231e40@0.6:x=(w-tw)/2:y=905`,
  ].join(",");
  await new Promise((res, rej) => {
    const p = spawn(FFMPEG, ["-loglevel", "error", "-y", "-f", "lavfi", "-i", `color=c=${bg}:s=1024x1024`, "-vf", vf, "-frames:v", "1", `${key}.png`], { cwd: IMG_DIR });
    let err = "";
    p.stderr.on("data", (d) => (err += d));
    p.on("error", rej);
    p.on("close", (c) => (c === 0 ? res() : rej(new Error("체험 이미지 생성 실패: " + err.slice(-200)))));
  });
  return out;
}
