<p align="center">
  <img src="docs/images/overview-ko.png" alt="Marginproof — LLM 호출을 업무 1건 원가와 유저별 마진으로 바꾸고, 적자는 나가기 전에 막습니다" width="100%">
</p>

<p align="center">
  <img alt="Next.js 16" src="https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs">
  <img alt="TypeScript strict" src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white">
  <img alt="tests 232" src="https://img.shields.io/badge/tests-232%20passed-047857">
  <img alt="E2E 17" src="https://img.shields.io/badge/E2E-17%20passed-047857">
  <a href="https://github.com/paul9172-star/marginproof/actions/workflows/ci.yml"><img alt="CI (GitHub Actions)" src="https://img.shields.io/github/actions/workflow/status/paul9172-star/marginproof/ci.yml?branch=main&label=CI&logo=github"></a>
  <img alt="SQLite · PostgreSQL" src="https://img.shields.io/badge/DB-SQLite%20%C2%B7%20PostgreSQL-4169E1?logo=postgresql&logoColor=white">
</p>

> [!NOTE]
> **누구나 자기 서버나 PC에 직접 올려 쓰는 셀프 호스팅 오픈소스 AI FinOps 도구입니다.** 저장소를 클론해 `docker compose up` 한 번(또는 `pnpm install && pnpm dev`)이면 SQLite 파일 하나로 뜹니다. `ADMIN_PASSWORD`를 설정하면 관리자 인증이 켜지고, 「내 데이터」에서 자기 회사의 AI 사용량(CSV·SDK)과 구독 매출을 넣어 그대로 쓸 수 있습니다 — 가입·클라우드 계정·외부 DB는 필요 없습니다. **라이브 데모 https://marginproof.vercel.app** 는 설치 없이 둘러보는 체험용으로, 데모 저장은 방문자별 임시 복사본에만 반영되고 2시간 뒤 초기화됩니다. 화면의 회사 「하루마켓」과 모든 금액·마진·PR 예측 오차·품질 점수는 **seed=42로 만든 가상 데모 데이터**이며, 실제 서비스 운영 수치가 아닙니다.

<p align="center">
  <a href="#30초-로컬-실행"><b>30초 실행</b></a> ·
  <a href="#핵심-기능">핵심 기능</a> ·
  <a href="#보안-및-인증">보안 및 인증</a> ·
  <a href="#검증-결과">검증 결과</a> ·
  <a href="#지원-범위와-동작-방식">지원 범위</a> ·
  <a href="#문서">문서</a>
</p>

## 30초 로컬 실행

```bash
git clone https://github.com/paul9172-star/marginproof.git
cd marginproof
pnpm install && pnpm db:reset && pnpm dev
open http://localhost:3000
```

Node.js 20.9 이상과 pnpm 10이 필요합니다(pnpm이 없으면 `corepack enable`). **API 키·회원가입·외부 DB 없이** SQLite 파일 하나로 바로 뜹니다.

Docker가 있으면 Node/pnpm 없이 한 줄로도 됩니다:

```bash
git clone https://github.com/paul9172-star/marginproof.git
cd marginproof
docker compose up   # http://localhost:3000
```

## 내 데이터로 쓰기

왼쪽 위 **「데모 | 내 데이터」** 에서 「내 데이터」 → 「내 데이터로 시작」. 데모는 그대로 두고, 내 회사 데이터는 별도 파일(`.data/workspace.db`)에 저장해서 같은 화면으로 봅니다.

1. **설정 → 서비스** — AI 기능과 월 예산 등록(SDK의 `service` 값 = slug)
2. **사용량 넣기** — 설정 → API 키로 키를 발급해 SDK·수집 API로 보내거나, **CSV 업로드**에서 OpenAI·Anthropic 사용량 내보내기를 분석한 뒤 「내 워크스페이스에 저장」
3. **설정 → 구독 매출** — 결제 시스템의 구독 목록 CSV. 유저 ID는 브라우저에서 SDK와 같은 salt로 해시해서 보내 원문은 서버에 가지 않습니다
4. **설정 → 단가표** — 모델 가격이 바뀌면 고치고 「비용 다시 계산」
5. **설정 → 연동 확인** — 최근 들어온 호출, 서비스별 호출/업무(업무 1건에 AI를 몇 번 불렀나), 빠진 유저 ID·단가 없는 모델·trace_id 없는 CSV를 자동 점검

