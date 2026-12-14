# 배포 가이드

정한 것: **Vercel(`marginproof.vercel.app`, 함수 리전 서울 `icn1`) + Supabase PostgreSQL(서울 `ap-northeast-2`)**.

DB는 두 가지 방식 중 하나로 돌아갑니다. 코드는 같고 `DATABASE_URL` 유무만 다릅니다.

| 방식                | 언제                                   | 저장 기능(규칙 저장·PR 이력·ingest·수락 이벤트) |
| ------------------- | -------------------------------------- | ----------------------------------------------- |
| A. SQLite 파일 동봉 | DB 없이 데모만 먼저 띄울 때            | △ (방문자별 임시 복사본, 2시간 뒤 초기화)       |
| B. Supabase(서울)   | 정식 배포 — **권장, 이번에 정한 방식** | ✓                                               |

> ⚠️ 로컬에서 PostgreSQL 16으로 골든 테스트 25개와 e2e 9개를 모두 통과시켰지만, 실제 Supabase·Vercel 계정으로 배포해 보지는 않았습니다. 첫 배포 때 맨 아래 "확인 포인트"를 꼭 점검하세요.

## 1) GitHub에 올리기

```bash
cd marginproof   # 저장소 폴더
git init && git add . && git commit -m "Marginproof 1~3단계"
gh repo create marginproof --private --source . --push
```

`.data/`·`.env*`·`node_modules`·`.next`는 `.gitignore`에 있어 올라가지 않습니다.

## 2) Supabase 프로젝트 만들기 (서울)

1. supabase.com → New project
   - Name: `marginproof` · Region: **Northeast Asia (Seoul) — ap-northeast-2**
   - Database password: 강한 비밀번호(비밀번호 관리자에 저장)
2. 프로젝트 화면 상단 **Connect** → 연결 문자열 두 개를 복사합니다.

| 용도                        | 고를 것                | 포트   | 생김새                                                                                      |
| --------------------------- | ---------------------- | ------ | ------------------------------------------------------------------------------------------- |
| Mac에서 시드(최초 1회)      | **Session pooler**     | `5432` | `postgresql://postgres.<ref>:<비번>@aws-0-ap-northeast-2.pooler.supabase.com:5432/postgres` |
| Vercel 함수(서버리스, 상시) | **Transaction pooler** | `6543` | `postgresql://postgres.<ref>:<비번>@aws-0-ap-northeast-2.pooler.supabase.com:6543/postgres` |

- "Direct connection"(`db.<ref>.supabase.co`)은 IPv6 전용이라 집·사무실 네트워크에서 안 붙을 수 있어 쓰지 않습니다.
- Transaction pooler는 named prepared statement를 지원하지 않지만, 우리 코드는 이름 없는 파라미터 쿼리만 써서 문제없습니다.
- 비밀번호에 `@ : / ? #`가 있으면 URL 인코딩이 필요합니다(예: `@` → `%40`). 영문·숫자로 만들면 편합니다.
- SSL은 자동(로컬호스트가 아니면 `ssl` 켬)입니다.

## 3) 스키마 만들고 데모 데이터 채우기 (Mac에서 1회, 약 1분)

```bash
DATABASE_URL='postgresql://postgres.<ref>:<비번>@aws-0-ap-northeast-2.pooler.supabase.com:5432/postgres' pnpm db:reset:pg
DATABASE_URL='…같은 주소…' pnpm demo:report     # 숫자 확인: 누적 ₩4,837,508 · 월말 ₩14,996,276
```

- `db:reset:pg`는 Marginproof 테이블을 **지우고** 다시 만듭니다(`packages/db/sql/pg/001_init.sql`). 실수 방지를 위해 일반 `pnpm db:reset`은 `DATABASE_URL`이 있으면 거부합니다.
- `traces`·`llm_calls`는 월 파티션(2026-11·12, 2027-01 + DEFAULT)으로 만들어집니다.
- Supabase 대시보드 Table Editor에서 `traces` 약 10.4만 행이 보이면 성공입니다.
- 보안: Supabase는 public 스키마 테이블을 REST(anon 키)로도 노출할 수 있습니다. 우리는 REST를 쓰지 않으니 대시보드에 "RLS disabled" 경고가 뜨면 **Authentication → Policies에서 각 테이블 RLS를 켜고 정책은 만들지 않으면** 됩니다(서버의 `postgres` 사용자는 RLS 영향 없음). 또는 Settings → API → Exposed schemas에서 `public`을 빼세요.

## 4) Vercel 프로젝트 설정

vercel.com → Add New → Project → GitHub `marginproof` 가져오기.

