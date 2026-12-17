// 영상 공장 데스크톱 앱 (Electron)
// 앱 안에서 기존 로컬 서버(server.js)를 그대로 띄우고, 그 화면을 창으로 보여 줍니다.
const { app, BrowserWindow, Menu, shell, dialog } = require("electron");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const PORT = 3939; // 유튜브·틱톡 연결 주소(redirect URI)가 이 포트로 등록되어 있음
const URL_HOME = `http://localhost:${PORT}/`;
const APP_ROOT = path.join(__dirname, "..");

if (!app.requestSingleInstanceLock()) app.quit();
app.commandLine.appendSwitch("lang", "ko-KR"); // 파일 선택·날짜 입력 같은 기본 문구도 한국어로

// ---------- 폴더 · 도구 위치 ----------
const DATA_DIR = app.getPath("userData");                       // 작업 파일, 연결 정보, 설정
// 완성 영상 (찾기 쉬운 곳). 예전 이름 폴더가 이미 있으면 그대로 써서 기존 영상이 흩어지지 않게 함
const OLD_OUTPUT = path.join(app.getPath("videos"), "쇼츠 공장");
const OUTPUT_DIR = fs.existsSync(OLD_OUTPUT) ? OLD_OUTPUT : path.join(app.getPath("videos"), "영상 공장");
const unpacked = (p) => p && p.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);

function setupEnv() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  process.env.SHORTS_DATA_DIR = DATA_DIR;
  process.env.SHORTS_OUTPUT_DIR = OUTPUT_DIR;
  process.env.SHORTS_FONTS_DIR = app.isPackaged ? path.join(process.resourcesPath, "fonts") : path.join(APP_ROOT, "fonts");
  process.env.PORT = String(PORT);
  // 앱에 들어 있는 FFmpeg
  try { process.env.FFMPEG_PATH ||= unpacked(require("ffmpeg-static")); } catch {}
  try { process.env.FFPROBE_PATH ||= unpacked(require("@ffprobe-installer/ffprobe").path); } catch {}
  // macOS·리눅스: 바탕화면에서 실행하면 PATH가 짧아 codex(ChatGPT 이미지)·ant 를 못 찾음 → 로그인 셸의 PATH를 가져옴
  if (process.platform !== "win32") {
    const extra = ["/opt/homebrew/bin", "/usr/local/bin", path.join(app.getPath("home"), ".npm-global", "bin"), path.join(app.getPath("home"), ".local", "bin")];
    let shellPath = "";
    try {
      shellPath = execFileSync(process.env.SHELL || "/bin/zsh", ["-ilc", 'printf "__P__%s__P__" "$PATH"'], { timeout: 4000, encoding: "utf8" }).split("__P__")[1] || "";
    } catch {}
    process.env.PATH = [...new Set([...shellPath.split(":"), ...(process.env.PATH || "").split(":"), ...extra].filter(Boolean))].join(":");
  }
  // 설정 파일 견본
  const envFile = path.join(DATA_DIR, ".env");
  if (!fs.existsSync(envFile)) {
    fs.writeFileSync(envFile, [
      "# 영상 공장 설정 파일 — 줄 앞의 # 을 지우고 값을 넣은 뒤 앱을 다시 시작하세요.",
      "",
      "# AI 대본 (Claude API 키). 없으면 템플릿 대본으로 만듭니다.",
      "# ANTHROPIC_API_KEY=sk-ant-...",
      "",
      "# 인기 쇼츠 검색 (YouTube Data API 키, 선택)",
      "# YOUTUBE_API_KEY=",
      "",
    ].join("\n"));
  }
  // 문제 해결용 기록
  const log = fs.createWriteStream(path.join(DATA_DIR, "app.log"), { flags: "a" });
  for (const k of ["log", "warn", "error"]) {
    const orig = console[k].bind(console);
    console[k] = (...a) => { orig(...a); try { log.write(`[${new Date().toISOString()}] ${a.map((x) => (x instanceof Error ? x.stack : typeof x === "string" ? x : JSON.stringify(x))).join(" ")}\n`); } catch {} };
  }
  for (const k of ["FFMPEG_PATH", "FFPROBE_PATH"]) console.log(`${k}=${process.env[k]}`, fs.existsSync(process.env[k] || "") ? "(있음)" : "(없음 → PATH의 ffmpeg 사용)");
  process.on("uncaughtException", (e) => console.error("uncaughtException", e));
  process.on("unhandledRejection", (e) => console.error("unhandledRejection", e));
}

function portFree(port) {
  return new Promise((res) => {
    const s = net.createServer().once("error", () => res(false)).once("listening", () => s.close(() => res(true)));
    s.listen(port);
  });
}
async function waitForServer(ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if ((await fetch(URL_HOME + "api/office/art")).ok) return true; } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