화면은 **오늘(한국 시간) 기준 이번 달**을 보여 주고, 지난달 CSV를 넣었다면 기준 월을 바꿔 볼 수 있습니다.

**코딩 AI로 내 프로젝트에 바로 붙이기**

Cursor나 Claude Code에 이 저장소(`https://github.com/paul9172-star/marginproof`)를 열어 두고, "`@marginproof/sdk`를 설치하고 이 함수 호출을 `track()`으로 감싸서 업무 1건 원가로 기록되게 해 달라"고 요청하면 됩니다. 인터페이스와 예시는 [`packages/sdk/README.md`](packages/sdk/README.md)에 있습니다.

**연동 방법(SDK·HTTP API·CSV, 업무 1건을 묶는 법, 문제 해결)은 [`docs/INTEGRATION.md`](docs/INTEGRATION.md)** 에 있고, 앱의 「연동 가이드」 메뉴에서도 같은 내용을 볼 수 있습니다. 저장 위치·백업·단가표는 [`docs/MY-DATA.md`](docs/MY-DATA.md).

## 핵심 기능

| 화면                | 답하는 질문                                       | 하는 일                                                                                                                           |
| ------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| **전사 원가**       | 이번 달 얼마 썼고, 월말엔 얼마가 되나?            | 누적 비용·월말 예상(`p10~p90` 구간·추세 감지)·AI 원가 차감 마진 KPI, 서비스별 **업무 1건 원가**와 정상/재시도/실패/중단 누수 분해 |
| **적자 유저**       | 누가 AI 원가로 우리를 적자로 만드나?              | 구독료 − 월말 예상 원가로 유저별 마진, 적자·관찰·판정 보류(신규·표본 부족) 상태와 강등 시 마진                                    |
| **절감 시뮬레이터** | 모델을 바꾸면 얼마 아끼고 품질은 얼마나 떨어지나? | 경량 모델 전환 비율·시맨틱 캐싱 → Before/After 원가·품질 점수, 비용-품질 프론티어                                                 |
| **PR 원가 봇**      | 이 PR을 머지하면 원가가 얼마나 오르나?            | diff에서 프롬프트 증가·반복문 안 호출·모델 교체·캐시 제거 등 11가지 패턴 감지 → 건당·월 원가 영향 예측, PR 코멘트·CLI             |
| **CSV 업로드**      | 가입 없이 우리 사용량을 바로 볼 수 있나?          | OpenAI·Anthropic 사용량 내보내기 CSV를 끌어다 놓으면 저장 없이 인사이트 3개(UTF-8·CP949 자동 감지)                                |
| **예산·가드레일**   | 누가 예산을 넘겼고 무엇이 발동해야 하나?          | 경보·자동 강등·하드캡 규칙 편집기, "이 규칙이면 이번 달 언제 발동했을까" 미리보기, **LiteLLM 설정·웹훅으로 내보내기**             |

그 밖에 사내 도구용 **행동 기반 ROI**(수락률·재작업 강도), 앱에 붙이는 **SDK**(`track()` 한 줄 감싸기), REST API가 있습니다.

