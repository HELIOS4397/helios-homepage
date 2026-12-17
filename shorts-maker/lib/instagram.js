// 인스타그램 릴스 업로드 (Instagram API with Facebook Login, Graph API)
// 로컬 파일을 Meta 서버로 직접 올리는 "재개 가능 업로드(resumable)"를 써서 공개 서버가 필요 없음
//   1) POST /{ig-user-id}/media  media_type=REELS, upload_type=resumable  → { id, uri }
//   2) POST {uri}  (rupload.facebook.com)  헤더 offset, file_size  본문 = 영상 바이트
//   3) GET /{container-id}?fields=status_code  → FINISHED 될 때까지 대기
//   4) POST /{ig-user-id}/media_publish  creation_id=컨테이너 ID
import { readFile, writeFile, mkdir, rm, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

const CRED_DIR = resolve(import.meta.dirname, "..", "credentials");
const FILE = join(CRED_DIR, "instagram.json");
const VERSION = process.env.META_GRAPH_VERSION || "v23.0";
const GRAPH = process.env.META_GRAPH_BASE || `https://graph.facebook.com/${VERSION}`; // 테스트용 덮어쓰기 가능

async function load() {
  return existsSync(FILE) ? JSON.parse(await readFile(FILE, "utf8")) : null;
}
async function save(cfg) {
  await mkdir(CRED_DIR, { recursive: true });
  await writeFile(FILE, JSON.stringify(cfg, null, 2), { mode: 0o600 });
}

async function graph(path, { method = "GET", params = {}, token } = {}) {
  const url = new URL(path.startsWith("http") ? path : GRAPH + path);
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...params, access_token: token })) {
    if (v == null) continue;
    method === "GET" ? url.searchParams.set(k, v) : body.set(k, v);
  }
  const res = await fetch(url, { method, body: method === "GET" ? undefined : body, signal: AbortSignal.timeout(60000) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error) throw new Error(metaError(json.error) || `HTTP ${res.status}`);
  return json;
}

function metaError(e) {
  if (!e) return "";
  const map = {
    190: "인스타그램 토큰이 만료되었거나 잘못되었습니다. 새 토큰으로 다시 연결해 주세요.",
    10: "권한이 없습니다. 토큰에 instagram_basic, instagram_content_publish, pages_read_engagement, pages_show_list 권한이 있는지 확인하세요.",
    200: "권한이 없습니다. 토큰 권한(instagram_content_publish)을 확인하세요.",
    9: "인스타그램 게시 한도(24시간)에 도달했습니다. 나중에 다시 시도하세요.",
    4: "요청이 너무 많습니다. 잠시 후 다시 시도하세요.",
  };
  return map[e.code] || e.error_user_msg || e.message;
}

/**
 * 연결: Graph API 탐색기에서 만든 토큰을 받아
 *  - 앱 ID/시크릿이 있으면 장기 토큰(약 60일)으로 교환 → 그 토큰으로 받은 페이지 토큰은 만료 없음
 *  - 연결된 페이지 중 인스타 비즈니스/크리에이터 계정을 찾음
 */
export async function connect({ token, appId, appSecret }) {
  if (!token) throw new Error("액세스 토큰을 입력해 주세요");
  let userToken = token.trim();
  let longLived = false;
  if (appId && appSecret) {
    const r = await graph("/oauth/access_token", {
      params: { grant_type: "fb_exchange_token", client_id: appId, client_secret: appSecret, fb_exchange_token: userToken },
    });
    userToken = r.access_token;
    longLived = true;
  }

  const accounts = [];
  try {
    const r = await graph("/me/accounts", {
      token: userToken,
      params: { fields: "name,access_token,instagram_business_account{id,username}", limit: 100 },
    });
    for (const p of r.data || []) {
      if (p.instagram_business_account) {
        accounts.push({
          pageId: p.id,
          pageName: p.name,
          pageToken: p.access_token,
          igUserId: p.instagram_business_account.id,
          username: p.instagram_business_account.username,
        });
      }
    }
  } catch {}
  // 페이지 토큰을 직접 넣은 경우
  if (!accounts.length) {
    const me = await graph("/me", { token: userToken, params: { fields: "id,name,instagram_business_account{id,username}" } });
    if (me.instagram_business_account) {
      accounts.push({
        pageId: me.id, pageName: me.name, pageToken: userToken,
        igUserId: me.instagram_business_account.id, username: me.instagram_business_account.username,
      });
    }
  }
  if (!accounts.length) {
    throw new Error("이 토큰으로 접근할 수 있는 인스타그램 비즈니스/크리에이터 계정이 없습니다. 인스타 계정을 프로페셔널 계정으로 바꾸고 페이스북 페이지에 연결했는지 확인하세요.");
  }
  await save({ accounts, selected: accounts[0].igUserId, longLived, connectedAt: new Date().toISOString() });
  return status();
}

export async function select(igUserId) {
  const cfg = await load();
  if (!cfg?.accounts?.some((a) => a.igUserId === igUserId)) throw new Error("계정을 찾을 수 없습니다");
  cfg.selected = igUserId;
  await save(cfg);
}

