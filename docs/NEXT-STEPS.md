# 남은 일 — 예종님 계정이 필요한 것

정해 주신 것(2026-12-10):

- DB: **Supabase, 서울 리전(ap-northeast-2)** → PostgreSQL 지원 코드 완료. SQLite와 같은 골든 테스트·e2e 통과
- 주소: 도메인 없이 **`marginproof.vercel.app`**, npm 이름 **`marginproof`** 사용 가능(확인 시점 미등록)
- LLM API 키: **지금은 없음** — 데모 데이터로 충분. 실고객 붙일 때 추가

로컬에서 할 수 있는 작업은 끝났습니다. 아래를 위에서부터 하면 배포까지 됩니다.

## 0. Mac에서 한 번 확인 (5분)

```bash
cd marginproof   # 저장소 폴더
pnpm install                  # pg 패키지가 새로 들어옴
pnpm db:reset                 # DB 구조가 바뀌어서 필요(services.sort_order)
pnpm test                     # 185개 통과해야 함
pnpm --filter @marginproof/web e2e                                 # 9개
pnpm dev
```

## 1. GitHub 업로드 — 계정 (2분)

`docs/DEPLOY.md` 1). `git init` → `gh repo create marginproof --private --source . --push`

## 2. Supabase 프로젝트 — 계정 (5분)

`docs/DEPLOY.md` 2)~3). 서울 리전으로 만들고, Mac에서 한 줄:

```bash
DATABASE_URL='<Session pooler 5432 주소>' pnpm db:reset:pg
```

## 3. Vercel 배포 — 계정 (5분)

`docs/DEPLOY.md` 4). Root Directory `apps/web`, 환경 변수 `DATABASE_URL`=**Transaction pooler 6543 주소**. 나머지 설정은 `apps/web/vercel.json`에 들어 있습니다.

## 4. GitHub App 등록 — 계정 (10분)

`docs/PR-BOT.md` 「GitHub에 연결하기」. 3번의 배포 주소가 필요합니다. Webhook URL = `https://marginproof.vercel.app/api/v1/github/webhook`.

## 5. 나중에 결정할 것

| #   | 질문                    | 제 추천                                                                                                                                              |
| --- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-1 | npm 배포 이름           | SDK는 `marginproof`(확인됨). `@marginproof/*` 범위 이름을 쓰려면 npm 조직 `marginproof`를 만들어야 함 — 조직 이름 사용 가능 여부는 로그인해야 확인됨 |
| D-3 | 가격(기획서 §10.D Q4)   | 무료 + 팀 ₩190,000/월                                                                                                                                |
| D-4 | 첫 고객(Q5)             | 지인 SaaS 1곳 실데이터                                                                                                                               |
| D-5 | Shadow Eval 실측        | 실고객 때 OpenAI·Anthropic 키 추가(Vercel 환경 변수 `OPENAI_API_KEY`·`ANTHROPIC_API_KEY`)                                                            |
| D-6 | 운영 ingest API 키 방식 | 테넌트별 argon2id 해시 키(기획서 설계대로)                                                                                                           |

## 배포 전에 권하는 것(계정 없이 제가 할 수 있음)

- **관리 화면 쓰기 보호**: 지금은 로그인이 없어 공개 주소를 아는 누구나 규칙을 바꿀 수 있습니다. 공개 데모는 읽기 전용 + 관리자 토큰이 있을 때만 저장.
- ~~**운영 ingest 키**~~ → 완료: 설정 → API 키에서 발급(해시 저장, 폐기 가능). 개발용 고정 키는 `MARGINPROOF_INGEST_KEY`를 설정했을 때만.
- ~~**호출 횟수 제한 공유 저장소**~~ → 완료: PostgreSQL 배포에서는 DB 카운터(`rate_limits`)로 인스턴스 사이 한도를 공유합니다. 새 서비스(Upstash 등)는 추가하지 않았습니다.

## 제가 이어서 할 수 있는 것(계정 없이)

- Shadow Eval 워커 골격(키 없이 가짜 judge로 테스트까지)
- 월 파티션 자동 생성 + 집계 크론 라우트(`/api/cron/*`, `CRON_SECRET`)
- 데모 날짜를 "오늘 기준"으로 옮기는 옵션
- 일일 다이제스트 메일 템플릿(발송은 메일 계정 필요)
