// 유튜브 업로드: Google OAuth2 연결 + YouTube Data API v3 videos.insert (재개 가능 업로드)
import { youtube as ytApi, auth } from "@googleapis/youtube";
import { createReadStream, existsSync } from "node:fs";
import { readFile, writeFile, mkdir, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";

import { CRED_DIR } from "./paths.js";
const CLIENT_FILE = join(CRED_DIR, "client_secret.json");
const TOKEN_FILE = join(CRED_DIR, "youtube-token.json");
const SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.force-ssl", // 채널 정보 조회 + 댓글 작성
];

let redirectUri = "http://localhost:3939/auth/google/callback";
export function setRedirectUri(uri) {
  redirectUri = uri;
}

// Google Cloud에서 받은 OAuth 클라이언트 정보 (파일 또는 환경변수)
async function loadClientConfig() {
  if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
    return { clientId: process.env.GOOGLE_CLIENT_ID, clientSecret: process.env.GOOGLE_CLIENT_SECRET };
  }
  if (!existsSync(CLIENT_FILE)) return null;
  const json = JSON.parse(await readFile(CLIENT_FILE, "utf8"));
  const c = json.installed || json.web || json;
  if (!c.client_id || !c.client_secret) return null;
  return { clientId: c.client_id, clientSecret: c.client_secret };
}

async function makeClient() {
  const cfg = await loadClientConfig();
  if (!cfg) throw new Error("Google OAuth 클라이언트가 설정되지 않았습니다 (credentials/client_secret.json)");
  const client = new auth.OAuth2(cfg.clientId, cfg.clientSecret, redirectUri);
  // 액세스 토큰이 갱신되면 저장(refresh_token은 첫 동의 때만 오므로 기존 값과 병합)
  client.on("tokens", async (tokens) => {
    const prev = existsSync(TOKEN_FILE) ? JSON.parse(await readFile(TOKEN_FILE, "utf8")) : {};
    await saveToken({ ...prev, ...tokens });
  });
  return client;
}

async function saveToken(tokens) {
  await mkdir(CRED_DIR, { recursive: true });
  await writeFile(TOKEN_FILE, JSON.stringify(tokens, null, 2), { mode: 0o600 });
}

async function authedClient() {
  const client = await makeClient();
  if (!existsSync(TOKEN_FILE)) throw new Error("유튜브 계정이 연결되지 않았습니다. [구글 계정 연결]을 먼저 눌러주세요.");
  client.setCredentials(JSON.parse(await readFile(TOKEN_FILE, "utf8")));
  return client;
}

// 검색 등 읽기 전용 호출용: 연결돼 있으면 OAuth 클라이언트, 아니면 null
export async function getReadClient() {
  if (!(await loadClientConfig()) || !existsSync(TOKEN_FILE)) return null;
  return authedClient();
}

export async function getAuthUrl() {
  const client = await makeClient();
  return client.generateAuthUrl({ access_type: "offline", prompt: "consent", scope: SCOPES });
}

export async function handleCallback(code) {
  const client = await makeClient();
  const { tokens } = await client.getToken(code);
  await saveToken(tokens);
}

export async function disconnect() {
  if (!existsSync(TOKEN_FILE)) return;
  try {
    const client = await authedClient();
    await client.revokeCredentials();
  } catch {}
  await rm(TOKEN_FILE, { force: true });
}

export async function status() {
  const configured = Boolean(await loadClientConfig());
  const connected = configured && existsSync(TOKEN_FILE);
  let channel = null;
  let error;
  if (connected) {
    try {
      const yt = ytApi({ version: "v3", auth: await authedClient() });
      const r = await yt.channels.list({ part: ["snippet"], mine: true });
      const ch = r.data.items?.[0];
      channel = ch ? { id: ch.id, title: ch.snippet?.title } : null;
      if (!ch) error = "이 구글 계정에 유튜브 채널이 없습니다. 유튜브에서 채널을 먼저 만들어 주세요.";
    } catch (e) {
      error = friendlyError(e);
    }
  }
  return { configured, connected, channel, error };
}