export async function disconnect() {
  await rm(FILE, { force: true });
}

export async function status() {
  const cfg = await load();
  if (!cfg) return { connected: false };
  const acc = cfg.accounts.find((a) => a.igUserId === cfg.selected) || cfg.accounts[0];
  const out = {
    connected: true,
    username: acc.username,
    accounts: cfg.accounts.map((a) => ({ igUserId: a.igUserId, username: a.username, pageName: a.pageName })),
    selected: acc.igUserId,
    longLived: cfg.longLived,
  };
  try {
    const lim = await graph(`/${acc.igUserId}/content_publishing_limit`, { token: acc.pageToken, params: { fields: "quota_usage,config" } });
    const d = lim.data?.[0];
    if (d) out.quota = { used: d.quota_usage, total: d.config?.quota_total };
  } catch (e) {
    out.error = e.message;
  }
  return out;
}

// 캡션: 2,200자, 해시태그 30개 제한
export function buildCaption({ title, description, hashtags }) {
  const tags = [...new Set((hashtags || []).map((t) => (t.startsWith("#") ? t : "#" + t)).filter((t) => !/^#shorts$/i.test(t)))].slice(0, 30);
  if (!tags.some((t) => /릴스|reels/i.test(t))) tags.unshift("#릴스");
  const head = String(title || "").replace(/#shorts/gi, "").trim();
  let body = String(description || "").trim();
  const inBody = (body.match(/#[^\s#]+/g) || []).length;
  const room = Math.max(0, 30 - inBody);
  let caption = [head, body, tags.slice(0, room).join(" ")].filter(Boolean).join("\n\n");
  if (caption.length > 2200) caption = caption.slice(0, 2197) + "...";
  return caption;
}

/**
 * @param {object} o  { file, title, description, hashtags, comment, shareToFeed, onProgress }
 */
export async function uploadReel(o) {
  const cfg = await load();
  if (!cfg) throw new Error("인스타그램 계정이 연결되지 않았습니다");
  const acc = cfg.accounts.find((a) => a.igUserId === cfg.selected) || cfg.accounts[0];
  const token = acc.pageToken;
  const prog = (p, m) => o.onProgress?.(p, m);

  prog(5, "인스타 업로드 준비 중");
  const container = await graph(`/${acc.igUserId}/media`, {
    method: "POST",
    token,
    params: {
      media_type: "REELS",
      upload_type: "resumable",
      caption: buildCaption(o),
      share_to_feed: o.shareToFeed === false ? "false" : "true",
      thumb_offset: o.thumbOffsetMs ?? 1000,
    },
  });
  if (!container.uri) throw new Error("Meta가 업로드 주소를 주지 않았습니다 (계정·권한 확인)");

  prog(15, "인스타로 영상 전송 중");
  const size = (await stat(o.file)).size;
  const up = await fetch(container.uri, {
    method: "POST",
    headers: { Authorization: `OAuth ${token}`, offset: "0", file_size: String(size) },
    body: await readFile(o.file),
    signal: AbortSignal.timeout(600000),
  });
  const upJson = await up.json().catch(() => ({}));
  if (!up.ok || upJson.success === false) throw new Error(`영상 전송 실패: ${upJson.debug_info?.message || metaError(upJson.error) || up.status}`);

  // 처리 대기 (최대 약 5분)
  for (let i = 0; i < 60; i++) {
    const st = await graph(`/${container.id}`, { token, params: { fields: "status_code,status" } });
    if (st.status_code === "FINISHED") break;
    if (st.status_code === "ERROR" || st.status_code === "EXPIRED") {
      throw new Error(`인스타 영상 처리 실패: ${st.status || st.status_code}`);
    }
    prog(Math.min(85, 40 + i * 2), "인스타가 영상 처리 중");
    if (i === 59) throw new Error("인스타 영상 처리가 5분 안에 끝나지 않았습니다. 잠시 후 인스타 앱에서 확인해 주세요.");
    await new Promise((r) => setTimeout(r, 5000));
  }

  prog(90, "릴스 게시 중");
  const pub = await graph(`/${acc.igUserId}/media_publish`, { method: "POST", token, params: { creation_id: container.id } });
  let permalink = "";
  try {
    permalink = (await graph(`/${pub.id}`, { token, params: { fields: "permalink" } })).permalink;
  } catch {}

  const result = { id: pub.id, url: permalink || `https://www.instagram.com/${acc.username}/reels/`, account: acc.username, uploadedAt: new Date().toISOString() };
  if (o.comment?.trim()) {
    try {
      await graph(`/${pub.id}/comments`, { method: "POST", token, params: { message: o.comment.slice(0, 2200) } });
      result.comment = "작성됨";
    } catch (e) {
      result.comment = `댓글 작성 실패: ${e.message} (instagram_manage_comments 권한 필요)`;
    }
  }
  prog(100, "인스타 게시 완료");
  return result;
}
