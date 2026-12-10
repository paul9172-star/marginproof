/**
 * 가상 회사 "하루마켓" 데모 데이터 생성기 (seed 고정 → 같은 숫자).
 *
 * 숫자 원칙: 화면·API·테스트의 모든 숫자는 이 생성기 → DB → 집계 쿼리 → core 계산 경로로만 나온다.
 * 건당 원가의 "기본형"은 §7.2의 토큰 구성 그대로다(챗봇 5,000/1,500 · 자소서 50,000/16,000 · 번역 40,000/8,000).
 * 그 위에 실제처럼 재시도·실패·스트리밍 중단이 섞이므로, 실측 평균 건당 원가는 기본형보다 조금 높다.
 */
import { createHmac } from 'node:crypto';
import { type CallStatus, callCostMicros, PriceBook, type Provider } from '@marginproof/core';
import { allocate, gammaInt, mulberry32, type Rng } from './prng';

export const SCENARIO = {
  company: '하루마켓',
  tenantId: 'demo-harumarket',
  month: '2026-12',
  monthDays: 31,
  elapsedDays: 10,
  /** 2026-12-01은 화요일 */
  firstDow: 2,
  usdKrw: 1380,
  seed: 42,
  /** 요일 계수: 주중 ±6%, 토 −8%, 일 −17% (28일 미만이라 예측에는 쓰지 않는다) */
  dayWeights: [1.02, 1.04, 1.0, 1.06, 0.92, 0.83, 0.97, 1.03, 1.05, 1.08],
} as const;

export interface DemoService {
  id: string;
  slug: 'chatbot' | 'resume' | 'translate';
  name: string;
  kind: 'customer' | 'internal';
  provider: Provider;
  model: string;
  ownerTeam: string;
  budgetKrw: number;
  steps: string[];
  /** 이 서비스의 "성공" 정의(quality_rule) */
  qualityRule: string;
  /** 기본형 1건 토큰(§7.2) */
  canonical: { input: number; output: number };
  /** 시뮬레이터 강등 후보 */
  downgradeModel: string;
}

export interface DemoSubscription {
  service: DemoService['slug'];
  userRef: string;
  /** 화면 표시용 짧은 ID (해시 앞 4자리 숫자화) */
  shortId: string;
  plan: string;
  monthlyFeeKrw: number;
  billingPeriod: 'monthly' | 'annual';
  subscribedDay: number;
  seats: number;
}

export interface DemoTrace {
  uid: string;
  service: DemoService['slug'];
  featureId: string;
  userRef: string | null;
  plan: string;
  day: string;
  startedAt: string;
  status: CallStatus;
  success: boolean;
  callCount: number;
  retryCount: number;
  streamAborted: boolean;
  costMicros: number;
}

export interface DemoCall {
  traceUid: string;
  service: DemoService['slug'];
  step: string;
  provider: Provider;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  startedAt: string;
  day: string;
  latencyMs: number;
  firstTokenMs: number | null;
  status: CallStatus;
  errorCode: string | null;
  attempt: number;
  isRetry: boolean;
  stream: boolean;
  streamAborted: boolean;
  accepted: 'accept' | 'edit' | 'reject' | null;
  costMicros: number;
}

export interface DemoEval {
  service: DemoService['slug'];
  baselineModel: string;
  candidateModel: string;
  sampleSize: number;
  scoreBaseline: number;
  scoreCandidate: number;
  judgeCostKrw: number;
  humanSampleSize: number;
  confidence: 'high' | 'medium' | 'low';
}

export interface DemoDataset {
  scenario: typeof SCENARIO;
  services: DemoService[];
  subscriptions: DemoSubscription[];
  traces: DemoTrace[];
  calls: DemoCall[];
  evals: DemoEval[];
  companyBudgetKrw: number;
}

