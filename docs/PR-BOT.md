# PR 원가 감시 봇 — 구조와 연결 방법

PR diff에서 모델·프롬프트·반복·입력 형태 변경을 찾아, **운영 실측 trace 프로파일**로 건당 원가 변화를 계산하고 PR에 코멘트 1개(sticky)와 check run을 남깁니다. 원가 계산은 대시보드와 같은 `packages/core` 함수를 씁니다.

## 지금 상태

| 항목                                                         | 상태                                         |
| ------------------------------------------------------------ | -------------------------------------------- |
| diff 파서·감지 규칙 11종·토크나이저·예측·게이트·코멘트       | ✅ 구현 + 테스트(`packages/pr-bot/test`)     |
| CLI(`scan` / `explain` / `init`)                             | ✅ 로컬에서 바로 사용                        |
| GitHub App 핸들러(서명 검증·App JWT·sticky 코멘트·check run) | ✅ 구현 + 가짜 GitHub로 테스트               |
| 웹훅 엔드포인트 `POST /api/v1/github/webhook`                | ✅ 구현(환경 변수 없으면 501)                |
| **실제 GitHub App 등록·설치·Webhook 연결**                   | ⏳ 계정 작업 — 아래 절차                     |
| 배포 후 7일 실측 자동 수집(보정 리포트)                      | ⏳ 운영 DB(PG) 연결 후. 데모는 시연용 가상값 |

## 로컬에서 써 보기 (계정 불필요)

```bash
# 대상 저장소 루트에서
pnpm --filter @marginproof/pr-bot cli init                     # .marginproof.yml 생성
pnpm --filter @marginproof/pr-bot cli scan --base origin/main   # 현재 브랜치의 원가 영향(코멘트 미리보기)
pnpm --filter @marginproof/pr-bot cli scan --json --api http://localhost:3000   # 실측 프로파일로 보정, JSON
pnpm --filter @marginproof/pr-bot cli explain --file src/prompts/refund.ts
```

`marginproof-pr` 실행 파일(`packages/pr-bot/bin`)도 같은 명령을 받습니다. 종료 코드: 0 통과·경고, 1 차단, 2 설정 오류 — CI에서 `gate: block`이면 실패로 막을 수 있습니다.

웹에서도 `/pr` 화면의 「diff로 바로 분석해 보기」에 diff를 붙여 넣으면 같은 결과가 나옵니다.

## 감지 규칙

| 규칙                | 감지                                                   | 원가 영향                                          | 신뢰도 |
| ------------------- | ------------------------------------------------------ | -------------------------------------------------- | ------ |
| `model_change`      | 모델명 문자열 교체                                     | 교체된 호출 지점 수 ÷ 업무당 호출 수만큼 단가 교체 | 0.9    |
| `prompt_size`       | 프롬프트 파일(`**/prompts/**`, `*.prompt`) diff 토큰화 | 입력 토큰                                          | 0.9    |
| `prompt_size`(코드) | 코드 안 산문성 문자열·템플릿 리터럴                    | 입력 토큰                                          | 0.65   |
| `max_tokens`        | 출력 상한 숫자 변경                                    | 평균 출력이 새 상한보다 크면 상한으로              | 0.6    |
| `loop_call`         | 반복문 안 LLM 호출 추가                                | 호출 +N(기본 3회 가정)                             | 0.5    |
| `call_site`         | LLM 호출 지점 증감                                     | 업무당 호출 수                                     | 0.55   |
| `retry_config`      | maxRetries 변경                                        | 기대 재시도 호출 수                                | 0.7    |
| `n_choices`         | `n:` 파라미터                                          | 출력 토큰 배수                                     | 0.8    |
| `image_input`       | image_url·input_file 등 추가                           | 개당 1,000 토큰 가정                               | 0.55   |
| `cache_flag`        | cache_control·prompt_cache_key 추가/제거               | 캐시 읽기 비율                                     | 0.6    |
| `rag_top_k`         | top_k 변경                                             | 청크당 400 토큰 가정                               | 0.6    |
| `resend_history`    | 대화 배열 전체 재전송                                  | 정보만(금액 미반영)                                | 0.4    |

토크나이저: OpenAI 계열 `o200k_base`, Anthropic은 공개 토크나이저가 없어 `cl100k_base × 1.10`(보수 계수) — 코멘트에 이 사실을 적습니다.

게이트: 기본 **warn-only**. `+20%` 또는 월 영향 ₩100,000 이상 경고, `+50%`·건당 +₩100·업무당 호출 +3 이상 차단 조건(gate: block일 때만 실제 차단). 신뢰도 70% 미만이면 항상 경고만. `cost-override` 라벨이나 커밋 메시지 `[cost-ok]`로 통과.

한계(코멘트 하단에 항상 표시): 프롬프트를 실행하지 않는 정적 추정, 동적 프롬프트(DB·CMS)는 못 잡음, 프레임워크 추상화 뒤 모델 지정은 문자열로만 추적, list price 기준.

## GitHub에 연결하기 — 예종님 계정이 필요한 작업

1. **배포 URL 확보** — 웹훅을 받을 공개 주소가 필요합니다(Vercel 배포 후 `https://<도메인>/api/v1/github/webhook`). 로컬로 시험하려면 `smee.io` 같은 프록시를 써도 됩니다.
2. **GitHub App 만들기** — GitHub → Settings → Developer settings → GitHub Apps → New GitHub App
   - Webhook URL: 위 주소 / Webhook secret: 임의의 긴 문자열
   - Repository permissions: **Pull requests: Read & write**, **Checks: Read & write**, **Contents: Read-only**, Metadata: Read-only
   - Subscribe to events: **Pull request**
3. **Private key 생성**(.pem 다운로드)과 **App ID** 확인
4. **환경 변수**(Vercel 프로젝트 설정)

   ```
   GITHUB_APP_ID=123456
   GITHUB_PRIVATE_KEY="-----BEGIN RSA PRIVATE KEY-----\n...\n-----END RSA PRIVATE KEY-----"
   GITHUB_WEBHOOK_SECRET=...
   MARGINPROOF_PUBLIC_URL=https://<도메인>        # 코멘트의 대시보드 링크(선택)
   ```
5. **워크스페이스 준비** — 웹훅은 쿠키가 없어 화면 모드를 알 수 없으므로 내 워크스페이스로 고정됩니다. 먼저 「내 데이터로 시작」으로 워크스페이스를 만들어 두세요(없으면 데모 DB에 쓰지 않고 503). 배포 환경에서는 `DATABASE_URL`(PostgreSQL)이 필요합니다.
6. **테스트 저장소에 App 설치** → 저장소 루트에 `.marginproof.yml`(`service:` 슬러그) 커밋 → 프롬프트를 바꾼 PR을 열어 코멘트·체크 확인
7. 처음 4주는 `gate: warn`으로 오탐 로그만 모으고, 예측 vs 배포 후 실측 오차(목표 중앙값 ≤15%)를 본 뒤 `block`을 켭니다.

> 배포 데모(읽기 전용 SQLite)에서는 PR 체크 결과를 DB에 저장할 수 없습니다. 실제 PR 이력을 쌓으려면 PostgreSQL 연결이 먼저 필요합니다(`docs/DEPLOY.md` C절).