<table>
  <tr>
    <td colspan="2"><img src="docs/images/01-overview.png" alt="전사 원가"><br><b>전사 원가</b> — 누적 비용·월말 예상·서비스별 업무 1건 원가</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/02-services.png" alt="서비스별 원가"><br><b>서비스별 원가</b> — 서비스마다 업무 1건 원가·예산 소진율</td>
    <td width="50%"><img src="docs/images/03-service-detail.png" alt="서비스 상세"><br><b>서비스 상세</b> — 업무 1건 원가·단계별 비중·누수 분해</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/04-users.png" alt="적자 유저 관리"><br><b>적자 유저 관리</b> — 유저별 구독료 vs 월말 예상 원가</td>
    <td width="50%"><img src="docs/images/05-simulator.png" alt="절감 시뮬레이터"><br><b>절감 시뮬레이터</b> — 70% 전환 + 캐싱 시 −58.4%</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/06-pr.png" alt="PR 원가 감시"><br><b>PR 원가 봇</b> — PR별 예측 이력·게이트·diff 분석</td>
    <td width="50%"><img src="docs/images/07-budget.png" alt="예산·가드레일"><br><b>예산·가드레일</b> — 규칙 편집기와 발동 미리보기</td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/images/08-import.png" alt="CSV 업로드"><br><b>CSV 업로드</b> — 저장 없이 인사이트 3개</td>
  </tr>
</table>

## 기존 도구와 무엇이 다른가

각 도구는 자기 영역에서 훌륭합니다. Marginproof는 그 사이를 **하나의 고리**로 잇는 데 집중합니다.

```
업무 단위 원가  →  PR 단계 예측(실측으로 보정)  →  가드레일 설정 내보내기
       ↑                                                    │
       └────────────── 한국어 셀프서브 어드민 ───────────────┘
```

| 비교 대상                               | 그 도구의 초점                                                                 | Marginproof가 더하는 것                                                                                                                                             |
| --------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Langfuse** (LLM 관측)                 | trace·프롬프트·평가 중심의 관측과 디버깅. 모델·유저·세션·기능별 비용도 보여 줌 | 비용을 **구독 매출과 맞대** 유저별 원가 차감 마진·적자 상태를 판정. 원문을 저장하지 않는 **Zero-Payload** 수집. 예산 초과 시 가드레일 규칙과 설정 파일까지          |
| **CloudZero** (클라우드 비용·단위 경제) | 클라우드·SaaS·AI 지출을 고객·기능·팀에 배분하는 엔터프라이즈 단위 경제 플랫폼  | 여러 단계 호출을 **업무(trace) 1건**으로 묶은 원가와 누수 분해. 원가 변화를 **코드 리뷰 단계**에서 예측. CSV만 올려도 되는 **가입 없는 한국어 셀프서브**, 원화 기준 |
| **Infracost 같은 PR 원가 봇**           | Terraform 등 인프라 코드 변경의 월 클라우드 비용 차이를 PR 코멘트로            | 인프라가 아니라 **LLM 호출 코드**(프롬프트 길이·반복 호출·모델 교체·RAG top_k·캐시)를 읽고, 실측 trace 프로파일로 예측한 뒤 **배포 후 실측과 비교해 보정**          |

정리하면:

1. **업무 단위 원가** — 토큰 합계가 아니라 "자소서 첨삭 1건 ₩540"처럼 업무 1건의 원가와 새는 돈(재시도·실패·중단)을 봅니다.
2. **PR 실측 보정** — 같은 원가 함수로 PR의 영향을 예측하고, 머지 후 실측과의 오차를 보정 리포트로 남깁니다(가상 데모 데이터 기준 오차 중앙값 0.5%).
3. **가드레일 설정 내보내기** — 게이트웨이가 아니라서 요청을 가로채지 않습니다. 규칙은 LiteLLM 설정·웹훅으로 발급하고 집행은 고객 시스템이 합니다(자동 강등 기본 OFF).
4. **한국어 셀프서브** — 원화·한국어 화면, CP949 CSV 자동 감지, 가입 없이 CSV 드롭이나 로컬 실행으로 바로 시작합니다.

## 검증 결과

