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
| 5. 업로드 준비 | `output/`에 MP4, 업로드 문구(.txt), 대본(.json) 저장. 제휴 링크가 있으면 수수료 고지 문구 자동 포함 | |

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

## 사용 팁

- 이미지는 **3~6장**이 좋습니다. 장면마다 어떤 이미지를 쓸지 대본 표에서 고를 수 있습니다.
- 배경음악은 저작권 걱정 없는 음원(유튜브 오디오 보관함 등)을 mp3로 올리세요. 볼륨은 나레이션보다 낮게 자동 조절됩니다.
- 쿠팡 등 일부 쇼핑몰은 자동 접근을 막아 URL 분석이 실패할 수 있습니다. 이럴 땐 상품명·특징을 직접 입력하고 이미지를 저장해 업로드하세요.
- AI 음성·이미지를 쓴 영상은 유튜브 업로드 시 "변경되거나 합성된 콘텐츠" 표시를 확인하세요.
- 제휴 링크 영상은 설명란과 고정 댓글에 **대가성 고지 문구**를 꼭 넣으세요 (자동 생성 문구 포함됨).

## 폴더 구조

```
shorts-maker/
├─ server.js          # Express 서버, API (/api/scrape, /api/script, /api/render, /api/jobs/:id, /api/library)
├─ lib/scrape.js      # 상품 페이지 분석
├─ lib/script.js      # Claude 대본 생성 + 템플릿 대본
├─ lib/tts.js         # Edge TTS 음성
├─ lib/render.js      # FFmpeg 렌더링, ASS 자막
├─ public/index.html  # 웹 UI
├─ scripts/fetch-fonts.js
├─ fonts/             # Noto Sans KR (npm install 시 자동 다운로드)
├─ work/              # 작업 임시 파일
└─ output/            # 완성 영상 + 업로드 문구
```

## 다음 단계 아이디어

- 유튜브 Data API로 예약 업로드 (OAuth 연동)
- 상품 여러 개를 CSV로 넣어 한 번에 여러 편 제작
- AI 이미지/영상 생성으로 연출 컷 추가