| 항목             | 값                                                                                        |
| ---------------- | ----------------------------------------------------------------------------------------- |
| Project Name     | `marginproof` → 주소가 `marginproof.vercel.app`                                           |
| Framework Preset | Next.js                                                                                   |
| Root Directory   | **`apps/web`**                                                                            |
| Install / Build  | 비워 두기 — `apps/web/vercel.json`에 들어 있음(`cd ../.. && pnpm install` / `pnpm build`) |
| Node.js Version  | 22.x (Settings → General)                                                                 |
| 함수 리전        | `icn1`(서울) — `vercel.json`의 `regions`. DB와 같은 도시라 쿼리 왕복이 짧음               |

**Environment Variables** (Production·Preview 모두):

| 이름                    | 값                                     |
| ----------------------- | -------------------------------------- |
| `DATABASE_URL`          | 2)의 **Transaction pooler(6543)** 주소 |
| `MARGINPROOF_PG_POOL`   | `3` (함수 1개당 연결 수. 생략 시 5)    |
| `NEXT_PUBLIC_DEMO_MODE` | `true`                                 |

- `pnpm build`는 `DATABASE_URL`이 있으면 **DB를 건드리지 않습니다**(`packages/db/src/scripts/build-db.ts`). 배포할 때마다 데이터가 지워지는 일은 없습니다.
- `marginproof.vercel.app`이 이미 다른 사람 것이면 Vercel이 `marginproof-<무작위>.vercel.app`을 줍니다. Settings → Domains에서 원하는 `*.vercel.app`으로 바꿀 수 있습니다(빈 이름일 때만).

## 5) 확인 포인트 (첫 배포 직후)

1. `https://marginproof.vercel.app/overview` 누적 비용이 **₩4,837,508**인가.
   - 500 에러 → Vercel 함수 로그 확인. `password authentication failed`면 비번/URL 인코딩, `ENOTFOUND`면 호스트 오타, `relation … does not exist`면 3) 시드를 안 한 것.
2. `/budget`에서 임계치를 바꾸고 **저장** → 새로고침해도 남아 있는가(쓰기 동작 확인).
3. `/api/v1/guardrails/events`가 JSON을 주는가.
4. 첫 요청이 느리면(콜드 스타트 1~2초) 정상. 계속 느리면 함수 리전이 `icn1`인지(Deployments → Functions) 확인.
5. Supabase 무료 플랜은 7일간 요청이 없으면 프로젝트가 일시 정지됩니다. 대시보드에서 Restore 하면 데이터는 그대로입니다.

## 내 워크스페이스(실데이터)

배포 환경에서는 「내 데이터」가 `DATABASE_URL`(PostgreSQL)이 있을 때만 동작합니다 — 데모와 같은 DB에 테넌트 `workspace`로 저장됩니다. 공개 주소에서는 환경 변수 `ADMIN_PASSWORD`를 설정하세요. 설정하면 설정 변경과 「내 데이터」 화면·API는 `/login` 로그인이 필요하고, 공개 데모 열람은 그대로 가능합니다. 설정하지 않으면 인증 없이 동작하므로 내부망이나 로컬에서만 쓰세요. 비밀번호는 12자 이상을 권장합니다(짧으면 서버 로그에 경고). 로그인 시도는 IP를 알 수 있으면(Vercel 또는 `MARGINPROOF_TRUST_PROXY=1`) IP당 분당 10회로 제한합니다(PostgreSQL이 있으면 인스턴스 사이 공유). IP를 알 수 없는 배포에서는 모든 요청자가 한 묶음이라, 잠금 대신 실패가 쌓일수록 응답을 최대 5초까지 늦추고 동시에 처리하는 시도를 3개로 제한합니다 — 공격자가 관리자를 잠그지 못하게 하면서 추측 속도를 분당 수십 회로 묶기 위해서입니다. Docker를 프록시 뒤에 둘 때는 `MARGINPROOF_TRUST_PROXY=1`을 켜세요. 자세한 사용법: [`MY-DATA.md`](MY-DATA.md)

## A안 — DB 없이 SQLite 동봉(데모 임시 복사본) · 배포 직전 상태

