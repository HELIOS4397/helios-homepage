// 틱톡 업로드 (TikTok Content Posting API + Login Kit for Desktop)
//  - 로그인: PKCE 필수. 데스크톱 로그인 키트는 code_challenge를 SHA-256 "16진수(hex)"로 요구함
//  - 업로드 방식
//      inbox  : 틱톡 앱의 받은편지함으로 초안 전송 → 사용자가 앱에서 다듬어 게시 (scope video.upload)
//      direct : 바로 게시 (scope video.publish). 심사 전 앱은 '나만 보기(SELF_ONLY)'만 가능하고
//               비공개 계정이어야 하며, 24시간에 최대 5명까지만 게시 가능
import { createHash, randomBytes } from "node:crypto";
import { open, readFile, writeFile, mkdir, rm, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

const CRED_DIR = resolve(import.meta.dirname, "..", "credentials");
const APP_FILE = join(CRED_DIR, "tiktok-app.json");
const TOKEN_FILE = join(CRED_DIR, "tiktok-token.json");
const API = process.env.TIKTOK_API_BASE || "https://open.tiktokapis.com"; // 테스트용 덮어쓰기 가능
const SCOPES = ["user.info.basic", "video.publish", "video.upload"];

let redirectUri = "http://localhost:3939/auth/tiktok/callback";
export function setRedirectUri(uri) {
  redirectUri = process.env.TIKTOK_REDIRECT_URI || uri;
}
export const getRedirectUri = () => redirectUri;

async function readJson(f) {
  return existsSync(f) ? JSON.parse(await readFile(f, "utf8")) : null;
}
async function writeJson(f, data) {
  await mkdir(CRED_DIR, { recursive: true });
  await writeFile(f, JSON.stringify(data, null, 2), { mode: 0o600 });
}

async function appConfig() {
  if (process.env.TIKTOK_CLIENT_KEY && process.env.TIKTOK_CLIENT_SECRET) {
    return { clientKey: process.env.TIKTOK_CLIENT_KEY, clientSecret: process.env.TIKTOK_CLIENT_SECRET };
  }
  return readJson(APP_FILE);
}

export async function saveApp({ clientKey, clientSecret }) {
  if (!clientKey || !clientSecret) throw new Error("Client key와 Client secret을 모두 입력해 주세요");
  await writeJson(APP_FILE, { clientKey: clientKey.trim(), clientSecret: clientSecret.trim() });
}

// ---------- OAuth ----------
const pending = new Map(); // state → code_verifier

export async function getAuthUrl() {
  const app = await appConfig();
  if (!app) throw new Error("틱톡 앱(Client key/secret)이 설정되지 않았습니다");
  const state = randomBytes(16).toString("hex");
  const verifier = randomBytes(48).toString("base64url").slice(0, 64);
  const challenge = createHash("sha256").update(verifier).digest("hex"); // 데스크톱: hex 인코딩
  pending.set(state, verifier);
  const u = new URL("https://www.tiktok.com/v2/auth/authorize/");
  u.search = new URLSearchParams({
    client_key: app.clientKey,
    scope: SCOPES.join(","),
    response_type: "code",
    redirect_uri: redirectUri,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  return u.toString();
}

async function tokenRequest(params) {
  const res = await fetch(`${API}/v2/oauth/token/`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.error) throw new Error(`틱톡 인증 실패: ${j.error_description || j.error || res.status}`);
  return {
    accessToken: j.access_token,
    refreshToken: j.refresh_token,
    openId: j.open_id,
    scope: j.scope,
    expiresAt: Date.now() + (j.expires_in || 0) * 1000,
    refreshExpiresAt: Date.now() + (j.refresh_expires_in || 0) * 1000,
  };
}

export async function handleCallback({ code, state }) {
  const verifier = pending.get(state);
  if (!verifier) throw new Error("로그인 요청이 만료되었습니다. 다시 연결해 주세요.");
  pending.delete(state);
  const app = await appConfig();
  const tok = await tokenRequest({
    client_key: app.clientKey,
    client_secret: app.clientSecret,
    code,
    grant_type: "authorization_code",
    redirect_uri: redirectUri,
    code_verifier: verifier,
  });
  await writeJson(TOKEN_FILE, tok);
}

async function accessToken() {
  const tok = await readJson(TOKEN_FILE);
  if (!tok) throw new Error("틱톡 계정이 연결되지 않았습니다");
  if (Date.now() < tok.expiresAt - 5 * 60000) return tok.accessToken;
  if (tok.refreshExpiresAt && Date.now() > tok.refreshExpiresAt) throw new Error("틱톡 로그인이 만료되었습니다. 다시 연결해 주세요.");
  const app = await appConfig();
  const fresh = await tokenRequest({
    client_key: app.clientKey,
    client_secret: app.clientSecret,
    grant_type: "refresh_token",
    refresh_token: tok.refreshToken,
  });
  await writeJson(TOKEN_FILE, { ...tok, ...fresh, refreshToken: fresh.refreshToken || tok.refreshToken });
  return fresh.accessToken;
}

export async function disconnect() {
  try {
    const tok = await readJson(TOKEN_FILE);
    const app = await appConfig();
    if (tok && app) {
      await fetch(`${API}/v2/oauth/revoke/`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_key: app.clientKey, client_secret: app.clientSecret, token: tok.accessToken }),
      });
    }
  } catch {}
  await rm(TOKEN_FILE, { force: true });
}