export const SERVICES: DemoService[] = [
  {
    id: 'svc_chatbot',
    slug: 'chatbot',
    name: '고객상담 챗봇',
    kind: 'customer',
    provider: 'openai',
    model: 'gpt-4o',
    ownerTeam: 'CS플랫폼팀',
    budgetKrw: 8_500_000,
    steps: ['answer'],
    qualityRule: "status='ok'",
    canonical: { input: 5_000, output: 1_500 },
    downgradeModel: 'gpt-4o-mini',
  },
  {
    id: 'svc_resume',
    slug: 'resume',
    name: '자소서 첨삭 AI',
    kind: 'customer',
    provider: 'anthropic',
    model: 'claude-sonnet-4-5',
    ownerTeam: '커리어서비스팀',
    budgetKrw: 5_500_000,
    steps: ['analyze', 'critique', 'report', 'finalize'],
    qualityRule: "status='ok'",
    canonical: { input: 50_000, output: 16_000 },
    downgradeModel: 'claude-haiku-4-5',
  },
  {
    id: 'svc_translate',
    slug: 'translate',
    name: '사내 문서 번역기',
    kind: 'internal',
    provider: 'openai',
    model: 'gpt-4o-mini',
    ownerTeam: '경영지원팀',
    budgetKrw: 3_860_000,
    steps: ['translate'],
    qualityRule: "status='ok' AND accepted<>'reject'",
    canonical: { input: 40_000, output: 8_000 },
    downgradeModel: 'gpt-4.1-mini',
  },
];

/** 단계 표시명 */
export const STEP_LABEL: Record<string, string> = {
  answer: '답변 생성',
  analyze: '1. 구조 분석',
  critique: '2. 문항별 첨삭(3회)',
  report: '3. 종합 리포트',
  finalize: '4. 최종 교정·재작성',
  translate: '번역',
};

const DEMO_SALT = 'marginproof-demo-salt-2026';
export function userRef(key: string): string {
  return createHmac('sha256', DEMO_SALT).update(key).digest('hex');
}
function shortIdOf(ref: string): string {
  return String((Number.parseInt(ref.slice(0, 6), 16) % 9000) + 1000);
}

const pad = (n: number) => String(n).padStart(2, '0');
function dayStr(d: number): string {
  return `${SCENARIO.month}-${pad(d)}`;
}
function timeOn(rng: Rng, d: number): string {
  // 08~23시(KST) 사이 — 업무 시간 가중
  const hour = 8 + Math.floor(rng() ** 0.8 * 16);
  const min = Math.floor(rng() * 60);
  const sec = Math.floor(rng() * 60);
  return `${dayStr(d)}T${pad(hour)}:${pad(min)}:${pad(sec)}+09:00`;
}

/** 유저별 업무 수를 경과일에 배분(구독 시작일 이전은 0) */
function spreadDays(rng: Rng, n: number, subscribedDay: number): number[] {
  const E = SCENARIO.elapsedDays;
  const w: number[] = SCENARIO.dayWeights
    .slice(0, E)
    .map((x, i) => (i + 1 >= Math.max(1, subscribedDay) ? x : 0));
  // 최대 잉여 배분 + 유저별 지터 → 합은 정확히 n, 하루 몰림 없음
  const W = w.reduce((a, b) => a + b, 0);
  if (W === 0 || n === 0) return w.map(() => 0);
  const raw = w.map((x) => (n * x) / W);
  const base = raw.map(Math.floor);
  let rest = n - base.reduce((a, b) => a + b, 0);
  const order = raw
    .map((r, i) => ({ i, k: w[i]! > 0 ? r - Math.floor(r) + rng() : -1 }))
    .sort((a, b) => b.k - a.k);
  for (let j = 0; rest > 0; j++, rest--) base[order[j % order.length]!.i]!++;
  return base;
}