`DATABASE_URL`을 넣지 않으면 빌드가 데모 SQLite 파일(약 92MB, 2026-12-14 로컬 빌드 실측)을 만들어 함수에 함께 싣고(`apps/web/next.config.ts`의 `outputFileTracingIncludes`), Vercel에서는 읽기 전용으로 엽니다(`VERCEL` 환경변수 감지). 화면·판단 API(`/api/v1/guardrails/check`)가 동작하고, 저장·post-call 보고는 방문자 세션 쿠키(`mp_demo`)별 임시 복사본(`/tmp`)에만 반영됩니다 — 첫 쓰기 때 원본을 복사하고, 2시간 TTL·인스턴스당 최대 4개(가장 오래 안 쓴 것부터)로 정리하며, 서버리스 인스턴스가 바뀌면 초기화될 수 있습니다. 쿠키는 서버가 HMAC 서명해 발급한 것만 유효하고(서명이 틀리면 재발급), 새 복사본 생성은 IP당 10분에 3개까지만 허용합니다 — 넘으면 공유 읽기 전용 데모로 응답하고 잠시 후 다시 시도하라는 안내를 보냅니다. 서명 키는 `MARGINPROOF_DEMO_SESSION_SECRET`(없으면 프로세스마다 임의 값)입니다. 관리자 비밀번호와 다른 값을 쓰세요 — 쿠키는 누구에게나 발급되므로 비밀번호로 서명하면 쿠키로 비밀번호를 추측할 수 있습니다. 끄려면 `MARGINPROOF_DEMO_OVERLAY=0`(기존 읽기 전용 동작). 로컬에서 `VERCEL=1`로 읽기 전용 동작(overview 200, check 429, report persisted:false)까지 확인했고, **실제 Vercel 배포는 아직 하지 않았습니다.**

사용자가 Vercel에서 해야 할 정확한 단계:

1. vercel.com 로그인(GitHub 계정 연동) → Add New → Project → `paul9172-star/marginproof` Import
2. Project Name: `marginproof`(주소 `marginproof.vercel.app` — 이미 사용 중이면 다른 이름이 부여됨)
3. Framework Preset: Next.js / Root Directory: **`apps/web`** (Install·Build 명령은 `apps/web/vercel.json`이 처리하므로 비워 둠)
4. Environment Variables: `NEXT_PUBLIC_DEMO_MODE=true`만 추가. **`DATABASE_URL`은 넣지 않음**(넣으면 B안으로 전환됨)
5. Deploy → 완료 후 `https://<프로젝트>.vercel.app/overview`에서 누적 비용 ₩4,837,508 확인
6. 안 열리면 Deployments → Functions 로그 확인. 특히 함수 번들 크기 제한(데모 DB 약 92MB 동봉 — Vercel 함수 크기 한도에 걸리면 B안 Supabase로 전환)

배포가 끝나면 README 상단의 "라이브 데모는 아직 배포 전" 문구를 실제 링크로 바꾸세요.

## 아무 Node 서버(Railway·Fly.io·사내 VM)

```bash
pnpm install --frozen-lockfile
pnpm build          # SQLite면 데모 DB 생성, DATABASE_URL이면 DB 그대로
pnpm start          # 3000 포트
```

## 나중에 할 것

- 월 파티션: 2027-02부터는 DEFAULT 파티션에 들어갑니다(동작에는 문제 없음). 실데이터가 쌓이면 월초 크론으로 다음 달 파티션을 만듭니다.
- 집계(`rebuildRollups`)는 실고객 수집이 시작되면 Vercel Cron(시간당)으로 돌립니다.

## 환경 변수

| 이름                       | 기본값                               | 설명                                                                     |
| -------------------------- | ------------------------------------ | ------------------------------------------------------------------------ |
| `DATABASE_URL`             | (없음 → SQLite)                      | PostgreSQL 연결 문자열. 있으면 PG 사용                                   |
| `MARGINPROOF_PG_POOL`      | `5`                                  | 프로세스(함수)당 PG 연결 수                                              |
| `MARGINPROOF_DB_PATH`      | `<저장소 루트>/.data/marginproof.db` | SQLite 파일 위치                                                         |
| `MARGINPROOF_DB_READONLY`  | (Vercel이면 자동 1)                  | SQLite를 읽기 전용으로 열기(PG에는 영향 없음)                            |
| `MARGINPROOF_DEMO_OVERLAY` | (읽기 전용 SQLite면 자동 켬)         | 데모 방문자별 임시 복사본 저장. `0`이면 끔, `1`이면 로컬에서도 켬        |
| `ADMIN_PASSWORD`           | (없음 → 인증 꺼짐)                   | 관리자 비밀번호. 설정하면 설정 변경·내 데이터는 로그인 필요              |
| `MARGINPROOF_INGEST_KEY`   | (없음)                               | 개발·시험용 고정 수집 키(sandbox). 운영 키는 설정 → API 키               |
| `MARGINPROOF_TRUST_PROXY`  | (Vercel이면 자동 신뢰)               | `1`이면 x-forwarded-for를 호출 제한 IP로 신뢰. 신뢰 프록시 뒤에서만 켜기 |
| `GITHUB_APP_ID` 외 2개     | (없음 → 웹훅 501)                    | PR 봇. [`PR-BOT.md`](PR-BOT.md)                                          |
| `USD_KRW`                  | 1380                                 | 문서용. 데모 환율은 시드의 `fx_rates`가 기준                             |
