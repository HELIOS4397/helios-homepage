# 🎬 쇼핑 쇼츠 자동 제작기

상품 정보만 넣으면 **AI 대본 → AI 음성(나레이션) → 자막 → 9:16 세로 영상(MP4)** 까지 자동으로 만들어 주는 로컬 웹앱입니다.
유튜브 쇼츠·인스타 릴스·틱톡용 쇼핑/제휴마케팅(쿠팡 파트너스 등) 영상 제작을 목표로 합니다.

## 작동 흐름

| 단계 | 하는 일 | 사용 기술 |
|---|---|---|
| 1. 상품 정보 | URL을 넣으면 상품명·가격·설명·이미지를 자동으로 가져옴. 막히면 직접 입력하고 이미지 업로드 | OpenGraph / JSON-LD 파싱 |
| 2. AI 대본 | 훅 → 문제 → 해결 → 장점 → 가격 → CTA 구조의 장면별 대본 + 유튜브 제목/설명/해시태그 생성. 화면에서 바로 수정 가능 | Claude API (키가 없으면 템플릿 대본) |
| 3. 음성 | 장면별 한국어 신경망 TTS 생성 (선희/인준/현수) | Edge TTS (무료, `msedge-tts`) |
| 4. 영상 | 흐린 배경 + 상품 이미지 + 줌인/줌아웃, 상단 훅 문구, 가격 배지, 큰 자막, 나레이션 자막, BGM 믹싱 → 1080×1920 30fps MP4 | FFmpeg + ASS 자막 + Noto Sans KR |
| 5. 업로드 | `output/`에 MP4·업로드 문구·대본 저장. 유튜브에 바로/자동/예약 업로드, 구매 링크 댓글 자동 작성, AI 합성 콘텐츠 표시 | YouTube Data API v3 |

## 설치

필요한 것: **Node.js 22 이상**, **FFmpeg** (`ffmpeg`, `ffprobe`가 PATH에 있어야 함)

- macOS: `brew install ffmpeg`
- Windows: `winget install ffmpeg`
- Ubuntu: `sudo apt install ffmpeg`

```bash
cd shorts-maker
npm install          # 설치 후 한글 폰트(Noto Sans KR)를 자동으로 내려받습니다
npm start            # → http://localhost:3939
```

### AI 대본 켜기 (선택)

키가 없어도 템플릿 대본으로 영상은 만들어집니다. 상품에 맞는 AI 대본을 쓰려면 둘 중 하나:

```bash
ant auth login                      # Anthropic CLI 로그인 (권장)
# 또는
export ANTHROPIC_API_KEY=sk-ant-... # Windows PowerShell: $env:ANTHROPIC_API_KEY="sk-ant-..."
```

기본 모델은 `claude-opus-5-5`이며 `CLAUDE_MODEL` 환경변수로 바꿀 수 있습니다.

## 유튜브 업로드 설정 (처음 한 번)

앱의 **4. 유튜브 업로드**에서 영상을 바로 올리거나, 렌더링이 끝나면 자동으로 올리거나, 예약 공개할 수 있습니다. 이를 위해 내 Google Cloud 프로젝트에서 OAuth 클라이언트를 한 번 만들어야 합니다.

1. [Google Cloud 콘솔](https://console.cloud.google.com/)에서 새 프로젝트를 만듭니다.
2. **API 및 서비스 → 라이브러리**에서 **YouTube Data API v3**를 찾아 **사용**을 누릅니다.
3. **OAuth 동의 화면**(Google 인증 플랫폼)을 만듭니다. 대상은 **외부**로 하고, **테스트 사용자**에 업로드할 유튜브 채널의 구글 계정을 추가합니다.
4. **사용자 인증 정보 → 사용자 인증 정보 만들기 → OAuth 클라이언트 ID**를 누르고, 애플리케이션 유형을 **데스크톱 앱**으로 만든 뒤 **JSON 다운로드**를 누릅니다.
5. 받은 파일을 `shorts-maker/credentials/client_secret.json`으로 저장하고 `npm start`로 서버를 다시 켭니다.
   (환경변수 `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`으로 넣어도 됩니다.)
6. 앱에서 **[구글 계정 연결]**을 누르고 로그인합니다. "확인되지 않은 앱" 경고가 나오면 **고급 → 이동**을 누르세요. 내가 만든 앱이라 괜찮습니다.

연결 정보는 `credentials/youtube-token.json`에 저장됩니다(git 제외). 다른 사람에게 공유하지 마세요.

### 꼭 알아둘 제한

- **공개 범위 제한:** 구글의 **API 감사(audit)**를 받지 않은 프로젝트로 올린 영상은 유튜브가 **비공개로 잠급니다**. 개인용으로 쓸 때는 비공개로 올린 뒤 유튜브 스튜디오에서 직접 공개로 바꾸면 됩니다. 앱에서 바로 공개/예약 공개까지 하려면 구글에 [감사 신청](https://support.google.com/youtube/contact/yt_api_form)을 해야 합니다.
- **하루 업로드 횟수:** 업로드 1회가 API 할당량을 크게 씁니다(1,600단위로 알려져 있음). 그래서 기본 할당량(하루 10,000)으로는 **하루 약 6편**이 한도입니다. 더 필요하면 Google Cloud에서 할당량 증가를 신청하세요.
- **테스트 모드 토큰 만료:** 동의 화면이 "테스트" 상태면 연결이 **7일마다 만료**됩니다. 만료되면 [연결 해제] 후 다시 연결하세요.
- **댓글 고정:** 구매 링크 댓글은 자동으로 달지만, API로는 댓글을 고정할 수 없습니다. 유튜브 스튜디오에서 직접 고정해 주세요.

## 사용 팁

- 이미지는 **3~6장**이 좋습니다. 장면마다 어떤 이미지를 쓸지 대본 표에서 고를 수 있습니다.
- 배경음악은 저작권 걱정 없는 음원(유튜브 오디오 보관함 등)을 mp3로 올리세요. 볼륨은 나레이션보다 낮게 자동 조절됩니다.
- 쿠팡 등 일부 쇼핑몰은 자동 접근을 막아 URL 분석이 실패할 수 있습니다. 이럴 땐 상품명·특징을 직접 입력하고 이미지를 저장해 업로드하세요.
- AI 음성·이미지를 쓴 영상은 유튜브 업로드 시 "변경되거나 합성된 콘텐츠" 표시를 확인하세요.
- 제휴 링크 영상은 설명란과 고정 댓글에 **대가성 고지 문구**를 꼭 넣으세요 (자동 생성 문구 포함됨).

## 폴더 구조

```
shorts-maker/
├─ server.js          # Express 서버, API (/api/scrape, /api/script, /api/render, /api/jobs/:id, /api/library, /api/youtube/*)
├─ lib/scrape.js      # 상품 페이지 분석
├─ lib/script.js      # Claude 대본 생성 + 템플릿 대본
├─ lib/tts.js         # Edge TTS 음성
├─ lib/render.js      # FFmpeg 렌더링, ASS 자막
├─ lib/youtube.js     # 유튜브 OAuth 연결 + 업로드
├─ public/index.html  # 웹 UI
├─ scripts/fetch-fonts.js
├─ fonts/             # Noto Sans KR (npm install 시 자동 다운로드)
├─ work/              # 작업 임시 파일
└─ output/            # 완성 영상 + 업로드 문구
```

## 다음 단계 아이디어

- 인스타그램 릴스 / 틱톡 업로드 연동
- 상품 여러 개를 CSV로 넣어 한 번에 여러 편 제작
- AI 이미지/영상 생성으로 연출 컷 추가
