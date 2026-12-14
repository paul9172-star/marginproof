'use client';

import { simulate, type UserState } from '@marginproof/core';
import type { SimulatorBase } from '@marginproof/db';
import { Badge, cx, exactWon, pct, pctSigned, Table, Td, Th, won, wonSigned } from '@marginproof/ui';
import { ArrowRight, Check, Copy, X } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { StateBadge } from './StateBadge';

const VERDICT: Record<string, { label: string; tone: 'positive' | 'warn' | 'loss' | 'muted' }> = {
  promote: { label: '승격 가능', tone: 'positive' },
  caution: { label: '승격 가능(주의)', tone: 'warn' },
  reject: { label: '승격 금지 — 품질 하락 3점 초과', tone: 'loss' },
  unmeasured: { label: '품질 검증 전', tone: 'muted' },
  no_change: { label: '변경 없음', tone: 'muted' },
};

export function SimulatorPanel({
  base,
  until = '2026-12-31T15:00:00Z',
  applyEvent = 'mp:apply-rules',
}: {
  base: SimulatorBase;
  /** 강등 규칙 만료 시각(기준 월 말일) */
  until?: string;
  applyEvent?: string;
}) {
  const s = base.service;
  const [switchPct, setSwitchPct] = useState(0); // 기본값은 절감을 주장하지 않는다
  const [cacheOn, setCacheOn] = useState(false);
  const [hitRate, setHitRate] = useState(22);
  const [threshold, setThreshold] = useState(0.92);
  const [target, setTarget] = useState(base.targetModel ?? base.candidates[0]?.model ?? '');
  const [drawer, setDrawer] = useState(false);
  // 표: 마진 낮은 순 8명 + 판정 보류 중 마진 음수(보류가 오탐을 막는 사례) + 정상 2명
  const tableRows = useMemo(() => {
    const worst = base.users.filter((u) => u.state !== 'pending').slice(0, 8);
    const pend = base.users.filter((u) => u.state === 'pending' && u.marginKrw < 0).slice(0, 2);
    const ok = base.users.filter((u) => u.state === 'normal').slice(-2);
    return [...worst, ...pend, ...ok];
  }, [base.users]);
  const [downgrade, setDowngrade] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(base.users.filter((u) => u.state === 'deficit').map((u) => [u.userRef, true])),
  );

  useEffect(() => {
    const open = () => setDrawer(true);
    window.addEventListener(applyEvent, open);
    return () => window.removeEventListener(applyEvent, open);
  }, [applyEvent]);

  const cand = base.candidates.find((c) => c.model === target);
  const ratio =
    target === base.targetModel ? (base.targetPriceRatio ?? cand?.ratio ?? 1) : (cand?.ratio ?? 1);
  // 후보별 Shadow Eval 점수(없으면 품질 미측정)
  const candQuality = cand?.quality ?? (target === base.targetModel ? (base.eval?.candidate ?? null) : null);
  const hasEval = base.eval !== null && candQuality !== null;
  const r = simulate(
    {
      beforeMonthlyMicros: base.beforeMonthlyMicros,
      monthlyTraces: base.monthlyTraces,
      targetPriceRatio: ratio,
      embeddingMicrosPerTrace: base.embeddingMicrosPerTrace,
      qualityBaseline: base.eval?.baseline ?? null,
      qualityCandidate: hasEval ? candQuality : null,
      usdKrw: base.usdKrw,
    },
    { switchPct: switchPct / 100, cacheHitRate: cacheOn ? hitRate / 100 : 0 },
  );
  const v = VERDICT[r.verdict]!;
  const marginAfter = s.kind === 'customer' ? s.revenueKrw - r.afterKrw : null;
  const marginAfterPct =
    marginAfter === null || s.revenueKrw === 0 ? null : (marginAfter / s.revenueKrw) * 100;
  const selected = base.users.filter((u) => downgrade[u.userRef]);
  const targetLabel = cand?.label ?? base.targetLabel ?? target;
  const qd = r.qualityDelta;

  return (
    <div className="space-y-6">
      <section className="rounded-lg border border-line bg-white p-4 sm:p-6">
        <h2 className="text-[17px] font-semibold text-ink">모델 교체 및 캐싱 절감 시뮬레이터</h2>
        <div className="mt-5 grid grid-cols-1 gap-6 xl:grid-cols-[1fr_1.35fr]">
          {/* 좌측 컨트롤 */}
          <div className="rounded-lg border border-line p-4 sm:p-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <h3 className="text-[15px] font-semibold">라우팅 비율 조정</h3>
              <label className="flex min-w-0 items-center gap-2 text-[12px] text-muted">
                경량 모델
                <select
                  value={target}
                  onChange={(e) => setTarget(e.target.value)}
                  className="h-8 min-w-0 flex-1 rounded-md border border-line bg-white px-2 text-[12px] text-ink sm:flex-none"
                >
                  {base.candidates.map((c) => (
                    <option key={c.model} value={c.model}>
                      {c.label} (원가 ×{c.ratio.toFixed(2)}
                      {c.quality !== null ? ` · 품질 ${c.quality.toFixed(1)}` : ''})
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="mt-5 flex items-center justify-between text-[13px]">
              <span className="text-slate-600">{s.modelLabel}</span>
              <span className="text-slate-600">
                {targetLabel} <b className="text-ink">{switchPct}%</b> 전환
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={switchPct}
              onChange={(e) => setSwitchPct(Number(e.target.value))}
              className="mp-range mt-3 w-full"
              style={{ ['--fill' as string]: `${switchPct}%` }}
              aria-label="경량 모델 전환 비율"
            />
            <div className="mt-2 flex justify-between text-[12px] text-muted">
              {[0, 25, 50, 75, 100].map((t) => (
                <button key={t} type="button" onClick={() => setSwitchPct(t)} className="hover:text-ink">
                  {t}%
                </button>
              ))}
            </div>
            <hr className="my-5 border-line" />
            <div className="flex items-center justify-between">
              <span className="text-[14px] font-medium">시맨틱 캐싱 (유사도 {threshold.toFixed(2)}+)</span>
              <button
                type="button"
                role="switch"
                aria-checked={cacheOn}
                aria-label="시맨틱 캐싱"
                onClick={() => setCacheOn((x) => !x)}
                className={cx(
                  'relative h-7 w-12 rounded-full transition-colors',
                  cacheOn ? 'bg-accent' : 'bg-slate-300',
                )}
              >
                <span
                  className={cx(
                    'absolute top-1 size-5 rounded-full bg-white shadow transition-all',
                    cacheOn ? 'left-6' : 'left-1',
                  )}
                />
              </button>
            </div>
            {cacheOn && (
              <div className="mt-4 space-y-3 text-[12px] text-muted">
                <label className="flex items-center gap-3">
                  <span className="w-28 shrink-0">예상 히트율(가정)</span>
                  <input
                    type="range"
                    min={0}
                    max={50}
                    step={1}
                    value={hitRate}
                    onChange={(e) => setHitRate(Number(e.target.value))}
                    className="mp-range flex-1"
                    style={{ ['--fill' as string]: `${hitRate * 2}%` }}
                    aria-label="캐시 히트율"
                  />
                  <b className="w-10 text-right text-ink tabular-nums">{hitRate}%</b>
                </label>
                <label className="flex items-center gap-3">
                  <span className="w-28 shrink-0">유사도 임계값</span>
                  <select
                    value={threshold}
                    onChange={(e) => setThreshold(Number(e.target.value))}
                    className="h-7 rounded-md border border-line bg-white px-2 text-ink"
                  >
                    {[0.9, 0.92, 0.94, 0.96, 0.98].map((t) => (
                      <option key={t} value={t}>
                        {t.toFixed(2)}
                      </option>
                    ))}
                  </select>
                </label>
                <p>
                  히트 1건은 업무 전체를 저장된 답으로 대체하고 임베딩 비용(
                  {exactWon((base.embeddingMicrosPerTrace * base.usdKrw) / 1e6, 3)}/건)만 듭니다. 히트율은
                  실측 전이라 직접 넣는 가정값입니다.
                </p>
              </div>
            )}
          </div>

          {/* 우측 Before / After */}
          <div className="grid grid-cols-1 items-stretch gap-4 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
            <div className="flex flex-col">
              <div className="mb-2 text-center text-[14px] font-medium text-ink">Before</div>
              <div className="flex flex-1 flex-col rounded-lg border border-line p-5">
                <div className="text-[13px] text-muted">현재 월 예상 비용</div>
                <div className="mt-3 text-[28px] leading-none font-bold tabular-nums">{won(r.beforeKrw)}</div>
                <div className="mt-2 text-[12px] text-muted">
                  건당 {exactWon(r.beforeUnitKrw)} · 월 {base.monthlyTraces.toLocaleString('ko-KR')}건
                </div>
                <div className="mt-auto pt-6 text-[13px] text-slate-700">
                  Shadow Eval 품질 {r.qualityBefore === null ? '미측정' : `${r.qualityBefore.toFixed(1)}점`}
                </div>
              </div>
            </div>
            <div className="hidden items-center pt-7 sm:flex">
              <ArrowRight className="size-5 text-slate-400" aria-hidden />
            </div>
            <div className="flex flex-col">
              <div className="mb-2 text-center text-[14px] font-medium text-positive">After</div>
              <div
                className={cx(
                  'flex flex-1 flex-col rounded-lg border p-5',
                  r.verdict === 'reject' ? 'border-red-300' : 'border-emerald-500',
                )}
              >
                <div className="text-[13px] text-muted">전환 후 월 예상 비용</div>
                <div className="mt-3 flex flex-wrap items-baseline gap-x-2 gap-y-1">
                  <span className="text-[28px] leading-none font-bold text-positive tabular-nums">
                    {won(r.afterKrw)}
                  </span>
                  <span className="text-[13px] text-positive tabular-nums">({pctSigned(r.deltaPct)})</span>
                </div>
                <div className="mt-2 text-[12px] text-muted">
                  건당 {exactWon(r.afterUnitKrw)} · 월 {wonSigned(-r.savingKrw)}
                </div>
                <div className="mt-auto pt-6 text-[13px] text-slate-700">
                  Shadow Eval 품질{' '}
                  {r.qualityAfter === null ? (
                    switchPct > 0 ? (
                      '미측정'
                    ) : r.qualityBefore === null ? (
                      '미측정'
                    ) : (
                      `${r.qualityBefore.toFixed(1)}점`
                    )
                  ) : (
                    <>
                      {r.qualityAfter.toFixed(1)}점{' '}
                      <span
                        className={cx(
                          qd === null || qd === 0
                            ? 'text-muted'
                            : qd < -3
                              ? 'text-loss'
                              : qd < -2
                                ? 'text-amber-600'
                                : 'text-loss',
                        )}
                      >
                        ({qd !== null && qd !== 0 ? qd.toFixed(1) : '±0'})
                      </span>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-2 text-[12px]">
          <Badge tone={v.tone}>{v.label}</Badge>
          {marginAfter !== null && (
            <span className="text-muted">
              서비스 AI 원가 차감 마진 {pct(s.marginPct)} →{' '}
              <b className={cx('font-semibold', (marginAfterPct ?? 0) < 0 ? 'text-loss' : 'text-positive')}>
                {pct(marginAfterPct)}
              </b>
            </span>
          )}
          <span className="text-slate-300">|</span>
          <Badge
            tone="muted"
            title="같은 trace를 다른 모델로 돌려도 토큰 수가 같다는 가정. 토크나이저·추론 토큰 차이로 틀릴 수 있다"
          >
            ±15% 가정 오차(토큰 동일 가정)
          </Badge>
          <Badge tone="muted">재시도율 변화 미반영(보수적)</Badge>
          {hasEval && base.eval ? (
            <Badge tone="muted">
              Shadow Eval 골든셋 {base.eval.sampleSize}건 · 사람 표본 {base.eval.humanSampleSize}건 · 신뢰도{' '}
              {base.eval.confidence === 'medium' ? '중' : base.eval.confidence} · 평가 비용{' '}
              {won(base.eval.judgeCostKrw)}
            </Badge>
          ) : (
            switchPct > 0 && <Badge tone="warn">품질 미측정 — Shadow Eval은 3단계(지금은 수동 입력)</Badge>
          )}
          <span className="text-muted">
            품질 = Eval 점수를 전환 비율로 선형 보간한 추정치 · 승격 조건: 품질 하락 ≤3점 & 절감 ≥30%
          </span>
        </div>
      </section>

      {/* 구독자별 마진 & 가드레일 */}
      {s.kind === 'customer' && (
        <section className="rounded-lg border border-line bg-white">
          <header className="flex flex-wrap items-center justify-between gap-2 px-4 pt-5 pb-4 sm:px-6">
            <h2 className="text-[17px] font-semibold text-ink">
              구독자별 AI 원가 차감 마진 및 자동 가드레일 현황
            </h2>
            <Link href={`/users?service=${s.slug}`} className="text-[12px] text-accent hover:underline">
              전체 {base.users.length.toLocaleString('ko-KR')}명 보기 →
            </Link>
          </header>
          <Table>
            <thead>
              <tr>
                <Th>유저 / 플랜</Th>
                <Th align="right">월 구독료</Th>
                <Th align="right">이번 달 AI 원가(월말 예상)</Th>
                <Th align="right">AI 원가 차감 마진</Th>
                <Th align="center">상태</Th>
                <Th align="right">강등 후 마진</Th>
                <Th>자동 강등 규칙</Th>
              </tr>
            </thead>
            <tbody>
              {tableRows.map((u) => {
                const on = !!downgrade[u.userRef];
                const canToggle = u.state === 'deficit' || u.state === 'watch';
                return (
                  <tr key={u.userRef}>
                    <Td>
                      <span className="font-medium">user_{u.shortId}</span>{' '}
                      <span className="text-muted">· {u.plan}</span>
                    </Td>
                    <Td align="right">{won(u.revenueKrw)}</Td>
                    <Td align="right">{won(u.projectedCostKrw)}</Td>
                    <Td align="right" className={u.marginKrw < 0 ? 'text-loss' : 'text-positive'}>
                      {wonSigned(u.marginKrw)}
                    </Td>
                    <Td align="center">
                      <StateBadge state={u.state as UserState} reason={u.pendingReason} />
                    </Td>
                    <Td
                      align="right"
                      className={(u.downgradeMarginKrw ?? 0) < 0 ? 'text-loss' : 'text-slate-600'}
                    >
                      {on ? wonSigned(u.downgradeMarginKrw) : '—'}
                    </Td>
                    <Td>
                      {canToggle ? (
                        <label className="inline-flex cursor-pointer items-center gap-2.5">
                          <button
                            type="button"
                            role="switch"
                            aria-checked={on}
                            aria-label={`user_${u.shortId} 경량 모델 강등`}
                            onClick={() => setDowngrade((d) => ({ ...d, [u.userRef]: !on }))}
                            className={cx(
                              'relative h-6 w-11 rounded-full transition-colors',
                              on ? 'bg-accent' : 'bg-slate-300',
                            )}
                          >
                            <span
                              className={cx(
                                'absolute top-0.5 size-5 rounded-full bg-white shadow transition-all',
                                on ? 'left-[22px]' : 'left-0.5',
                              )}
                            />
                          </button>
                          <span className="text-[13px] text-slate-700">
                            {on ? '경량 모델 강등' : '기본 모델 유지'}
                          </span>
                        </label>
                      ) : (
                        <span className="text-[13px] text-muted">
                          {u.state === 'pending' ? '판정 보류 — 규칙 대상 아님' : '기본 모델 유지'}
                        </span>
                      )}
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
          <p className="px-6 py-3 text-[12px] text-muted">
            토글은 규칙 <b className="font-medium text-ink">초안</b>에만 반영됩니다(즉시 적용 아님). 상단
            「규칙 적용」에서 설정 파일·웹훅을 발급합니다. 강등은 조용히 하지 않습니다 — 고객 공지 문구를 함께
            발급합니다.
          </p>
        </section>
      )}

      {drawer && (
        <RulesDrawer
          onClose={() => setDrawer(false)}
          service={s.slug}
          serviceName={s.name}
          provider={s.model.startsWith('claude') ? 'anthropic' : 'openai'}
          from={s.model}
          to={target}
          switchPct={switchPct}
          budgetKrw={s.budgetKrw ?? 0}
          usdKrw={base.usdKrw}
          users={selected.map((u) => ({ ref: u.userRef, short: u.shortId }))}
          until={until}
        />
      )}
    </div>
  );
}

function RulesDrawer(p: {
  onClose: () => void;
  service: string;
  serviceName: string;
  provider: 'anthropic' | 'openai';
  from: string;
  to: string;
  switchPct: number;
  budgetKrw: number;
  usdKrw: number;
  users: { ref: string; short: string }[];
  until: string;
}) {
  const [tab, setTab] = useState<'litellm' | 'webhook' | 'notice'>('litellm');
  const [copied, setCopied] = useState(false);
  const env = p.provider === 'anthropic' ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY';
  const until = p.until;
  const maxBudgetUsd = Math.round((p.budgetKrw / p.usdKrw) * 100) / 100;
  const yaml = `# Marginproof guardrail export — ${p.serviceName} (${p.service})
# 적용 방식: 설정 발급 — Marginproof는 요청 경로에 끼지 않습니다. 이 파일을 LiteLLM 프록시에 넣어 쓰세요.
model_list:
  - model_name: ${p.service}
    litellm_params: { model: ${p.provider}/${p.from}, api_key: os.environ/${env}, weight: ${100 - p.switchPct} }
  - model_name: ${p.service}
    litellm_params: { model: ${p.provider}/${p.to}, api_key: os.environ/${env}, weight: ${p.switchPct} }
  - model_name: ${p.service}-lite        # 유저 단위 강등 대상(웹훅으로 지정)
    litellm_params: { model: ${p.provider}/${p.to}, api_key: os.environ/${env} }
router_settings:
  routing_strategy: simple-shuffle       # weight 비율로 분배 (경량 ${p.switchPct}%)
  fallbacks: [{ ${p.service}: [${p.service}-lite] }]
litellm_settings:
  max_budget: ${maxBudgetUsd}             # 월 예산 ₩${p.budgetKrw.toLocaleString('ko-KR')} ÷ ${p.usdKrw} (USD)
  budget_duration: 30d
# guardrail: alert 80% / downgrade 100% / hardcap 120%(선택) · 자동 강등 기본 OFF
`;
  const webhook = JSON.stringify(
    p.users.map((u) => ({
      type: 'downgrade',
      scope: { service: p.service, user_ref: u.ref },
      from: p.from,
      to: p.to,
      until,
      reason: 'margin<0 for 3d',
    })),
    null,
    2,
  );
  const notice =
    '이용량이 많은 계정은 더 많은 분들이 원활히 쓰실 수 있도록 일부 기능이 가벼운 모델로 동작할 수 있습니다. 품질에 문제가 있으면 언제든 알려 주세요.';
  const text = tab === 'litellm' ? yaml : tab === 'webhook' ? webhook : notice;
  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <button
        type="button"
        aria-label="닫기"
        tabIndex={-1}
        className="absolute inset-0 bg-slate-900/20"
        onClick={p.onClose}
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="규칙 적용 — 설정 발급"
        className="relative flex h-full w-[560px] max-w-full flex-col border-l border-line bg-white shadow-xl"
      >
        <div className="flex items-center justify-between border-b border-line px-6 py-4">
          <div>
            <h2 className="text-[16px] font-semibold">규칙 적용 — 설정 발급</h2>
            <p className="mt-0.5 text-[12px] text-muted">
              적용 방식: 설정 발급 / 웹훅 · 1단계는 미리보기·복사만(저장·자동 집행 없음)
            </p>
          </div>
          <button
            type="button"
            onClick={p.onClose}
            className="rounded p-1 hover:bg-slate-100"
            aria-label="닫기"
          >
            <X className="size-4" />
          </button>
        </div>
        <div className="space-y-2 px-6 py-4 text-[13px]">
          <div>
            라우팅: <b>{p.from}</b> → <b>{p.to}</b> 경량 전환 <b>{p.switchPct}%</b>
          </div>
          <div>
            유저 단위 강등: <b>{p.users.length}명</b>
            {p.users.length > 0 && (
              <span className="text-muted">
                {' '}
                (
                {p.users
                  .slice(0, 6)
                  .map((u) => `user_${u.short}`)
                  .join(', ')}
                {p.users.length > 6 ? ' …' : ''})
              </span>
            )}{' '}
            · 월말 자동 복구
          </div>
        </div>
        <div className="flex gap-1 border-b border-line px-6">
          {(
            [
              ['litellm', 'litellm-config.yaml'],
              ['webhook', '웹훅 페이로드'],
              ['notice', '고객 공지 문구'],
            ] as const
          ).map(([k, l]) => (
            <button
              key={k}
              type="button"
              onClick={() => {
                setTab(k);
                setCopied(false);
              }}
              className={cx(
                '-mb-px border-b-2 px-3 py-2 text-[13px]',
                tab === k
                  ? 'border-ink font-semibold text-ink'
                  : 'border-transparent text-muted hover:text-ink',
              )}
            >
              {l}
            </button>
          ))}
        </div>
        <div className="relative min-h-0 flex-1 overflow-auto bg-canvas">
          <button
            type="button"
            onClick={async () => {
              await navigator.clipboard?.writeText(text);
              setCopied(true);
            }}
            className="absolute top-3 right-3 inline-flex items-center gap-1 rounded-md border border-line bg-white px-2 py-1 text-[12px] hover:bg-slate-50"
          >
            {copied ? <Check className="size-3.5 text-positive" /> : <Copy className="size-3.5" />}
            {copied ? '복사됨' : '복사'}
          </button>
          <pre className="p-6 pr-20 font-mono text-[12px] leading-relaxed whitespace-pre-wrap text-ink">
            {text}
          </pre>
        </div>
      </aside>
    </div>
  );
}

export function ApplyRulesButton({ event = 'mp:apply-rules' }: { event?: string }) {
  return (
    <button
      type="button"
      onClick={() => window.dispatchEvent(new Event(event))}
      className="inline-flex h-9 shrink-0 items-center rounded-lg bg-ink px-3 text-[13px] font-semibold whitespace-nowrap text-white hover:bg-slate-800 sm:px-4"
    >
      규칙 적용
    </button>
  );
}