| 항목                 | 결과                                                                                               | 다시 재는 명령                                         |
| -------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| 단위·통합 테스트     | **232개 통과** (core 66 · DB 51 · SDK 22 · PR 봇 24 · 웹 API 69)                                   | `pnpm test`                                            |
| E2E                  | **17개 통과** — 데모 9 + 연동 가이드 1 + 내 데이터 흐름 7, SQLite·PostgreSQL 양쪽                  | `pnpm --filter @marginproof/web e2e`                   |
| CI                   | GitHub Actions에서 **Node 20·22 둘 다** lint·typecheck·test·build 통과                             | [`.github/workflows/ci.yml`](.github/workflows/ci.yml) |
| 월말 예측 백테스트   | `p10~p90` 구간 적중률 **`78~88%`**(정상적인 달), 10일째 평균 오차 `1.4~1.6%` — 가상 월 6종 × 200개 | `pnpm forecast:backtest`                               |
| Lighthouse(데스크톱) | 7개 화면 성능 **`97~99점`** · 접근성 100 · 권장사항 100 · 레이아웃 흔들림 0                        | [`docs/QUALITY.md`](docs/QUALITY.md) 3절               |
| 금액 정확도          | 데모 숫자를 골든 테스트가 **1원 단위로 고정**                                                      | `pnpm demo:report`                                     |

측정 방법, 점검 중 찾아서 고친 버그, 남은 한계는 [`docs/QUALITY.md`](docs/QUALITY.md)에 정리했습니다.

<details>
<summary><b>데모 시나리오 숫자</b> (2026-12-10 기준)</summary>

| KPI                                 | 값                                                                                          |
| ----------------------------------- | ------------------------------------------------------------------------------------------- |
| 이번 달 누적 비용                   | ₩4,837,508                                                                                  |
| 월말 예상 / 예산                    | ₩14,996,276 / ₩17,860,000 (예상 소진율 84.0%, 구간 `₩14,658,682~15,333,869`)                |
| 전사 평균 AI 원가 차감 마진(대고객) | 60.8%                                                                                       |
| 적자 유저                           | 18명 (강등 시 16명 흑자 전환, 판정 보류 463명 별도)                                         |
| 건당 원가                           | 챗봇 ₩38 · 자소서 ₩540 · 번역기 ₩15                                                         |
| 자소서 서비스                       | 마진 −12.4% · 예상 소진율 104.3% → Haiku 70% + 캐싱 22% 시 −58.4%, 마진 +53.3%, 품질 −2.8점 |
| PR 원가 봇(데모 6건)                | 경고 3 · 건당 원가 예측 오차 중앙값 0.5%                                                    |
| 사내 번역기 ROI                     | 수락률 89.0% · 그대로 사용 62.0%                                                            |

</details>

## 기술 스택과 구조

**Next.js 16**(App Router) · **React 19** · **TypeScript strict** · **Tailwind CSS v4** · **Recharts** · **Zod** · **SQLite** / **PostgreSQL** · **Vitest** · **Playwright** · **Biome** · pnpm 모노레포

```
apps/web            Next.js 어드민 + REST /api/v1/*
packages/core       ★ 원가·마진·예측·시뮬레이션·CSV 어댑터·가드레일 엔진·ROI (순수 TS — 원가 계산은 여기서만)
packages/db         SQLite·PostgreSQL 겸용 DB 계층 · 스키마 · 시드 · 조회 · 수집
packages/demo-data  가상 회사 "하루마켓" 생성기(seed 고정) · 샘플 CSV · 백테스트 시나리오
packages/ui         디자인 토큰·표·배지·숫자 포맷
packages/sdk        @marginproof/sdk — track()/record()/accept(), Zero-Payload, 실패해도 앱을 멈추지 않는 전송
packages/demo-proxy 가드레일 프록시 연동 시연(목 업스트림 기본, 실키 입력 시 실연동)
packages/pr-bot     PR 원가 봇: diff 파서·감지 규칙·예측·게이트·코멘트·GitHub App·CLI
```

<details>
<summary><b>개발 명령</b></summary>

