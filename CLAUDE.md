# Marginproof — 개발 에이전트 작업 규칙

- 스펙: `docs/spec/00-plan-v1.0-ai-finops.md`(기획서 원본), 숫자는 `docs/spec/07-demo-data.md`가 진실(자동 생성).
- 숫자 규칙: 금액은 정수(마이크로 USD / 원). 부동소수 금액 계산 금지. 반올림은 half-up.
- **`packages/core` 밖에서 원가를 계산하지 않는다.** 화면·API·시뮬·PR 봇이 같은 함수를 쓴다.
- 화면은 `packages/ui` 컴포넌트 조합. 인라인 스타일은 진행 바 너비 같은 동적 값에만.
- 데모 숫자는 `packages/demo-data`에서만 생성. 화면·API에 하드코딩 금지.
- 데모 숫자가 바뀌면: `pnpm db:reset && pnpm demo:report` → `packages/db/test/golden.ts` 갱신 → PR에 이유를 쓴다.
- DB 코드는 `Sql` 인터페이스(`packages/db/src/sql.ts`)로만 쓴다. 모든 조회는 async. SQL은 SQLite·PostgreSQL 공통 문법만(조건 합계는 `SUM(CASE …)`, camelCase 별칭은 큰따옴표, 자리표시자는 `?`). 바꾸면 `TEST_DATABASE_URL=… pnpm --filter @marginproof/db test`로 PG도 확인.
- Zero-Payload는 협상 대상이 아니다. 수집 스키마(`packages/core/src/schema.ts`)에 원문 필드를 추가하지 않는다.
- 완료 조건: `pnpm typecheck && pnpm lint && pnpm test` 초록. 화면을 바꿨다면 `pnpm --filter @marginproof/web e2e`.
- 패키지: core(계산) · db(조회·시드) · demo-data · ui · sdk(@marginproof/sdk) · pr-bot(PR 원가 감시). PR 봇 예측도 core 원가 함수만 쓴다.
- 남은 계정·결정 작업은 `docs/NEXT-STEPS.md`.
- 막히면 기획서 §10.D(열린 질문)를 먼저 보고, 없으면 예종님께 묻는다.
- 데모(테넌트 `demo-harumarket`, seed 고정)와 내 워크스페이스(테넌트 `workspace`)는 같은 조회 코드를 쓴다. 어느 쪽인지는 연결 핸들에 붙은 테넌트(`withTenant`)로 `getCtx`가 판단한다. 로컬 SQLite는 파일도 분리(`.data/workspace.db`) — `pnpm db:reset`이 내 데이터를 지우지 않게. 화면 모드는 쿠키 `mp_ws`(`lib/data.ts`).
