// AI 오피스: 실제 작업 진행 상황을 "로봇 에이전트들의 지시·협업·보고" 이벤트로 바꿔 실시간 방송(SSE)
//
// 조직도
//   대표(director)
//   ├─ 기획팀장(planner): 상품분석봇(scout), 트렌드분석봇(analyst), 대본작가봇(writer)
//   ├─ 제작팀장(producer): 이미지봇(painter), 성우봇(voice), 편집봇(editor)
//   └─ 배포팀장(publisher): 유튜브봇(yt), 인스타봇(ig), 틱톡봇(tt)
//
// 이벤트 종류 (클라이언트 public/office.html 이 애니메이션으로 표현)
//   say      { agent, text }                    혼잣말·공지 (말풍선)
//   order    { from, to, text }                 지시: from이 to 자리로 걸어가 말함
//   handoff  { from, to, text }                 협업: 결과물을 다음 담당에게 넘김
//   report   { from, to, text, ok }             보고: 결과를 상급자에게 알림
//   progress { agent, text, progress, title }   작업 중 실행창(고정 말풍선) 갱신
//   idle     { agent }                          실행창 닫기
//   error    { agent, text }                    오류 말풍선
import { EventEmitter } from "node:events";

export const LEAD = {
  scout: "planner", analyst: "planner", writer: "planner",
  painter: "producer", voice: "producer", editor: "producer",
  yt: "publisher", ig: "publisher", tt: "publisher",
  planner: "director", producer: "director", publisher: "director",
};

const NAME = {
  director: "대표", planner: "기획팀장", producer: "제작팀장", publisher: "배포팀장",
  scout: "상품분석봇", analyst: "트렌드분석봇", writer: "대본작가봇",
  painter: "이미지봇", voice: "성우봇", editor: "편집봇",
  yt: "유튜브봇", ig: "인스타봇", tt: "틱톡봇",
};

// 팀장이 팀원에게 내리는 지시
const TASK = {
  scout: "상품 정보랑 사진 좀 모아 줄래요?",
  analyst: "잘 된 쇼츠 공식 좀 확인해 줘요.",
  writer: "대본 부탁해요. 훅은 세게!",
  painter: "ChatGPT로 연출 컷 그려 주세요.",
  voice: "나레이션 녹음 부탁해요.",
  editor: "장면 붙여서 세로 영상으로 뽑아 줘요.",
  yt: "유튜브 쇼츠로 올려 주세요.",
  ig: "인스타 릴스로 올려 주세요.",
  tt: "틱톡으로 보내 주세요.",
};
// 대표가 팀장에게
const TEAM_TASK = {
  planner: "기획 시작해 주세요.",
  producer: "영상 제작 들어가죠.",
  publisher: "배포 준비해 주세요.",
};
// 작업 종류별로 대표가 팀장에게 하는 말 (없으면 TEAM_TASK)
const KIND_TASK = {
  imagegen: "연출 이미지가 필요해요.",
  officeart: "사무실 리모델링 그림 부탁해요! 🎨",
  script: "대본 준비해 주세요.",
  scrape: "상품 조사 부탁해요.",
  reference: "트렌드 분석 부탁해요.",
  youtube: "업로드 부탁해요.",
  instagram: "업로드 부탁해요.",
  tiktok: "업로드 부탁해요.",
  coupang: "쿠팡에서 요즘 뜨는 상품 좀 찾아 주세요! 🛒",
};
const QUIET_START = new Set(["script", "scrape", "reference"]); // 짧은 작업은 대표 공지 생략
// 다음 담당에게 넘길 때
const HANDOFF = {
  scout: "상품 정보 넘겨요!",
  analyst: "이 공식대로 가면 됩니다.",
  writer: "대본 완성! 이걸로 가요.",
  painter: "이미지 다 그렸어요.",
  voice: "녹음 파일 넘겨요.",
  editor: "영상 나왔어요! 올려 주세요.",
  yt: "유튜브 끝, 다음 부탁해요.",
  ig: "인스타 끝, 다음 부탁해요.",
  tt: "틱톡도 끝!",
};