export function generateDemo(seed: number = SCENARIO.seed): DemoDataset {
  const rng = mulberry32(seed);
  const book = new PriceBook();
  const E = SCENARIO.elapsedDays;
  const subscriptions: DemoSubscription[] = [];
  const traces: DemoTrace[] = [];
  const calls: DemoCall[] = [];
  const svc = (slug: DemoService['slug']) => SERVICES.find((s) => s.slug === slug)!;

  const price = (model: string) => {
    const p = book.find(model);
    if (!p) throw new Error(`단가 없음: ${model}`);
    return p;
  };

  // ── 공통: 호출/업무 기록기 ─────────────────────────────────────
  let seq = 0;
  function pushCall(
    t: { uid: string; service: DemoService['slug']; day: number; startedAt: string },
    c: Omit<
      DemoCall,
      | 'traceUid'
      | 'service'
      | 'startedAt'
      | 'day'
      | 'costMicros'
      | 'latencyMs'
      | 'firstTokenMs'
      | 'cachedInputTokens'
      | 'cacheWriteTokens'
    >,
  ): DemoCall {
    const costMicros = callCostMicros(
      { inputTokens: c.inputTokens, outputTokens: c.outputTokens },
      price(c.model),
    );
    const latencyMs = Math.round(300 + c.outputTokens * (8 + rng() * 6) + c.inputTokens * 0.02);
    const call: DemoCall = {
      ...c,
      traceUid: t.uid,
      service: t.service,
      startedAt: t.startedAt,
      day: dayStr(t.day),
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      costMicros,
      latencyMs,
      firstTokenMs: c.stream ? Math.round(250 + rng() * 500) : null,
    };
    calls.push(call);
    return call;
  }

  function finishTrace(
    base: {
      uid: string;
      service: DemoService['slug'];
      featureId: string;
      userRef: string | null;
      plan: string;
      day: number;
      startedAt: string;
    },
    tc: DemoCall[],
    success: boolean,
  ) {
    const last = tc[tc.length - 1]!;
    traces.push({
      uid: base.uid,
      service: base.service,
      featureId: base.featureId,
      userRef: base.userRef,
      plan: base.plan,
      day: dayStr(base.day),
      startedAt: base.startedAt,
      status: tc.some((c) => c.streamAborted) ? 'aborted' : last.status,
      success,
      callCount: tc.length,
      retryCount: tc.filter((c) => c.isRetry).length,
      streamAborted: tc.some((c) => c.streamAborted),
      costMicros: tc.reduce((a, c) => a + c.costMicros, 0),
    });
  }

  // ── A. 고객상담 챗봇 ───────────────────────────────────────────
  // 유료 2,900명(월 ₩9,900), 10일 업무 63,420건. 토큰은 4가지 형태가 1:2:1 비율(평균 = 기본형 5,000/1,500)
  {
    const s = svc('chatbot');
    const N_USERS = 2_900;
    const TOTAL = 63_420;
    const subs: DemoSubscription[] = [];
    for (let i = 0; i < N_USERS; i++) {
      const ref = userRef(`chatbot-${i}`);
      const isNew = i % 50 === 7; // 58명은 이번 달 신규
      subs.push({
        service: 'chatbot',
        userRef: ref,
        shortId: shortIdOf(ref),
        plan: 'Basic',
        monthlyFeeKrw: 9_900,
        billingPeriod: 'monthly',
        subscribedDay: isNew ? 1 + Math.floor(rng() * E) : 0,
        seats: 1,
      });
    }
    subscriptions.push(...subs);
    const weights = subs.map((u) => {
      const avail = u.subscribedDay > 0 ? (E - u.subscribedDay + 1) / E : 1;
      return Math.min(gammaInt(rng, 2, 1), 3.2) * avail; // 상한: 월 환산 약 220건 → 적자 구간(261건) 아래
    });
    const counts = allocate(TOTAL, weights, rng);
    const shapes = [
      { input: 3_000, output: 900 },
      { input: 5_000, output: 1_500 },
      { input: 5_000, output: 1_500 },
      { input: 7_000, output: 2_100 },
    ];
    const features = ['refund_qa', 'order_status', 'general'];
    let k = 0;
    subs.forEach((u, ui) => {
      const perDay = spreadDays(rng, counts[ui]!, u.subscribedDay);
      perDay.forEach((n, di) => {
        for (let j = 0; j < n; j++) {
          const shape = shapes[k++ % 4]!;
          const day = di + 1;
          const t = {
            uid: `chatbot-${++seq}`,
            service: 'chatbot' as const,
            featureId: features[Math.floor(rng() * 3)]!,
            userRef: u.userRef,
            plan: u.plan,
            day,
            startedAt: timeOn(rng, day),
          };
          const tc: DemoCall[] = [];
          const r = rng();
          let success = true;
          if (r < 0.04) {
            // 레이트리밋 실패 → 재시도
            tc.push(
              pushCall(t, {
                step: 'answer',
                provider: s.provider,
                model: s.model,
                inputTokens: shape.input,
                outputTokens: 0,
                status: 'error',
                errorCode: 'rate_limit',
                attempt: 1,
                isRetry: false,
                stream: true,
                streamAborted: false,
                accepted: null,
              }),
            );
            tc.push(
              pushCall(t, {
                step: 'answer',
                provider: s.provider,
                model: s.model,
                inputTokens: shape.input,
                outputTokens: shape.output,
                status: 'ok',
                errorCode: null,
                attempt: 2,
                isRetry: true,
                stream: true,
                streamAborted: false,
                accepted: null,
              }),
            );
          } else if (r < 0.07) {
            // 사용자가 창을 닫음 → 생성된 40%까지 청구
            tc.push(
              pushCall(t, {
                step: 'answer',
                provider: s.provider,
                model: s.model,
                inputTokens: shape.input,
                outputTokens: Math.round(shape.output * 0.4),
                status: 'aborted',
                errorCode: null,
                attempt: 1,
                isRetry: false,
                stream: true,
                streamAborted: true,
                accepted: null,
              }),
            );
            success = false;
          } else {
            tc.push(
              pushCall(t, {
                step: 'answer',
                provider: s.provider,
                model: s.model,
                inputTokens: shape.input,
                outputTokens: shape.output,
                status: 'ok',
                errorCode: null,
                attempt: 1,
                isRetry: false,
                stream: true,
                streamAborted: false,
                accepted: null,
              }),
            );
          }
          finishTrace(t, tc, success);
        }
      });
    });
  }

  // ── B. 자소서 첨삭 AI ──────────────────────────────────────────
  // Pro 176명(월 ₩29,000) + 무료 1,300명(월 3회 한도). 1건 = 4단계 6콜, 기본형 50,000/16,000 토큰
  {
    const s = svc('resume');
    // 설계된 사용량(10일 누적 업무 수) — 적자 18명은 월 환산 54건 이상
    const deficit = [70, 58, 49, 43, 39, 36, 33, 31, 29, 27, 26, 25, 24, 23, 22, 21, 20, 20];
    // 이번 달 신규 9명(가입 7일 미만 → 판정 보류). 일부는 이미 많이 씀 → 보류가 오탐을 막는 사례
    const newbies: [number, number][] = [
      [5, 22],
      [5, 15],
      [6, 9],
      [7, 6],
      [8, 4],
      [8, 3],
      [9, 2],
      [10, 1],
      [10, 1],
    ];
    const N_OTHERS = 176 - deficit.length - newbies.length; // 149
    const others = Array.from({ length: N_OTHERS }, () => Math.min(16, Math.round(gammaInt(rng, 4, 2.8))));
    const plan: { n: number; day: number }[] = [
      ...deficit.map((n) => ({ n, day: 0 })),
      ...newbies.map(([day, n]) => ({ n, day })),
      ...others.map((n) => ({ n, day: 0 })),
    ];
    const paidSubs = plan.map((p, i) => {
      const ref = userRef(`resume-pro-${i}`);
      return {
        sub: {
          service: 'resume' as const,
          userRef: ref,
          shortId: shortIdOf(ref),
          plan: 'Pro',
          monthlyFeeKrw: 29_000,
          billingPeriod: 'monthly' as const,
          subscribedDay: p.day,
          seats: 1,
        },
        n: p.n,
      };
    });
    // 섞어서 ID 순서가 사용량 순서가 되지 않게
    for (let i = paidSubs.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [paidSubs[i], paidSubs[j]] = [paidSubs[j]!, paidSubs[i]!];
    }
    const FREE_USERS = 1_300;
    const FREE_TRACES = 1_258; // 월 3회 한도 × 1,300명 ≈ 3,900회/월 → 10일 1,258회
    const freeSubs = Array.from({ length: FREE_USERS }, (_, i) => {
      const ref = userRef(`resume-free-${i}`);
      return {
        service: 'resume' as const,
        userRef: ref,
        shortId: shortIdOf(ref),
        plan: 'Free',
        monthlyFeeKrw: 0,
        billingPeriod: 'monthly' as const,
        subscribedDay: 0,
        seats: 1,
      };
    });
    const freeCounts = allocate(
      FREE_TRACES,
      freeSubs.map(() => 0.2 + rng()),
      rng,
    ).map((c) => Math.min(c, 3));
    // 상한 3으로 잘린 만큼 다시 채움(합계 정확히 1,258)
    let deficitFree = FREE_TRACES - freeCounts.reduce((a, b) => a + b, 0);
    for (let i = 0; deficitFree > 0; i = (i + 1) % FREE_USERS) {
      if (freeCounts[i]! < 3) {
        freeCounts[i]!++;
        deficitFree--;
      }
    }
    subscriptions.push(...paidSubs.map((p) => p.sub), ...freeSubs);

    const runTrace = (u: DemoSubscription, day: number) => {
      const t = {
        uid: `resume-${++seq}`,
        service: 'resume' as const,
        featureId: 'full_review',
        userRef: u.userRef,
        plan: u.plan,
        day,
        startedAt: timeOn(rng, day),
      };
      const tc: DemoCall[] = [];
      const base = {
        provider: s.provider,
        model: s.model,
        errorCode: null,
        attempt: 1,
        isRetry: false,
        stream: false,
        streamAborted: false,
        accepted: null,
        status: 'ok' as CallStatus,
      };
      tc.push(pushCall(t, { ...base, step: 'analyze', inputTokens: 4_500, outputTokens: 900 }));
      const retryAt = rng() < 0.08 ? Math.floor(rng() * 3) : -1;
      for (let q = 0; q < 3; q++) {
        if (q === retryAt) {
          tc.push(
            pushCall(t, {
              ...base,
              step: 'critique',
              inputTokens: 9_000,
              outputTokens: 1_000,
              status: 'timeout',
              errorCode: 'timeout',
            }),
          );
          tc.push(
            pushCall(t, {
              ...base,
              step: 'critique',
              inputTokens: 9_000,
              outputTokens: 2_000,
              attempt: 2,
              isRetry: true,
            }),
          );
        } else {
          tc.push(pushCall(t, { ...base, step: 'critique', inputTokens: 9_000, outputTokens: 2_000 }));
        }
      }
      tc.push(pushCall(t, { ...base, step: 'report', inputTokens: 12_000, outputTokens: 3_000 }));
      const aborted = rng() < 0.012;
      tc.push(
        pushCall(t, {
          ...base,
          step: 'finalize',
          inputTokens: 6_500,
          outputTokens: aborted ? 2_440 : 6_100,
          stream: true,
          streamAborted: aborted,
          status: aborted ? 'aborted' : 'ok',
        }),
      );
      finishTrace(t, tc, !aborted);
    };
    for (const p of paidSubs) {
      spreadDays(rng, p.n, p.sub.subscribedDay).forEach((n, di) => {
        for (let j = 0; j < n; j++) runTrace(p.sub, di + 1);
      });
    }
    freeSubs.forEach((u, i) => {
      spreadDays(rng, freeCounts[i]!, 0).forEach((n, di) => {
        for (let j = 0; j < n; j++) runTrace(u, di + 1);
      });
    });
  }

  // ── C. 사내 문서 번역기 ────────────────────────────────────────
  // 좌석 240 × 내부 청구 ₩8,200. 10일 37,332건. 수락: 그대로 62% / 고쳐서 27% / 버림 11%
  {
    const s = svc('translate');
    const SEATS = 240;
    const TOTAL = 37_332;
    const subs = Array.from({ length: SEATS }, (_, i) => {
      const ref = userRef(`translate-seat-${i}`);
      return {
        service: 'translate' as const,
        userRef: ref,
        shortId: shortIdOf(ref),
        plan: 'Seat',
        monthlyFeeKrw: 8_200,
        billingPeriod: 'monthly' as const,
        subscribedDay: 0,
        seats: 1,
      };
    });
    subscriptions.push(...subs);
    const counts = allocate(
      TOTAL,
      subs.map(() => gammaInt(rng, 3, 1)),
      rng,
    );
    const shapes = [
      { input: 20_000, output: 4_000 },
      { input: 40_000, output: 8_000 },
      { input: 40_000, output: 8_000 },
      { input: 60_000, output: 12_000 },
    ];
    // 수락 결과는 정확한 비율이 되도록 순환 배정(100건마다 62/27/11)
    const acceptCycle: ('accept' | 'edit' | 'reject')[] = [
      ...Array(62).fill('accept'),
      ...Array(27).fill('edit'),
      ...Array(11).fill('reject'),
    ];
    for (let i = acceptCycle.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [acceptCycle[i], acceptCycle[j]] = [acceptCycle[j]!, acceptCycle[i]!];
    }
    let k = 0;
    subs.forEach((u, ui) => {
      spreadDays(rng, counts[ui]!, 0).forEach((n, di) => {
        for (let j = 0; j < n; j++) {
          const shape = shapes[k % 4]!;
          const accepted = acceptCycle[k % 100]!;
          k++;
          const day = di + 1;
          const t = {
            uid: `translate-${++seq}`,
            service: 'translate' as const,
            featureId: 'doc_translate',
            userRef: u.userRef,
            plan: u.plan,
            day,
            startedAt: timeOn(rng, day),
          };
          const tc: DemoCall[] = [];
          const base = {
            step: 'translate',
            provider: s.provider,
            model: s.model,
            errorCode: null,
            attempt: 1,
            isRetry: false,
            stream: false,
            streamAborted: false,
            accepted: null,
            status: 'ok' as CallStatus,
          };
          if (rng() < 0.02) {
            tc.push(
              pushCall(t, {
                ...base,
                inputTokens: shape.input,
                outputTokens: 0,
                status: 'error',
                errorCode: 'server_error',
              }),
            );
            tc.push(
              pushCall(t, {
                ...base,
                inputTokens: shape.input,
                outputTokens: shape.output,
                attempt: 2,
                isRetry: true,
                accepted,
              }),
            );
          } else {
            tc.push(pushCall(t, { ...base, inputTokens: shape.input, outputTokens: shape.output, accepted }));
          }
          finishTrace(t, tc, accepted !== 'reject');
        }
      });
    });
  }

  // Shadow Eval 점수(데모 시드 — 3단계 평가 워커가 채울 값). 같은 골든셋에서 기준 모델 대비 후보 점수
  const ev = (
    service: DemoEval['service'],
    baselineModel: string,
    scoreBaseline: number,
    list: [string, number, 'high' | 'medium' | 'low'][],
    sampleSize: number,
  ) =>
    list.map(([candidateModel, scoreCandidate, confidence]) => ({
      service,
      baselineModel,
      candidateModel,
      sampleSize,
      scoreBaseline,
      scoreCandidate,
      judgeCostKrw: Math.round(sampleSize * 92),
      humanSampleSize: 30,
      confidence,
    }));
  const evals: DemoEval[] = [
    ...ev(
      'resume',
      'claude-sonnet-4-5',
      94.0,
      [
        ['claude-haiku-4-5', 90.0, 'medium'],
        ['claude-opus-4-1', 95.5, 'medium'],
        ['gpt-4.1', 91.5, 'medium'],
        ['gpt-4.1-mini', 86.0, 'medium'],
        ['gemini-2.5-pro', 92.0, 'low'],
        ['gemini-2.5-flash', 87.5, 'low'],
      ],
      200,
    ),
    ...ev(
      'chatbot',
      'gpt-4o',
      91.0,
      [
        ['gpt-4o-mini', 84.5, 'medium'],
        ['gpt-4.1', 91.5, 'medium'],
        ['gpt-4.1-mini', 88.0, 'medium'],
        ['claude-haiku-4-5', 89.0, 'low'],
        ['gemini-2.5-flash', 87.0, 'low'],
      ],
      300,
    ),
    ...ev(
      'translate',
      'gpt-4o-mini',
      88.0,
      [
        ['gpt-4.1-mini', 90.5, 'low'],
        ['gemini-2.5-flash', 89.0, 'low'],
        ['gpt-4o', 92.0, 'medium'],
      ],
      150,
    ),
  ];

  return {
    scenario: SCENARIO,
    services: SERVICES,
    subscriptions,
    traces,
    calls,
    evals,
    companyBudgetKrw: SERVICES.reduce((a, s) => a + s.budgetKrw, 0),
  };
}