| 명령                                                            | 하는 일                                                                                    |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `pnpm dev`                                                      | 데모 DB 확인(없으면 생성) → 개발 서버                                                      |
| `pnpm db:reset`                                                 | 데모 DB를 seed=42로 다시 생성(약 3초)                                                      |
| `pnpm test` · `pnpm coverage`                                   | 테스트 · 커버리지                                                                          |
| `pnpm typecheck` · `pnpm lint`                                  | TypeScript strict · Biome                                                                  |
| `pnpm --filter @marginproof/web e2e`                            | E2E(처음엔 `… exec playwright install chromium`)                                           |
| `pnpm sdk:pack`                                                 | SDK를 `dist/marginproof-sdk-0.1.0.tgz`로 묶기(npm 배포 전, 다른 앱에 `npm install`로 설치) |
| `pnpm screenshots`                                              | README용 스크린샷을 `docs/images/`에 생성(`pnpm dev` 실행 중)                              |
| `pnpm forecast:backtest` · `pnpm demo:report`                   | 예측 백테스트 · 데모 숫자 검산 문서 다시 생성                                              |
| `pnpm --filter @marginproof/pr-bot cli scan --base origin/main` | 내 브랜치의 PR 원가 영향을 터미널에서                                                      |
| `DATABASE_URL=… pnpm db:reset:pg`                               | PostgreSQL에 스키마와 데모 데이터                                                          |
| `pnpm build` · `pnpm start`                                     | 프로덕션 빌드 / 실행                                                                       |

</details>

## 가드레일 프록시 연동 시연 (목 업스트림)

LiteLLM 같은 게이트웨이가 요청 전에 물어보는 판단 API와, 요청 후 토큰 보고 API가 있습니다.

- `POST /api/v1/guardrails/check` — 유저 누적 기여마진이 마이너스면 자동 강등 모델을 돌려주거나(`mode=downgrade` 기본), `mode=block`이면 429 하드캡. `x-api-key`(설정 → API 키에서 발급)를 보내면 내 워크스페이스 데이터로, 없이 부르면 데모 데이터로 판단합니다.
- `POST /api/v1/guardrails/report` — 실제 토큰 사용량을 기존 수집 파이프라인으로 ingest. 키가 있으면 워크스페이스에 저장되고, 키가 없으면 공개 데모 배포에서만 방문자 세션 복사본에 저장됩니다(그 밖의 배포는 401).

```bash
pnpm dev   # 다른 터미널
pnpm --filter @marginproof/demo-proxy demo
# 실데이터 연동: MARGINPROOF_API_KEY=mp_live_… pnpm --filter @marginproof/demo-proxy demo
# 정상 유저 allow → 적자 유저 자동 강등 → 적자 유저 하드캡(429) 순서로 시연
```

**정직 표기:** 기본 시연은 목(mock) 업스트림 + 가상 데모 데이터입니다. 실제 OpenAI 연동이 아닙니다. `UPSTREAM_URL`과 `OPENAI_API_KEY`를 주면 같은 스크립트가 실제 업스트림으로 바뀝니다. Marginproof 자체는 트래픽을 중계하는 게이트웨이가 아니며, 집행은 LiteLLM 등 고객 시스템이 합니다.

## 보안 및 인증

공개 주소에 올릴 때는 환경 변수 `ADMIN_PASSWORD`를 설정하세요.

- **설정 시** — 설정 변경 API, 워크스페이스 API, 「내 데이터」 화면·읽기 API는 `/login`에서 관리자 비밀번호로 로그인해야 쓸 수 있습니다. 세션은 비밀번호를 담지 않는 서명 쿠키(HttpOnly·SameSite=Lax, 12시간)이며, 비밀번호를 바꾸면 기존 세션은 무효가 됩니다.
- **미설정 시** — 로컬 개발처럼 인증 없이 기존 동작을 유지합니다.
- **공개 데모** — 데모 화면·읽기 API와 저장 없는 계산(시뮬레이션·미리보기·CSV 즉시 분석)은 로그인 없이 열람할 수 있습니다. 수집 API 키와 GitHub 웹훅 서명은 관리자 인증과 별개로 동작합니다.