// 진행 메시지 → 담당 에이전트 (첫 번째가 주 담당, 나머지는 같이 일하는 동료)
export function classify(msg = "") {
  const m = String(msg);
  if (/유튜브/.test(m)) return ["yt"];
  if (/인스타|릴스/.test(m)) return ["ig"];
  if (/틱톡/.test(m)) return ["tt"];
  if (/ChatGPT|AI 이미지|이미지 \d+\/\d+장|이미지 \d+장|사무실 그림/.test(m)) return ["painter"];
  if (/음성·영상|장면 \d+\/\d+/.test(m)) return ["editor", "voice"];
  if (/음성|나레이션|녹음/.test(m)) return ["voice"];
  if (/클립|자막|합성|렌더|인코딩|영상 제작|영상 만드/.test(m)) return ["editor"];
  if (/대본/.test(m)) return ["writer"];
  if (/레퍼런스|공식|인기 쇼츠/.test(m)) return ["analyst"];
  if (/페이지 분석|이미지 준비|상품 정보/.test(m)) return ["scout"];
  return null;
}

const DEFAULT = {
  render: ["editor", "voice"], imagegen: ["painter"], officeart: ["painter"], youtube: ["yt"], instagram: ["ig"], tiktok: ["tt"],
  batch: ["scout"], coupang: ["scout", "analyst"], scrape: ["scout"], script: ["writer"], reference: ["analyst"],
};

// ---------------- 방송 ----------------
const bus = new EventEmitter();
bus.setMaxListeners(50);
const recent = [];
const live = new Map(); // agent → 마지막 progress 이벤트
let seq = 0;

export function emit(ev) {
  const e = { id: ++seq, t: Date.now(), ...ev };
  if (e.type === "progress") live.set(e.agent, e);
  if (e.type === "idle" || e.type === "error") live.delete(e.agent);
  recent.push(e);
  if (recent.length > 120) recent.shift();
  bus.emit("ev", e);
  return e;
}

export const say = (agent, text) => emit({ type: "say", agent, text });

/** GET /api/office/stream (Server-Sent Events) */
export function stream(req, res) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  const send = (e) => res.write(`data: ${JSON.stringify(e)}\n\n`);
  // 접속하자마자: 최근 기록(로그용)과 지금 일하는 중인 에이전트 상태
  send({ type: "hello", names: NAME, lead: LEAD, history: recent.slice(-40), live: [...live.values()] });
  bus.on("ev", send);
  const beat = setInterval(() => res.write(": ping\n\n"), 25000);
  req.on("close", () => {
    clearInterval(beat);
    bus.off("ev", send);
  });
}

// ---------------- 작업(Task) ----------------
let taskSeq = 0;