// ---------- 창 ----------
let win = null;
let waitingExternalLogin = false;
const isLocal = (u) => { try { const x = new URL(u); return (x.hostname === "localhost" || x.hostname === "127.0.0.1") && x.port === String(PORT); } catch { return false; } };

function openExternal(u) { if (/^https?:/i.test(u)) shell.openExternal(u); }

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 920, minWidth: 980, minHeight: 640,
    title: "영상 공장", backgroundColor: "#121121", show: false,
    icon: path.join(APP_ROOT, "build", "icon.png"),
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  win.once("ready-to-show", () => win.show());
  // 구글·틱톡 로그인은 앱 안 창에서 막히므로 기본 브라우저로 엶 → 연결 후 앱으로 돌아오면 새로고침
  const guard = (e, u) => {
    if (isLocal(u)) return;
    e.preventDefault();
    if (/\/(auth|oauth|login|signin|authorize)|accounts\.google|tiktok\.com/i.test(u)) waitingExternalLogin = true;
    openExternal(u);
  };
  win.webContents.on("will-navigate", guard);
  win.webContents.on("will-redirect", guard);
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isLocal(url)) return { action: "allow", overrideBrowserWindowOptions: { backgroundColor: "#121121", autoHideMenuBar: true } };
    openExternal(url);
    return { action: "deny" };
  });
  win.on("focus", () => {
    if (!waitingExternalLogin) return;
    waitingExternalLogin = false;
    setTimeout(() => win?.webContents.reload(), 300);
  });
  win.on("page-title-updated", (e) => e.preventDefault());
  win.loadURL(URL_HOME);
}

function buildMenu() {
  const open = (p) => () => shell.openPath(p);
  const tpl = [
    ...(process.platform === "darwin" ? [{ role: "appMenu" }] : []),
    {
      label: "파일",
      submenu: [
        { label: "완성 영상 폴더 열기", click: open(OUTPUT_DIR) },
        { label: "데이터 폴더 열기", click: open(DATA_DIR) },
        { label: "설정 파일(.env) 열기", click: open(path.join(DATA_DIR, ".env")) },
        { type: "separator" },
        { label: "AI 오피스 새 창으로 열기", click: () => { const w = new BrowserWindow({ width: 1280, height: 820, title: "AI 오피스", backgroundColor: "#121121", autoHideMenuBar: true }); w.loadURL(URL_HOME + "office.html"); } },
        { type: "separator" },
        process.platform === "darwin" ? { role: "close", label: "창 닫기" } : { role: "quit", label: "종료" },
      ],
    },
    { label: "편집", submenu: [{ role: "undo", label: "실행 취소" }, { role: "redo", label: "다시 실행" }, { type: "separator" }, { role: "cut", label: "잘라내기" }, { role: "copy", label: "복사" }, { role: "paste", label: "붙여넣기" }, { role: "selectAll", label: "모두 선택" }] },
    { label: "보기", submenu: [{ role: "reload", label: "새로고침" }, { role: "toggleDevTools", label: "개발자 도구" }, { type: "separator" }, { role: "resetZoom", label: "원래 크기" }, { role: "zoomIn", label: "확대" }, { role: "zoomOut", label: "축소" }, { type: "separator" }, { role: "togglefullscreen", label: "전체 화면" }] },
    { label: "도움말", submenu: [
      { label: "사용 설명서", click: () => openExternal("https://github.com/HELIOS4397/helios-homepage/tree/main/shorts-maker#readme") },
      { label: "문제 해결 기록(app.log) 열기", click: open(path.join(DATA_DIR, "app.log")) },
    ] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(tpl));
}

app.on("second-instance", () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on("window-all-closed", () => app.quit());

app.whenReady().then(async () => {
  setupEnv();
  buildMenu();
  if (!(await portFree(PORT))) {
    // 이미 다른 곳(예: npm start)에서 같은 서버가 켜져 있으면 그것을 씀
    if (!(await waitForServer(1500))) {
      dialog.showErrorBox("영상 공장", `포트 ${PORT}을(를) 다른 프로그램이 쓰고 있어 시작할 수 없습니다.\n그 프로그램을 닫고 다시 실행해 주세요.`);
      return app.quit();
    }
  } else {
    try {
      await import(pathToFileURL(path.join(APP_ROOT, "server.js")).href);
    } catch (e) {
      console.error("서버 시작 실패", e);
      dialog.showErrorBox("영상 공장", "서버를 시작하지 못했습니다:\n" + (e?.message || e));
      return app.quit();
    }
    if (!(await waitForServer())) console.warn("서버 응답 대기 시간 초과");
  }
  createWindow();
});