async function api(path, body, token) {
  const res = await fetch(API + path, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=UTF-8" },
    body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(60000),
  });
  const j = await res.json().catch(() => ({}));
  if (j.error && j.error.code !== "ok") throw new Error(tiktokError(j.error));
  if (!res.ok) throw new Error(`틱톡 API 오류 (HTTP ${res.status})`);
  return j.data;
}

function tiktokError(e) {
  const map = {
    access_token_invalid: "틱톡 로그인이 만료되었습니다. 다시 연결해 주세요.",
    scope_not_authorized: "틱톡 권한이 부족합니다. 연결 해제 후 다시 연결하고 모든 권한을 허용해 주세요.",
    spam_risk_too_many_posts: "오늘 이 계정의 API 게시 한도에 도달했습니다.",
    reached_active_user_cap: "이 앱의 하루 게시 사용자 수 한도에 도달했습니다 (심사 전 앱은 5명).",
    unaudited_client_can_only_post_to_private_accounts: "심사 전 앱은 비공개 계정에만 바로 게시할 수 있습니다. 틱톡 계정을 비공개로 바꾸거나 '초안으로 보내기'를 쓰세요.",
    privacy_level_option_mismatch: "선택한 공개 범위를 이 계정에서 쓸 수 없습니다.",
    rate_limit_exceeded: "요청이 너무 많습니다. 1분 뒤 다시 시도하세요.",
    spam_risk_user_banned_from_posting: "이 계정은 현재 게시가 제한되어 있습니다.",
  };
  return map[e.code] || `${e.code}: ${e.message}`;
}

export async function status() {
  const app = await appConfig();
  const out = { configured: Boolean(app), connected: false, redirectUri };
  if (!app || !existsSync(TOKEN_FILE)) return out;
  out.connected = true;
  try {
    const info = await api("/v2/post/publish/creator_info/query/", {}, await accessToken());
    Object.assign(out, {
      username: info.creator_username,
      nickname: info.creator_nickname,
      avatar: info.creator_avatar_url,
      privacyOptions: info.privacy_level_options || [],
      commentDisabled: info.comment_disabled,
      maxDuration: info.max_video_post_duration_sec,
    });
  } catch (e) {
    out.error = e.message;
  }
  return out;
}

// 청크 규칙: 5MB 미만은 한 번에, 그 이상은 10MB 단위 + 남은 바이트는 마지막 청크에 합침
function chunkPlan(size) {
  const MB = 1024 * 1024;
  if (size < 5 * MB) return { chunkSize: size, count: 1 };
  const chunkSize = 10 * MB;
  return { chunkSize, count: Math.max(1, Math.floor(size / chunkSize)) };
}