`docker compose`로 띄울 때는 저장소 루트 `.env` 파일(또는 셸 환경 변수)에 `ADMIN_PASSWORD`를 넣으면 컨테이너 안으로 전달됩니다.

### 수집·집행 경로 보호 4종

- **수집 멱등성** — SDK가 이벤트마다 `event_id`(UUID)를 붙이고, 서버는 `(tenant_id, event_id)` 원장(`ingest_event_keys`)에 처음 들어온 것만 집계합니다. 응답만 유실돼 같은 배치를 다시 보내도 원가가 두 번 잡히지 않고, 재전송은 `duplicates`로 세어 200으로 돌려줍니다.
- **웹훅 워크스페이스 고정** — 쿠키가 없는 GitHub 웹훅은 데모 DB로 폴백하지 않고 워크스페이스 DB에 고정합니다. 워크스페이스가 아직 없으면 코멘트를 달기 전에 503으로 멈춥니다.
- **CSRF 방어** — 쓰기 API는 `Origin`(없으면 `Referer`)이 같은 출처여야 하고, `Sec-Fetch-Site: cross-site`는 헤더가 없어도 막습니다. JSON 본문은 `application/json`만 받아 `text/plain` 단순 요청을 파싱 전에 415로 끊고, 업로드는 `multipart/form-data`만 받습니다. 수집 키·웹훅 서명을 쓰는 기계 연동은 출처 검사 대상이 아닙니다.
- **호출 제한** — 키 조회로 DB를 두드리기 전에 IP 선행 제한(분당 600)을 걸고, 그다음 키별 제한(분당 300)을 겁니다. `DATABASE_URL`(PostgreSQL)이 있으면 카운터를 DB에 두어 서버리스 인스턴스가 여러 개여도 한도를 공유하고(없으면 메모리), `x-forwarded-for`는 Vercel이거나 `MARGINPROOF_TRUST_PROXY=1`일 때만 믿습니다. 단가는 micro($0.000001/M) 정수로 보관해 `$0.0375/M` 같은 값의 반올림 손실을 없앴습니다.

### 공개 데모·로그인 보호

- **데모 세션** — 방문자 구분 쿠키는 서버가 HMAC으로 서명해 발급한 것만 유효합니다(서명이 틀리면 재발급). 서명 키는 관리자 비밀번호와 다른 값을 쓰고(`MARGINPROOF_DEMO_SESSION_SECRET`), 쿠키로 복사본을 양산하지 못하도록 새 복사본 생성은 **IP당 10분에 3개**까지로 제한하며, 인스턴스당 2시간 TTL·4개(가장 오래 안 쓴 것부터)로 정리합니다.
- **로그인 보호** — 12자 미만 비밀번호는 서버 로그로 경고하고, IP를 알 수 있으면 IP당 분당 10회로 제한합니다. IP를 알 수 없는 배포에서는 관리자를 잠그지 않도록 거부 대신 **실패가 쌓일수록 응답을 최대 5초까지 늦추고 동시 처리 시도를 3개**로 묶습니다.

## 지원 범위와 동작 방식

Marginproof는 단일 워크스페이스의 LLM 원가·마진 분석에 집중합니다.