class Task {
  constructor(kind, title) {
    this.id = ++taskSeq;
    this.kind = kind;
    this.title = String(title || "새 작업").slice(0, 40);
    this.agents = [];
    this.started = false;
    this.closed = false;
    this.lastAt = 0;
    this.lastText = "";
    this.trail = null;
  }
  get agent() {
    return this.agents[0];
  }
  base() {
    return { task: this.id, title: this.title, kind: this.kind };
  }
  /** 지금 담당(agents)과 진행 메시지 */
  step(agents, text, progress) {
    if (this.closed) return;
    agents = agents?.length ? agents : DEFAULT[this.kind] || ["editor"];
    const [a] = agents;
    const b = this.base();
    if (!this.started) {
      this.started = true;
      if (!QUIET_START.has(this.kind)) say("director", `새 작업 들어왔어요: ${this.title}`);
    }
    const changed = a !== this.agent;
    if (changed) {
      const prev = this.agent;
      if (!prev) {
        emit({ type: "order", from: "director", to: LEAD[a], text: `「${this.title}」 ${KIND_TASK[this.kind] || TEAM_TASK[LEAD[a]]}`, ...b });
        emit({ type: "order", from: LEAD[a], to: a, text: TASK[a], ...b });
      } else {
        emit({ type: "handoff", from: prev, to: a, text: HANDOFF[prev] || "넘겨요!", ...b });
        if (LEAD[prev] !== LEAD[a]) emit({ type: "order", from: LEAD[prev], to: LEAD[a], text: `${NAME[LEAD[a]]}님, 이제 ${NAME[LEAD[a]].replace("팀장", "")}팀 차례예요!`, ...b });
      }
    }
    for (const old of this.agents) if (!agents.includes(old)) emit({ type: "idle", agent: old, ...b });
    this.agents = agents;
    if (text === "완료") return; // 마무리는 done()이 보고
    const now = Date.now();
    clearTimeout(this.trail);
    if (!changed && text === this.lastText && now - this.lastAt < 3000) return;
    if (!changed && now - this.lastAt < 450) {
      // 너무 잦으면 잠시 뒤 마지막 메시지만 보냄
      this.trail = setTimeout(() => this.step(this.agents, text, progress), 460 - (now - this.lastAt));
      return;
    }
    this.lastAt = now;
    this.lastText = text;
    emit({ type: "progress", agent: a, text: text || "작업 중", progress: progress ?? null, ...b });
    for (const h of agents.slice(1)) {
      emit({ type: "progress", agent: h, text: h === "voice" && /장면 \d+\/\d+/.test(text || "") ? `${text.replace(/ 음성·영상 생성 중/, "")} 나레이션 녹음 중` : `${NAME[a]} 돕는 중`, progress: progress ?? null, ...b });
    }
  }
  done(summary, ok = true) {
    clearTimeout(this.trail);
    if (this.closed) return;
    if (!this.started) this.step(DEFAULT[this.kind], "작업 중", 0);
    this.closed = true;
    const b = this.base();
    const a = this.agent;
    for (const h of this.agents.slice(1)) emit({ type: "idle", agent: h, ...b });
    emit({ type: "idle", agent: a, ...b });
    emit({ type: "report", from: a, to: LEAD[a], text: ok ? "다 됐어요!" : "끝났는데 일부 문제가 있어요.", ok, ...b });
    emit({ type: "report", from: LEAD[a], to: "director", text: summary || `「${this.title}」 완료!`, ok, ...b });
  }
  fail(message) {
    clearTimeout(this.trail);
    if (this.closed) return;
    if (!this.started) this.step(DEFAULT[this.kind], "작업 중", 0);
    this.closed = true;
    const b = this.base();
    const a = this.agent;
    for (const h of this.agents.slice(1)) emit({ type: "idle", agent: h, ...b });
    emit({ type: "error", agent: a, text: String(message || "알 수 없는 오류").slice(0, 160), ...b });
    emit({ type: "report", from: LEAD[a], to: "director", text: `「${this.title}」 문제가 생겼어요: ${String(message || "").slice(0, 80)}`, ok: false, ...b });
  }
  /** 조용히 종료 (취소·건너뜀) */
  close(text) {
    clearTimeout(this.trail);
    if (this.closed) return;
    this.closed = true;
    for (const x of this.agents) emit({ type: "idle", agent: x, ...this.base() });
    if (this.started && text) say(LEAD[this.agent] || "director", `「${this.title}」 ${text}`);
  }
}

export function task(kind, title) {
  return new Task(kind, title);
}

/** 요약 문구 */
function summary(kind, title, o) {
  if (kind === "render") {
    const ups = [o.youtube && "유튜브", o.instagram && "인스타", o.tiktok && "틱톡"].filter(Boolean);
    return `「${title}」 영상 완성! ${o.duration ? Math.round(o.duration) + "초" : ""}` +
      (ups.length ? ` · ${ups.join("·")} 업로드 완료` : "") + (o.uploadError ? " · 업로드 일부 실패" : "");
  }
  if (kind === "imagegen") return `이미지 ${o.result?.images?.length ?? ""}장 완성했어요.`;
  if (kind === "officeart") return `사무실 리모델링 끝! 그림 ${o.result?.made ?? ""}장 새로 걸었어요.`;
  if (kind === "batch") return `「${title}」 ${o.message || "완료"}`;
  return `「${title}」 ${o.message && o.message !== "완료" ? o.message : "업로드 완료"}`;
}

/**
 * 진행률 객체(job 또는 일괄 작업 줄)를 감싸서, status/message/progress가 바뀔 때마다 이벤트로 방송
 * 기존 코드는 Object.assign(job, {...}) 그대로 쓰면 됨
 */
export function track(target, { kind, title }) {
  const t = new Task(kind, title);
  let queued = false;
  const flush = () => {
    queued = false;
    const o = target;
    if (t.closed) return;
    if (o.status === "done") return t.done(summary(kind, t.title, o), !o.uploadError);
    if (o.status === "error") return t.fail(o.message);
    if (o.status === "skipped" || o.status === "cancelled") return t.close("건너뛰었어요.");
    if (o.status === "waiting") return;
    t.step(classify(o.message) || (t.agent ? [t.agent] : null), o.message, o.progress);
  };
  return new Proxy(target, {
    set(o, k, v) {
      o[k] = v;
      if ((k === "status" || k === "message" || k === "progress") && !queued) {
        queued = true;
        queueMicrotask(flush);
      }
      return true;
    },
  });
}