export function buildCaption({ title, description, hashtags }) {
  const tags = [...new Set((hashtags || []).map((t) => (t.startsWith("#") ? t : "#" + t)).filter((t) => !/^#shorts$/i.test(t)))];
  if (!tags.some((t) => /fyp|추천/i.test(t))) tags.push("#fyp");
  const head = String(title || "").replace(/#shorts/gi, "").trim();
  // 틱톡 캡션의 링크는 클릭되지 않으므로 설명은 첫 줄 위주로
  const firstLines = String(description || "").split("\n").filter((l) => l.trim() && !/https?:\/\//.test(l)).slice(0, 3).join("\n");
  let c = [head, firstLines, tags.join(" ")].filter(Boolean).join("\n\n");
  if (c.length > 2200) c = c.slice(0, 2200);
  return c;
}

/**
 * @param {object} o
 * @param {"inbox"|"direct"} o.mode
 * @param {string} [o.privacy]   direct일 때 creator_info의 privacy_level_options 중 하나
 * @param {boolean} [o.aigc]     AI 생성 콘텐츠 표시
 * @param {boolean} [o.brandContent]  유료 파트너십/제휴(제3자 상품 홍보) 표시
 */
export async function uploadVideo(o) {
  const token = await accessToken();
  const prog = (p, m) => o.onProgress?.(p, m);
  const size = (await stat(o.file)).size;
  const { chunkSize, count } = chunkPlan(size);
  const source_info = { source: "FILE_UPLOAD", video_size: size, chunk_size: chunkSize, total_chunk_count: count };

  prog(5, "틱톡 업로드 준비 중");
  let init;
  if (o.mode === "direct") {
    const info = await api("/v2/post/publish/creator_info/query/", {}, token);
    const privacy = o.privacy || "SELF_ONLY";
    if (!(info.privacy_level_options || []).includes(privacy)) {
      throw new Error(`이 계정에서 쓸 수 있는 공개 범위가 아닙니다: ${privacy}`);
    }
    if (info.max_video_post_duration_sec && o.duration > info.max_video_post_duration_sec) {
      throw new Error(`영상이 이 계정의 최대 길이(${info.max_video_post_duration_sec}초)보다 깁니다`);
    }
    init = await api("/v2/post/publish/video/init/", {
      post_info: {
        title: buildCaption(o),
        privacy_level: privacy,
        disable_comment: Boolean(info.comment_disabled),
        disable_duet: false,
        disable_stitch: false,
        video_cover_timestamp_ms: 1000,
        brand_content_toggle: Boolean(o.brandContent),
        brand_organic_toggle: false,
        is_aigc: o.aigc !== false,
      },
      source_info,
    }, token);
  } else {
    init = await api("/v2/post/publish/inbox/video/init/", { source_info }, token);
  }

  // 청크 순서대로 PUT
  const fh = await open(o.file, "r");
  try {
    for (let i = 0; i < count; i++) {
      const start = i * chunkSize;
      const end = i === count - 1 ? size : start + chunkSize; // 마지막 청크에 남은 바이트 포함
      const buf = Buffer.alloc(end - start);
      await fh.read(buf, 0, buf.length, start);
      const res = await fetch(init.upload_url, {
        method: "PUT",
        headers: {
          "Content-Type": "video/mp4", // Content-Length는 fetch가 Buffer 크기로 자동 설정 (직접 넣으면 undici가 거부)
          "Content-Range": `bytes ${start}-${end - 1}/${size}`,
        },
        body: buf,
        signal: AbortSignal.timeout(300000),
      });
      if (![200, 201, 206].includes(res.status)) throw new Error(`틱톡 영상 전송 실패 (HTTP ${res.status})`);
      prog(10 + Math.round(((i + 1) / count) * 50), "틱톡으로 영상 전송 중");
    }
  } finally {
    await fh.close();
  }

  // 처리 상태 확인 (최대 약 2분)
  let st = {};
  for (let i = 0; i < 40; i++) {
    st = await api("/v2/post/publish/status/fetch/", { publish_id: init.publish_id }, token);
    if (["PUBLISH_COMPLETE", "SEND_TO_USER_INBOX", "FAILED"].includes(st.status)) break;
    prog(Math.min(95, 62 + i), "틱톡이 영상 처리 중");
    await new Promise((r) => setTimeout(r, 3000));
  }
  if (st.status === "FAILED") throw new Error(`틱톡 처리 실패: ${st.fail_reason || "알 수 없음"}`);

  const result = {
    publishId: init.publish_id,
    mode: o.mode === "direct" ? "direct" : "inbox",
    status: st.status || "PROCESSING",
    uploadedAt: new Date().toISOString(),
  };
  const postId = st.publicaly_available_post_id?.[0];
  if (postId && o.username) result.url = `https://www.tiktok.com/@${o.username}/video/${postId}`;
  result.note =
    result.mode === "inbox"
      ? "틱톡 앱 받은편지함(알림)에서 초안을 열어 게시를 마무리하세요."
      : st.status === "PUBLISH_COMPLETE"
        ? "게시 완료"
        : "틱톡에서 처리 중입니다. 잠시 후 앱에서 확인하세요.";
  prog(100, "틱톡 전송 완료");
  return result;
}
