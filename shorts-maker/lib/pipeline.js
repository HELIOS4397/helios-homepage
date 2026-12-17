// 영상 한 편 만들기 / 유튜브 업로드 공통 처리 (단건 화면과 CSV 일괄 처리에서 함께 사용)
import { disclosure } from "./disclosure.js";
import { mkdir, readFile, writeFile, copyFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { downloadImage } from "./scrape.js";
import { renderShort } from "./render.js";
import * as youtube from "./youtube.js";
import * as instagram from "./instagram.js";
import * as tiktok from "./tiktok.js";

export { ROOT, WORK, OUTPUT } from "./paths.js";
import { WORK, OUTPUT } from "./paths.js";
await mkdir(WORK, { recursive: true });
await mkdir(OUTPUT, { recursive: true });

export function guessExt(url) {
  const m = String(url).split("?")[0].match(/\.(jpe?g|png|webp|gif)$/i);
  return m ? "." + m[1].toLowerCase() : ".jpg";
}
export function slug(s) {
  return String(s || "short").replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 30);
}

/** 이미지 URL들을 내려받아 로컬 경로 목록으로 */
export async function fetchImages(urls, dir, prefix = "remote") {
  await mkdir(dir, { recursive: true });
  const out = [];
  for (const [i, url] of (urls || []).entries()) {
    try {
      out.push(await downloadImage(url, join(dir, `${prefix}_${i}${guessExt(url)}`)));
    } catch (e) {
      console.warn(e.message);
    }
  }
  return out;
}

/**
 * 렌더링 후 output/에 MP4·업로드 문구(.txt)·메타(.json) 저장
 * @returns {{base:string, video:string, duration:number, warning?:string}}
 */
export async function produceShort({ id, jobDir, images, script, product, bgm, voice, rate, onProgress }) {
  const result = await renderShort({ jobDir, images, script, product, bgm, voice, rate, onProgress });
  const base = `${new Date().toISOString().slice(0, 10)}_${slug(product?.name)}_${id}`;
  await copyFile(result.output, join(OUTPUT, base + ".mp4"));
  const uploadText = `${script.youtubeTitle || ""}\n\n${script.description || ""}\n\n${(script.hashtags || []).join(" ")}\n`;
  await writeFile(join(OUTPUT, base + ".txt"), uploadText);
  await writeFile(join(OUTPUT, base + ".json"), JSON.stringify({ product, script }, null, 2));
  return {
    base,
    video: `/output/${encodeURIComponent(base)}.mp4`,
    duration: result.duration,
    warning: result.warning,
  };
}

/** output/의 영상을 유튜브에 업로드하고 결과를 .json에 기록 */
export async function uploadToYouTube(base, opts, job = {}) {
  const metaFile = join(OUTPUT, base + ".json");
  const meta = existsSync(metaFile) ? JSON.parse(await readFile(metaFile, "utf8")) : {};
  if (meta.youtube?.id && !opts.force) throw new Error(`이미 업로드된 영상입니다: ${meta.youtube.url}`);
  const s = meta.script || {};
  job.message = "유튜브 업로드 중 0%";
  const result = await youtube.uploadVideo({
    file: join(OUTPUT, base + ".mp4"),
    title: opts.title ?? s.youtubeTitle,
    description: opts.description ?? s.description,
    hashtags: opts.hashtags ?? s.hashtags,
    privacy: opts.privacy,
    publishAt: opts.publishAt,
    synthetic: opts.synthetic,
    comment: opts.comment,
    shorts: s.format !== "long",
    categoryId: s.format === "long" || s.kind === "topic" ? opts.categoryId || "22" : opts.categoryId,
    onProgress: (p) => Object.assign(job, { progress: p, message: `유튜브 업로드 중 ${p}%` }),
  });
  meta.youtube = result;
  await writeFile(metaFile, JSON.stringify(meta, null, 2));
  return result;
}

async function readMeta(base) {
  const metaFile = join(OUTPUT, base + ".json");
  const meta = existsSync(metaFile) ? JSON.parse(await readFile(metaFile, "utf8")) : {};
  return { meta, metaFile, s: meta.script || {}, file: join(OUTPUT, base + ".mp4") };
}

/** 인스타그램 릴스 업로드 → .json의 instagram 필드에 기록 */
export async function uploadToInstagram(base, opts = {}, job = {}) {
  const { meta, metaFile, s, file } = await readMeta(base);
  if (meta.instagram?.id && !opts.force) throw new Error(`이미 인스타에 올린 영상입니다: ${meta.instagram.url}`);
  const result = await instagram.uploadReel({
    file,
    title: opts.title ?? s.youtubeTitle,
    description: opts.description ?? s.description,
    hashtags: opts.hashtags ?? s.hashtags,
    // true면 상품 링크로 댓글 자동 생성, 문자열이면 그대로 사용
    comment: opts.comment === true ? (meta.product?.affiliateLink ? affiliateComment(meta.product.affiliateLink) : undefined) : opts.comment || undefined,
    shareToFeed: opts.shareToFeed,
    onProgress: (p, m) => Object.assign(job, { progress: p, message: m }),
  });
  meta.instagram = result;
  await writeFile(metaFile, JSON.stringify(meta, null, 2));
  return result;
}

/** 틱톡 업로드(초안 또는 바로 게시) → .json의 tiktok 필드에 기록 */
export async function uploadToTikTok(base, opts = {}, job = {}) {
  const { meta, metaFile, s, file } = await readMeta(base);
  if (meta.tiktok?.publishId && !opts.force) throw new Error("이미 틱톡으로 보낸 영상입니다");
  const st = await tiktok.status();
  const result = await tiktok.uploadVideo({
    file,
    mode: opts.mode || "inbox",
    privacy: opts.privacy,
    aigc: opts.aigc,
    brandContent: opts.brandContent ?? Boolean(meta.product?.affiliateLink),
    duration: opts.duration,
    username: st.username,
    title: opts.title ?? s.youtubeTitle,
    description: opts.description ?? s.description,
    hashtags: opts.hashtags ?? s.hashtags,
    onProgress: (p, m) => Object.assign(job, { progress: p, message: m }),
  });
  meta.tiktok = result;
  await writeFile(metaFile, JSON.stringify(meta, null, 2));
  return result;
}

export function affiliateComment(link) {
  return `👉 구매 링크: ${link}\n${disclosure(link)}`;
}