// 유튜브 규칙에 맞게 메타데이터 정리
function sanitize(s, max) {
  return String(s || "").replace(/[<>]/g, "").slice(0, max);
}
function cleanTags(tags) {
  const out = [];
  let len = 0;
  for (const t of tags || []) {
    const tag = String(t).replace(/^#/, "").replace(/[<>,]/g, "").trim();
    if (!tag || tag.toLowerCase() === "shorts") continue;
    if (len + tag.length + 1 > 450) break;
    out.push(tag);
    len += tag.length + 1;
  }
  return out;
}

/**
 * @param {object} o
 * @param {string} o.file          업로드할 MP4 경로
 * @param {string} o.title
 * @param {string} o.description
 * @param {string[]} o.hashtags
 * @param {"private"|"unlisted"|"public"} o.privacy
 * @param {string} [o.publishAt]   예약 공개 시각(ISO). 지정 시 private로 올리고 해당 시각에 공개
 * @param {boolean} [o.synthetic]  AI 합성 콘텐츠 표시
 * @param {string} [o.comment]     업로드 후 작성할 댓글(구매 링크 등)
 * @param {(pct:number)=>void} [o.onProgress]
 */
export async function uploadVideo(o) {
  const client = await authedClient();
  const yt = ytApi({ version: "v3", auth: client });
  const size = (await stat(o.file)).size;

  const isShort = o.shorts !== false; // 롱폼은 #shorts를 붙이지 않음
  let title = sanitize(o.title, 100).trim() || (isShort ? "쇼핑 추천 #shorts" : "새 영상");
  if (isShort && !/#shorts/i.test(title) && title.length <= 92) title += " #shorts";
  const tagsLine = (o.hashtags || []).filter((t) => t.startsWith("#")).join(" ");
  let description = sanitize(o.description, 4800);
  if (tagsLine && !description.includes(tagsLine)) description += `\n\n${tagsLine}`;

  const status = {
    privacyStatus: o.publishAt ? "private" : o.privacy || "private",
    selfDeclaredMadeForKids: false,
    containsSyntheticMedia: o.synthetic !== false,
  };
  if (o.publishAt) {
    const when = new Date(o.publishAt);
    if (!(when > new Date())) throw new Error("예약 공개 시각은 현재보다 이후여야 합니다");
    status.publishAt = when.toISOString();
  }

  let res;
  try {
    res = await yt.videos.insert(
      {
        part: ["snippet", "status"],
        notifySubscribers: true,
        requestBody: {
          snippet: {
            title,
            description,
            tags: cleanTags(o.hashtags),
            categoryId: o.categoryId || "26", // 노하우/스타일
            defaultLanguage: "ko",
            defaultAudioLanguage: "ko",
          },
          status,
        },
        media: { mimeType: "video/mp4", body: createReadStream(o.file) },
      },
      { onUploadProgress: (ev) => o.onProgress?.(Math.min(99, Math.round((ev.bytesRead / size) * 100))) }
    );
  } catch (e) {
    throw new Error(friendlyError(e));
  }

  const id = res.data.id;
  const result = {
    id,
    url: `https://youtube.com/shorts/${id}`,
    privacy: res.data.status?.privacyStatus,
    publishAt: res.data.status?.publishAt || null,
    uploadedAt: new Date().toISOString(),
  };

  if (o.comment?.trim()) {
    try {
      await yt.commentThreads.insert({
        part: ["snippet"],
        requestBody: {
          snippet: { videoId: id, topLevelComment: { snippet: { textOriginal: sanitize(o.comment, 9000) } } },
        },
      });
      result.comment = "작성됨 (고정은 유튜브 스튜디오에서 직접 해주세요)";
    } catch (e) {
      result.comment = `댓글 작성 실패: ${friendlyError(e)} (비공개/예약 영상은 공개 후 직접 달아주세요)`;
    }
  }
  return result;
}

function friendlyError(e) {
  const reason = e?.errors?.[0]?.reason || e?.response?.data?.error?.errors?.[0]?.reason;
  const map = {
    quotaExceeded: "오늘 유튜브 API 할당량을 다 썼습니다 (기본 하루 약 6회 업로드). 내일 다시 시도하세요.",
    uploadLimitExceeded: "채널의 하루 업로드 한도를 넘었습니다.",
    youtubeSignupRequired: "이 구글 계정에 유튜브 채널이 없습니다.",
    forbidden: "권한이 없습니다. 계정 연결을 해제 후 다시 연결해 주세요.",
    invalidTitle: "제목이 유효하지 않습니다.",
    invalidDescription: "설명이 유효하지 않습니다.",
    invalidPublishAt: "예약 공개 시각이 올바르지 않습니다.",
  };
  if (map[reason]) return map[reason];
  const code = e?.code || e?.status || e?.response?.status;
  if (code === 401 || code === "401") return "구글 인증이 유효하지 않습니다. [연결 해제] 후 다시 연결해 주세요.";
  if (/invalid_grant/.test(e?.message)) return "구글 인증이 만료되었습니다. 계정을 다시 연결해 주세요.";
  return e?.message || String(e);
}