- **라이브 데모 저장 방식** — Vercel 방법 A(읽기 전용 SQLite 동봉) 배포에서는 가드레일 규칙·ROI 가정값 저장과 post-call 보고가 방문자 세션별 임시 복사본에 반영됩니다. 다른 방문자에게는 보이지 않고, 2시간이 지나거나 서버리스 인스턴스가 바뀌면 원본 상태로 초기화됩니다. 영구 저장은 PostgreSQL(`DATABASE_URL`) 배포에서 동작합니다.
- **프록시 집행 방식** — Marginproof는 판단·보고 API와 가드레일 설정(`litellm-config.yaml`)을 발급하며, 실제 트래픽 차단·모델 전환은 고객사 프록시(LiteLLM 등)가 집행합니다.
- **프록시 연동 검증 범위** — 판단·보고 API는 목 업스트림 시연으로 검증했습니다. 실제 LiteLLM/OpenAI 트래픽으로의 실연동 검증은 아직 수행하지 않았습니다.
- **계정·워크스페이스 범위** — 관리자 비밀번호 하나로 운영하는 단일 워크스페이스입니다. 사용자별 계정·역할 구분, 멀티테넌시, 결제 연동은 지원 범위 밖입니다.

## 로드맵

- ✅ 원가 엔진·어드민 7개 화면·CSV 즉시 분석 / PR 원가 봇 / 가드레일·프론티어·ROI / PostgreSQL 지원 / 품질 점검
- ✅ 내 데이터 모드 — 오늘 기준 기간, 서비스·예산·구독 매출 등록, 발급형 API 키, CSV 저장·되돌리기, 단가표 수정·재계산, 연동 확인 패널, trace_id 없는 데이터에 「호출 기준」 표시
- ✅ 관리자 비밀번호 인증(`ADMIN_PASSWORD`) — 설정 변경·내 데이터 보호, 공개 데모 열람 유지
- ✅ 공개 데모 배포(Vercel — https://marginproof.vercel.app) — 데모 저장은 방문자별 임시 복사본, 2시간 뒤 초기화
- ✅ 수집·집행 경로 보호 — `event_id` 멱등성, 웹훅 워크스페이스 고정, CSRF 출처·Content-Type 검사, 선행 호출 제한·신뢰 IP 범위·단가 `micro` 정밀도, PostgreSQL 호출 제한 공유
- ✅ 공개 데모·로그인 보호 — 데모 세션 서명 쿠키(`ADMIN_PASSWORD` 미사용)·IP별 복사본 생성 제한·LRU 정리, 로그인 실패 지연·동시 요청 제한
- ✅ GitHub Actions CI — Node 20·22에서 lint·typecheck·test·build
- ⏸ 영구 DB(Supabase 서울 — [가이드](docs/DEPLOY.md)), GitHub App 실제 연결([가이드](docs/PR-BOT.md))
- 🔜 Shadow Eval 실행 워커(지금 품질 점수는 시드), 자동 강등 실제 집행 연동, 워크스페이스 여러 개

## 문서

[`docs/spec/00-plan-v1.0-ai-finops.md`](docs/spec/00-plan-v1.0-ai-finops.md) 기획서(문제 정의·지표·원가 모델·검증 기준) · [`docs/INTEGRATION.md`](docs/INTEGRATION.md) 연동·사용 가이드 · [`docs/MY-DATA.md`](docs/MY-DATA.md) 내 데이터로 쓰기 · [`docs/QUALITY.md`](docs/QUALITY.md) 품질 점검 · [`docs/PR-BOT.md`](docs/PR-BOT.md) PR 원가 봇 · [`docs/DEPLOY.md`](docs/DEPLOY.md) 배포 · [`docs/spec/07-demo-data.md`](docs/spec/07-demo-data.md) 데모 숫자 검산 · [`docs/spec/08-forecast-backtest.md`](docs/spec/08-forecast-backtest.md) 예측 백테스트 · [`packages/sdk/README.md`](packages/sdk/README.md) SDK · [`docs/images/README.md`](docs/images/README.md) 이미지 넣는 법

## 라이선스

MIT License — [LICENSE](LICENSE)

## 피드백

직접 띄워 보시고 막히는 곳이 있거나, 있으면 좋을 기능이 떠오르면 [Issues](https://github.com/paul9172-star/marginproof/issues)에 남겨 주세요. 도움이 되셨다면 **⭐ Star** 하나가 다음 화면을 준비하는 데 큰 힘이 됩니다.
