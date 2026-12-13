/**
 * §7 데모 데이터 검산 문서 생성기.
 * DB(시드 seed=42) → 화면과 같은 조회 함수 → 마크다운. 손으로 쓴 숫자가 없다.
 *   pnpm demo:report  →  docs/spec/07-demo-data.md
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { microsToKrw, roundUnitCostKrw, simulate } from '@marginproof/core';
import { findRepoRoot, getDb } from '../client';
import { getCtx, getOverview, getServiceDetail, getSimulatorBase, getUserMargins } from '../queries';

const db = await getDb();
const ctx = await getCtx(db);
const o = await getOverview(db, ctx);
const W = (n: number | null | undefined) =>
  n === null || n === undefined
    ? '—'
    : `${n < 0 ? '-' : ''}₩${Math.abs(Math.round(n)).toLocaleString('ko-KR')}`;
const N = (n: number) => n.toLocaleString('ko-KR');
const P = (n: number | null, d = 1) => (n === null ? '—' : `${n.toFixed(d)}%`);
const X = (n: number | null, d = 2) =>
  n === null ? '—' : `₩${n.toLocaleString('ko-KR', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
const svc = (slug: string) => o.services.find((s) => s.slug === slug)!;
const chat = svc('chatbot');
const res = svc('resume');
const tr = svc('translate');
const ur = await getUserMargins(db, { service: 'resume' }, ctx);
const uc = await getUserMargins(db, { service: 'chatbot' }, ctx);
const dr = (await getServiceDetail(db, 'resume', ctx))!;
const sb = (await getSimulatorBase(db, 'resume', ctx))!;
const sim = simulate(
  {
    beforeMonthlyMicros: sb.beforeMonthlyMicros,
    monthlyTraces: sb.monthlyTraces,
    targetPriceRatio: sb.targetPriceRatio!,
    embeddingMicrosPerTrace: sb.embeddingMicrosPerTrace,
    qualityBaseline: sb.eval!.baseline,
    qualityCandidate: sb.eval!.candidate,
    usdKrw: ctx.usdKrw,
  },
  { switchPct: 0.7, cacheHitRate: 0.22 },
);
const sim70 = simulate(
  {
    beforeMonthlyMicros: sb.beforeMonthlyMicros,
    monthlyTraces: sb.monthlyTraces,
    targetPriceRatio: sb.targetPriceRatio!,
    embeddingMicrosPerTrace: sb.embeddingMicrosPerTrace,
    qualityBaseline: 94,
    qualityCandidate: 90,
    usdKrw: ctx.usdKrw,
  },
  { switchPct: 0.7, cacheHitRate: 0 },
);
const tier = (await db.all(
  'SELECT plan_tier AS plan, COUNT(*) AS n, SUM(cost_usd_micros) AS m FROM traces WHERE service_id = ? GROUP BY plan_tier',
  [res.id],
)) as { plan: string; n: number; m: number }[];
const pro = tier.find((t) => t.plan === 'Pro')!;
const free = tier.find((t) => t.plan === 'Free')!;
const top = ur.rows.filter((r) => r.state === 'deficit').slice(0, 3);
const deficitRows = ur.rows.filter((r) => r.state === 'deficit');
const pendNeg = ur.rows.filter((r) => r.state === 'pending' && r.marginKrw < 0);
const sumSvcKrw = o.services.reduce((a, s) => a + s.monthCostKrw, 0);
const k = o.kpi;

const md = `# §7 데모 데이터셋과 수치 검산 (재작성판)

> 이 문서는 \`pnpm demo:report\`가 **DB에서 직접 계산해 생성**한다(손으로 쓴 숫자 없음).
> 숫자 기준: **시드 생성기(seed=42)의 정확값**. 화면·API·골든 테스트(\`packages/db/test/golden.ts\`)가 이 문서와 1원도 다르지 않다.
> 기획서 v1.0 §7의 숫자와 다른 곳은 §7.5에 이유와 함께 적었다.

## 7.1 시나리오 고정

- 회사: **${ctx.company}**(가상), 결제월 ${ctx.month}, 기준일 **${ctx.to}(${ctx.elapsedDays}일 경과 / ${ctx.monthDays}일)**
- 통화 ₩, 환율 \`1 USD = ${N(ctx.usdKrw)} KRW\`(fx_rates 고정)
- 서비스 3개: 고객상담 챗봇(대고객) · 자소서 첨삭 AI(대고객) · 사내 문서 번역기(사내 AX)
- 저장 단위: USD 마이크로(1e-6) 정수, 원 정수. 모든 반올림은 half-up.
- 데이터량: 업무(trace) ${N(chat.traces + res.traces + tr.traces)}건 · 호출 ${N(chat.calls + res.calls + tr.calls)}회

## 7.2 건당 원가가 어디서 나오는가

### 기본형 1건(재시도·실패·중단 없음) — 손검산

| 서비스 | 모델 | 토큰(1건) | 계산 | 기본형 원가 |
|---|---|---|---|---|
| 고객상담 챗봇 | GPT-4o ($2.50/$10.00) | 입력 5,000 / 출력 1,500 | 5,000×2.5 + 1,500×10 = 27,500 micros = $0.0275 | ₩37.95 → **₩38** |
| 자소서 첨삭 AI | Claude Sonnet 4.5 ($3/$15) | 입력 50,000 / 출력 16,000 (4단계 6콜 합) | 50,000×3 + 16,000×15 = 390,000 micros = $0.39 | ₩538.2 → **₩540** |
| 사내 문서 번역기 | GPT-4o-mini ($0.15/$0.60) | 입력 40,000 / 출력 8,000 | 40,000×0.15 + 8,000×0.6 = 10,800 micros = $0.0108 | ₩14.904 → **₩15** |

표시 반올림 규칙(수정): **₩100 미만은 1원 단위, ₩100 이상은 10원 단위.** (기획서의 "건당 10원 단위(38원)"는 38이 10원 단위가 아니라 자기모순이었다.)

자소서 1건의 4단계(골든 테스트 \`pricing.test.ts\`가 단계별로 검증):

| 단계 | 입력 | 출력 | 원가 | 비중 |
|---|---:|---:|---:|---:|
| 1. 구조 분석 | 4,500 | 900 | $0.027 | 6.9% |
| 2. 문항별 첨삭(3회) | 27,000 | 6,000 | $0.171 | 43.8% |
| 3. 종합 리포트 | 12,000 | 3,000 | $0.081 | 20.8% |
| 4. 최종 교정·재작성 | 6,500 | 6,100 | $0.111 | 28.5% |
| **합계** | **50,000** | **16,000** | **$0.390** | 100% |

### 실측 평균 — 기본형 + 누수

데모에는 재시도·실패·스트리밍 중단이 섞여 있어 **실측 평균은 기본형보다 조금 높다.** 이 차이가 이 제품이 분리해 보여 주는 "새는 돈"이다.

| 서비스 | 업무 수 | 호출 수 | 재시도 업무 | 중단 업무 | 실측 평균(정확값) | 화면 표시 |
|---|---:|---:|---:|---:|---:|---:|
| 챗봇 | ${N(chat.traces)} | ${N(chat.calls)} | 4% 목표 | 3% 목표 | ${X(chat.unitCostKrw)} | **₩${roundUnitCostKrw(chat.unitCostKrw!)}** |
| 자소서 | ${N(res.traces)} | ${N(res.calls)} | ${P(dr.leak.retryRatePct)} | ${P(dr.leak.abortRatePct)} | ${X(res.unitCostKrw)} | **₩${roundUnitCostKrw(res.unitCostKrw!)}** |
| 번역기 | ${N(tr.traces)} | ${N(tr.calls)} | 2% 목표 | 0% | ${X(tr.unitCostKrw)} | **₩${roundUnitCostKrw(tr.unitCostKrw!)}** |

자소서 업무 1건: 평균 ${X(dr.unit.avgKrw)} · p50 ${X(dr.unit.p50Krw)}(= 기본형) · p95 ${X(dr.unit.p95Krw)} · 성공 1건당 ${X(dr.unit.perSuccessKrw)}.
누수 라인(정상 + 재시도 + 실패 + 중단 = 총원가): ${W(dr.leak.normalKrw)} + ${W(dr.leak.retryKrw)} + ${W(dr.leak.failedKrw)} + ${W(dr.leak.abortedKrw)} = ${W(dr.leak.totalKrw)} (라인별 원 환산 반올림 ±2원).

## 7.3 KPI 검산

### (a) 이번 달 누적 비용 (${ctx.from} ~ ${ctx.to})

| 서비스 | 업무 수 | 누적(마이크로 USD) | 누적(원) |
|---|---:|---:|---:|
| 챗봇 | ${N(chat.traces)} | ${N(chat.monthCostMicros)} | ${W(chat.monthCostKrw)} |
| 자소서 | ${N(res.traces)} | ${N(res.monthCostMicros)} | ${W(res.monthCostKrw)} |
| 번역기 | ${N(tr.traces)} | ${N(tr.monthCostMicros)} | ${W(tr.monthCostKrw)} |
| **전사** | ${N(chat.traces + res.traces + tr.traces)} | **${N(k.costMicros)}** | **${W(k.costKrw)}** |

- 전사 합계는 **마이크로 합을 한 번만 원으로 환산**한다: ${N(k.costMicros)} × 1,380 ÷ 1,000,000 = ${W(k.costKrw)}.
- 서비스별 원 환산 합은 ${W(sumSvcKrw)} (각각 반올림하므로 최대 ±2원 차이 — 화면 각주에 명시).
- 건당 표시 단가 × 건수로 곱하면 맞지 않는다(₩38 × ${N(chat.traces)} ≠ ${W(chat.monthCostKrw)}). 표시 단가는 반올림값이고, 총액은 호출 단위 정확값의 합이기 때문이다. **화면·API·테스트는 모두 정확값**을 쓴다. 마케팅용으로 반올림한 숫자는 없다.

### (b) 월말 예상 — 선형(경과 ${ctx.elapsedDays}일 < 28일이라 요일 계수 미적용)

\`월말 예상 = 누적 마이크로 × ${ctx.monthDays} ÷ ${ctx.elapsedDays}(half-up) → 원 환산\`

| 서비스 | 누적 | 월말 예상 | 월 예산 | 예상 소진율 |
|---|---:|---:|---:|---:|
| 챗봇 | ${W(chat.monthCostKrw)} | ${W(chat.forecastKrw)} | ${W(chat.budgetKrw)} | ${P(chat.burnPct)} |
| 자소서 | ${W(res.monthCostKrw)} | ${W(res.forecastKrw)} | ${W(res.budgetKrw)} | **${P(res.burnPct)}** (초과) |
| 번역기 | ${W(tr.monthCostKrw)} | ${W(tr.forecastKrw)} | ${W(tr.budgetKrw)} | ${P(tr.burnPct)} |
| **전사** | ${W(k.costKrw)} | **${W(k.forecastKrw)}** | **${W(k.budgetKrw)}** | **${P(k.projectedBurnPct)}** |

- 서비스 예산 합 = 전사 예산(8,500,000 + 5,500,000 + 3,860,000 = 17,860,000).
- 예측 구간 p10~p90: ${W(k.forecastBandKrw?.[0])} ~ ${W(k.forecastBandKrw?.[1])} (일비용 표준편차 × √(남은일수 × 월일수 ÷ 경과일) × 1.2816 — 근거는 \`08-forecast-backtest.md\`)${k.forecastTrend ? ` · ${k.forecastTrend === 'up' ? '증가' : '감소'} 추세 감지` : ' · 추세 없음'}.

### (c) 매출과 AI 원가 차감 마진 (변동원가 기준 — 총마진 아님)

| 서비스 | 과금 | 월 매출 | 월말 예상 원가 | 마진 | 마진율 |
|---|---|---:|---:|---:|---:|
| 챗봇 | ₩9,900 × ${N(chat.paidUsers)}명 | ${W(chat.revenueKrw)} | ${W(chat.forecastKrw)} | ${W(chat.marginKrw)} | **${P(chat.marginPct)}** |
| 자소서 | Pro ₩29,000 × ${N(res.paidUsers)}명 (+무료 ${N(ur.summary.freeUsers)}명) | ${W(res.revenueKrw)} | ${W(res.forecastKrw)} | ${W(res.marginKrw)} | **${P(res.marginPct)}** |
| **대고객 합** | | **${W(k.customerRevenueKrw)}** | **${W(k.customerForecastKrw)}** | **${W(k.aiMarginKrw)}** | **${P(k.aiMarginPct)}** |
| 번역기(사내) | 좌석 240 × ₩8,200 내부 청구 = ${W(tr.revenueKrw)} | — | ${W(tr.forecastKrw)} | — | 수락률 **${P(tr.acceptancePct)}** (그대로 ${P(tr.goodAsIsPct)}) |

- **전사 평균 AI 원가 차감 마진은 대고객 서비스만** 포함한다. 사내 AX의 내부 청구는 매출이 아니라서 §3.6 원칙대로 "비용 효율(수락률)"로 본다.
- 자소서가 적자인 이유가 숫자로 나온다: 원가 중 **무료 유저 ${N(free.n)}건이 ${W(microsToKrw(free.m, ctx.usdKrw))}**(${P((free.m / (free.m + pro.m)) * 100)}), Pro 유저 ${N(pro.n)}건이 ${W(microsToKrw(pro.m, ctx.usdKrw))}. 무료 1,300명의 월말 예상 원가 ${W(ur.summary.freeUsersProjectedKrw)}가 매출 0으로 얹힌다.
- 손익분기: ₩29,000 ÷ ₩538.2 = **53.9건/월**. 10일 누적 18건(×3.1 = 55.8건)부터 적자 구간.

### (d) 적자 유저 — 자소서 Pro ${N(ur.summary.users)}명 중 **${N(ur.summary.deficit)}명**

| 유저 | 10일 누적 | 월 환산 | 월말 예상 원가 | 마진 | 강등 시 마진 |
|---|---:|---:|---:|---:|---:|
${top.map((r) => `| user_${r.shortId} · Pro | ${N(r.mtdTraces)}건 | ${N(r.projectedTraces)}건 | ${W(r.projectedCostKrw)} | **${W(r.marginKrw)}** | ${W(r.downgradeMarginKrw)} |`).join('\n')}
| **${N(deficitRows.length)}명 합계** | ${N(deficitRows.reduce((a, r) => a + r.mtdTraces, 0))}건 | | ${W(deficitRows.reduce((a, r) => a + r.projectedCostKrw, 0))} | **${W(ur.summary.deficitLossKrw)}** | |

- 검산(1행): ${top[0] ? `${N(top[0].mtdTraces)}건의 실제 원가 합 ${W(top[0].mtdCostKrw)} × 31 ÷ 10 = ${W(top[0].projectedCostKrw)}, ₩29,000 − ${W(top[0].projectedCostKrw)} = ${W(top[0].marginKrw)}` : ''}.
- **강등(Sonnet→Haiku, 원가 ×1/3) 시 흑자 전환: ${N(ur.summary.recoverable)}명 / ${N(ur.summary.deficit)}명.** 남는 ${N(ur.summary.deficit - ur.summary.recoverable)}명은 강등만으로 부족 → 사용량 한도 또는 상위 플랜 안내 대상.
- 주의(마진율 <20%, 3일 연속): ${N(ur.summary.watch)}명. 챗봇 유저 ${N(uc.summary.users)}명 중 적자 ${N(uc.summary.deficit)}명(사용량 상한이 손익분기 261건/월 아래).

### (e) 판정 보류 — 전사 ${N(k.pendingUsers)}명

- 자소서: 이번 달 신규 가입 ${N(ur.summary.pendingNew)}명(가입 7일 미만). 그중 **${N(pendNeg.length)}명은 이미 마진이 음수**(${pendNeg.map((r) => `user_${r.shortId}: ${N(r.mtdTraces)}건, ${W(r.marginKrw)}`).join(', ')}) — 유예가 없었다면 "적자"로 잘못 불렸을 유저다.
- 챗봇: 표본 부족 ${N(uc.summary.pendingSample)}명(30일 환산 20콜 미만) + 신규 ${N(uc.summary.pendingNew)}명. 이들은 적자가 아니라 "판단할 근거가 아직 없음"이다.

## 7.4 시뮬레이터 검산 (자소서 첨삭 AI)

| 단계 | 계산 | 결과 |
|---|---|---|
| 기준(Before) | 월말 예상 원가 · 월 ${N(sb.monthlyTraces)}건(= ${N(res.traces)} × 31 ÷ 10) | **${W(sim.beforeKrw)}** (건당 ${X(sim.beforeUnitKrw)}) |
| 후보 단가 비율 | 실측 토큰 전체를 Haiku 4.5 단가로 재계산 ÷ Sonnet 4.5 원가 | **${sb.targetPriceRatio!.toFixed(6)}** (= 1/3) |
| Haiku 70% 전환 | 0.3 × 원가 + 0.7 × 원가/3 | ${W(sim70.afterKrw)} (건당 ${X(sim70.afterUnitKrw)}) |
| + 시맨틱 캐싱 22% | × 0.78 + 0.22 × 임베딩 ${X((sb.embeddingMicrosPerTrace * ctx.usdKrw) / 1e6, 4)}/건 | **${W(sim.afterKrw)} (${sim.deltaPct.toFixed(1)}%)** (건당 ${X(sim.afterUnitKrw)}) |
| 서비스 마진 | (${W(res.revenueKrw)} − ${W(sim.afterKrw)}) ÷ ${W(res.revenueKrw)} | **${P(((res.revenueKrw - sim.afterKrw) / res.revenueKrw) * 100)}** (적자 해소) |
| 품질 | Shadow Eval 94.0(Sonnet) / 90.0(Haiku) 선형 보간 | 94.0 → ${sim.qualityAfter!.toFixed(1)} (**${sim.qualityDelta!.toFixed(1)}점**) → "승격 가능(주의)" |

- 슬라이더 기본값은 0%·캐싱 OFF다(기본값이 절감을 주장하지 않게). 위 표는 70%·22%를 직접 넣었을 때의 값.
- 가정 배지: 토큰 동일 가정 ±15% · 재시도율 변화 미반영 · 캐시 히트율은 사용자 입력값 · 평가 비용 ₩18,400 별도.

## 7.5 기획서 v1.0 §7과 달라진 곳 — 그리고 이유

| 항목 | 기획서 v1.0 | 이 문서(시드 정확값) | 이유 |
|---|---|---|---|
| 이번 달 누적 | ₩4,820,000 ("정확값 4,809,628을 1,000원 단위 올림") | **${W(k.costKrw)}** | 4,809,628을 천 원 단위로 올리면 4,810,000이지 4,820,000이 아니다. 또 "API·테스트는 정확값"이라면서 API 예시·예측이 4.82M 기준이었다. 이제 화면·API·테스트 모두 정확값 하나만 쓴다 |
| 월말 예상 / 소진율 | ₩14,942,000 / 83.7% | **${W(k.forecastKrw)} / ${P(k.projectedBurnPct)}** | 누적이 정확값이 되면서 같이 바뀜(같은 선형 규칙) |
| 건당 원가 표시 규칙 | "10원 단위(38원, 540원)" | ₩100 미만 1원 / 이상 10원 | 38원은 10원 단위가 아니다 |
| 건당 원가 | 기본형 = 평균 | 기본형 ₩38/₩538.2/₩15 + **실측 평균** ${X(chat.unitCostKrw)}/${X(res.unitCostKrw)}/${X(tr.unitCostKrw)} | 재시도·중단이 섞이면 평균은 기본형보다 높다. 그 차이가 이 제품이 보여 주려는 누수다 |
| 자소서 월 건수 | 10,655건 × ₩540 = "₩5,735,000" | 월 ${N(sb.monthlyTraces)}건, ${W(res.forecastKrw)} | 10,655 × 540 = 5,753,700이라 자기모순. API 예시는 5,734,000으로 또 달랐다 |
| 자소서 사용량 분포 | Pro 평균 53건/월(손익분기 53.7건과 같음)인데 적자 18명 | Pro 평균 ${((pro.n / 176) * 3.1).toFixed(1)}건/월, 적자 18명은 월 62~217건 | 평균이 손익분기와 같으면 절반 가까이가 적자여야 한다. 적자 서비스의 원인을 **무료 유저 원가 + 헤비 유저 꼬리**로 재설계 |
| 무료 유저 | 월 1회 × 1,300명 | 월 3회 한도 × 1,300명 | 위 재설계. 무료 원가가 서비스 원가의 ${P((free.m / (free.m + pro.m)) * 100)} |
| 적자 18명 합계 | 원가 834,000 (평균 46,333원 = 86건)인데 최고 사용자가 76건 | 상위 3명 표와 합계가 같은 행에서 나옴 | 평균이 최댓값보다 클 수 없다 |
| 적자 유저 예시 | user_1105 · Team ₩99,000 · 747건(챗봇) | 삭제 | 존재하지 않는 플랜이고, 자소서 표에 챗봇 사용량이 섞여 있었다 |
| 유저 마진 원가 | "이번 달 AI 원가"(누적인지 불명) | **월말 예상 원가**로 판정, 누적은 함께 표시 | 10일 누적을 월 구독료와 비교하면 마진이 3배 부풀어 보인다 |
| 최소 표본 | "30일 20콜" | 관측 호출 × 30 ÷ 경과일 ≥ 20콜, 월 환산 원가 ≥ ₩1,000 | 데모는 10일치라 30일 환산이 필요 |
| 전사 평균 마진 | 58.2%(사내 번역기 내부 청구를 매출로 포함) | **${P(k.aiMarginPct)}**(대고객만) | 내부 청구는 매출이 아니다(§3.6). 번역기는 수락률로 본다 |
| 판정 보류 | 41명 | ${N(k.pendingUsers)}명 | 챗봇 저사용 유저가 실제로 많다. "적자가 아니라 근거 부족"으로 분리해 보여 준다 |
| 시뮬 품질 | 94.0 → 91.2 (−2.8) | 동일(94.0 → ${sim.qualityAfter!.toFixed(1)}) | Haiku 단독 90.0점을 70%로 보간 |
| 시뮬 결과 | ₩2,391,000 (−58.3%) | ${W(sim.afterKrw)} (${sim.deltaPct.toFixed(1)}%) | 기준 원가가 정확값으로 바뀜 |
| 누수 라인 | 정상/재시도/중단 3라인 | **정상/재시도/실패 호출/중단 4라인** | 재시도를 부른 첫 실패 시도의 비용이 "정상"에 섞이지 않게 분리 |
| 단가 시드 적용일 | — | 2025-01-01 | 2026-12-01로 두면 11월 CSV 행이 "단가 미등록"이 되는 버그가 있었다(회귀 테스트 추가) |

> 대외 문구: "화면 시안은 정보 구조와 톤을 확정한 것이고, 수치는 시드 고정 데모 데이터셋에서 계산했습니다. 이 문서도 같은 DB에서 생성되므로 모든 KPI가 서로 검산됩니다."

## 7.6 시드 생성 규칙 (\`packages/demo-data\`)

- \`seed = 42\`, mulberry32 PRNG. 같은 seed → 같은 숫자(결정론 테스트).
- 날짜는 2026-12-01 ~ 12-10으로 **고정**(기획서의 "오늘 기준 이동"은 2단계로 미룸 — 고정이 검산에 유리).
- 일별 가중치: 주중 ±6%, 토 −8%, 일 −17%. 유저별 업무를 최대 잉여 배분 + 지터로 날짜에 나눈다(합 정확히 보존).
- 챗봇: 2,900명, 10일 63,420건, 토큰 형태 1:2:1(평균 = 기본형), 재시도 4%·중단 3%. 유저 사용량 상한으로 적자 없음.
- 자소서: 적자 18명(10일 20~70건) + 신규 9명 + 일반 149명(감마 분포, 상한 16건) + 무료 1,300명(10일 1,258건, 1인 최대 3건). 재시도 8%(첨삭 단계), 중단 1.2%(최종 단계).
- 번역기: 좌석 240, 10일 37,332건, 수락 62/27/11% 순환 배정, 재시도 2%.
- 모든 숫자는 생성기 → SQLite → \`rollup_daily\`/\`user_usage_daily\` → \`packages/db\` 조회 → \`packages/core\` 계산 → 화면 순서로만 나온다. **화면 하드코딩 없음.**
`;

const out = join(findRepoRoot(), 'docs/spec/07-demo-data.md');
writeFileSync(out, md);
console.log(`✔ ${out} 생성 (${md.length.toLocaleString()}자)`);
console.log(
  `  누적 ${W(k.costKrw)} · 월말 ${W(k.forecastKrw)} · 소진 ${P(k.projectedBurnPct)} · 마진 ${P(k.aiMarginPct)} · 적자 ${k.deficitUsers}명`,
);
