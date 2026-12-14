import { getCtx, getRoi, getServiceDetail } from '@marginproof/db';
import { STEP_LABEL } from '@marginproof/demo-data';
import {
  Badge,
  Card,
  cx,
  exactWon,
  InfoDot,
  num,
  pct,
  Table,
  Td,
  Th,
  tokens,
  unitWon,
  won,
} from '@marginproof/ui';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { HistogramChart, UnitTrendChart } from '@/components/MiniCharts';
import { RoiCard } from '@/components/RoiCard';
import { Toolbar } from '@/components/Toolbar';
import { db, serviceOptions } from '@/lib/data';

export const dynamic = 'force-dynamic';

export default async function ServiceDetailPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const d = await db();
  const ctx = await getCtx(d);
  const detail = await getServiceDetail(d, slug, ctx);
  if (!detail) notFound();
  const options = await serviceOptions(d);
  const roi = detail.service.kind === 'internal' ? await getRoi(d, slug, ctx) : null;
  const { service: s, unit, steps, leak, modelMix, trend, distribution, samples } = detail;
  const topStep = [...steps].sort((a, b) => b.share - a.share)[0];
  const wasteKrw = leak.failedKrw + leak.abortedKrw;

  return (
    <>
      <Toolbar
        section="서비스별 원가"
        page={s.name}
        from={ctx.from}
        to={ctx.to}
        extra={
          <div className="hidden items-center rounded-lg border border-line p-0.5 2xl:flex">
            {options.map((o) => (
              <Link
                key={o.slug}
                href={`/services/${o.slug}`}
                className={cx(
                  'rounded-md px-2.5 py-1.5 text-[12px]',
                  o.slug === slug ? 'bg-slate-100 font-semibold text-ink' : 'text-slate-500 hover:text-ink',
                )}
              >
                {o.name}
              </Link>
            ))}
          </div>
        }
      />
      <div className="space-y-6 px-4 py-5 sm:px-8 sm:py-6">
        {/* 서비스 헤더 */}
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-[13px] text-muted">
          <Badge tone={s.kind === 'internal' ? 'neutral' : 'info'}>
            {s.kind === 'internal' ? '사내 AX' : '대고객'}
          </Badge>
          <span>
            주력 모델 <b className="font-medium text-ink">{s.modelLabel}</b>
          </span>
          <span>
            소유 팀 <b className="font-medium text-ink">{s.ownerTeam}</b>
          </span>
          <span>
            성공 기준{' '}
            <code className="rounded bg-canvas px-1.5 py-0.5 text-[12px] text-ink">{s.qualityRule}</code>
          </span>
          <span>
            기간 {ctx.from} ~ {ctx.to}
          </span>
        </div>

        {/* 업무 1건 원가 */}
        <Card
          title={
            <span className="inline-flex items-center gap-2">
              업무 1건 원가{' '}
              <InfoDot text="업무 1건 = trace 1개(사용자가 의도한 일 1건). 그 trace에 속한 모든 LLM 호출 비용의 합입니다." />
            </span>
          }
          action={
            <span className="text-[12px] text-muted">
              표본 업무 {num(unit.traces)}건 · 성공 {num(unit.successTraces)}건
            </span>
          }
        >
          {s.perCallTraces > 0 && (
            <p
              role="note"
              className="mb-5 rounded-md border border-amber-200 bg-amber-50/70 px-3 py-2 text-[12px] leading-relaxed text-amber-900"
            >
              <b className="font-semibold">호출 기준 포함</b> — 이번 기간 업무 {num(s.traces)}건 중{' '}
              {num(s.perCallTraces)}건은 trace_id 없는 CSV에서 와서 호출 1건을 업무 1건으로 셌습니다. 한
              업무에 AI를 여러 번 부른다면 실제 업무 1건 원가는 아래보다 높습니다.{' '}
              <a href="/settings#check" className="font-semibold underline underline-offset-2">
                연동 확인
              </a>
            </p>
          )}
          <div className="grid grid-cols-2 gap-6 md:grid-cols-4">
            {[
              { k: '평균', v: unit.avgKrw, sub: '총원가 ÷ 업무 수' },
              { k: 'p50 (중앙값)', v: unit.p50Krw, sub: 'nearest-rank' },
              {
                k: 'p95',
                v: unit.p95Krw,
                sub: unit.p95Reference ? '표본 100건 미만 — 참고용' : '상위 5% 경계',
              },
              { k: '성공 1건당', v: unit.perSuccessKrw, sub: '총원가 ÷ 품질 기준 통과 수' },
            ].map((x) => (
              <div key={x.k}>
                <div className="text-[12px] text-muted">{x.k}</div>
                <div
                  className="mt-1 text-[26px] font-bold tracking-tight tabular-nums"
                  title={`정확값 ${exactWon(x.v)}`}
                >
                  {unitWon(x.v)}
                </div>
                <div className="mt-0.5 text-[12px] text-muted">
                  {exactWon(x.v)} · {x.sub}
                </div>
              </div>
            ))}
          </div>
          {unit.baseShapeKrw !== null && (
            <p className="mt-5 rounded-md bg-canvas px-3 py-2 text-[12px] text-muted">
              기본형 1건(재시도·실패·중단 없음) ={' '}
              <b className="font-medium text-ink">{exactWon(unit.baseShapeKrw)}</b>. 평균이 기본형보다 높은
              만큼이 재시도·실패로 새는 돈이고, 성공 1건당 원가는 실패·중단 업무의 비용까지 성공 건에 얹은
              값입니다.
            </p>
          )}
        </Card>

        {roi && roi.total > 0 && (
          <Card
            title="행동 기반 ROI — 수락 이벤트"
            action={<span className="text-[12px] text-muted">SDK accept() · POST /api/v1/acceptance</span>}
          >
            <RoiCard slug={slug} roi={roi} />
          </Card>
        )}

        <div className="grid grid-cols-1 gap-6 xl:grid-cols-5">
          {/* 단계별 워터폴 */}
          <Card title="단계별 원가 비중" className="xl:col-span-3">
            <div className="space-y-4">
              {steps.map((st) => (
                <div key={st.step}>
                  <div className="flex items-baseline justify-between text-[13px]">
                    <span className="font-medium text-ink">
                      {STEP_LABEL[st.step] ?? st.step}
                      {topStep && st.step === topStep.step && steps.length > 1 && (
                        <span className="ml-2 text-[11px] font-semibold text-accent">
                          ← 여기부터 줄이세요
                        </span>
                      )}
                    </span>
                    <span className="tabular-nums text-muted">
                      건당 {exactWon(st.perTraceKrw)} ·{' '}
                      <b className="font-semibold text-ink">{pct(st.share * 100)}</b>
                    </span>
                  </div>
                  <div className="mt-1.5 h-2 w-full rounded-full bg-slate-100">
                    <div
                      className="h-2 rounded-full bg-accent"
                      style={{ width: `${Math.max(1, st.share * 100)}%` }}
                    />
                  </div>
                  <div className="mt-1 text-[11px] text-muted">
                    호출 {num(st.calls)}회 · 입력 {tokens(st.inputTokens)} · 출력 {tokens(st.outputTokens)}{' '}
                    토큰 · 단계 p95 {exactWon(st.p95PerTraceKrw)}
                  </div>
                </div>
              ))}
            </div>
          </Card>

          {/* 누수 분해 */}
          <Card
            title={
              <span className="inline-flex items-center gap-2">
                누수 분해{' '}
                <InfoDot text="정상 + 실패 호출 + 재시도 + 스트리밍 중단 = 총원가 (배타적 분류, 테스트로 강제)" />
              </span>
            }
            className="xl:col-span-2"
          >
            <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
              {[
                { v: leak.normalKrw, c: 'bg-accent' },
                { v: leak.retryKrw, c: 'bg-blue-300' },
                { v: leak.failedKrw, c: 'bg-loss' },
                { v: leak.abortedKrw, c: 'bg-red-300' },
              ].map((x, i) => (
                <div
                  key={i}
                  className={x.c}
                  style={{ width: `${(x.v / Math.max(leak.totalKrw, 1)) * 100}%` }}
                />
              ))}
            </div>
            <dl className="mt-4 divide-y divide-line text-[13px]">
              {[
                { k: '정상 호출', v: leak.normalKrw, dot: 'bg-accent', d: '실패 없이 끝난 호출' },
                {
                  k: '재시도(재처리)',
                  v: leak.retryKrw,
                  dot: 'bg-blue-300',
                  d: `업무의 ${pct(leak.retryRatePct)}가 한 번 이상 재시도`,
                },
                {
                  k: '실패 호출',
                  v: leak.failedKrw,
                  dot: 'bg-loss',
                  d: '결과 없이 청구된 첫 시도(타임아웃·레이트리밋)',
                },
                {
                  k: '스트리밍 중단',
                  v: leak.abortedKrw,
                  dot: 'bg-red-300',
                  d: `업무의 ${pct(leak.abortRatePct)} — 창을 닫아도 생성분은 청구`,
                },
              ].map((x) => (
                <div key={x.k} className="grid grid-cols-[1fr_auto] gap-x-4 py-2.5">
                  <dt className="flex items-center gap-2 font-medium text-ink">
                    <span className={`size-2 rounded-full ${x.dot}`} aria-hidden />
                    {x.k}
                  </dt>
                  <dd className="text-right font-medium tabular-nums">{won(x.v)}</dd>
                  <dd className="mt-0.5 pl-4 text-[11px] text-muted">{x.d}</dd>
                  <dd className="mt-0.5 text-right text-[11px] text-muted tabular-nums">
                    {pct((x.v / Math.max(leak.totalKrw, 1)) * 100)}
                  </dd>
                </div>
              ))}
            </dl>
            <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-[12px] text-red-700">
              ▼ 결과 없이 나간 돈(실패 + 중단) {won(wasteKrw)} · 월 환산 약{' '}
              {won((wasteKrw * ctx.monthDays) / ctx.elapsedDays)}
            </p>
          </Card>
        </div>

        <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
          <Card title="건당 원가 주간 추세(일별)">
            <UnitTrendChart data={trend} />
          </Card>
          <Card
            title="업무 1건 원가 분포"
            action={<span className="text-[12px] text-muted">평균만 보면 꼬리가 사라집니다</span>}
          >
            <HistogramChart data={distribution} label="업무 1건 원가 분포 히스토그램" />
          </Card>
        </div>

        <Card title="모델 믹스" padded={false}>
          <Table>
            <thead>
              <tr>
                <Th>모델</Th>
                <Th align="right">호출 수</Th>
                <Th align="right">입력 토큰</Th>
                <Th align="right">출력 토큰</Th>
                <Th align="right">비용</Th>
                <Th align="right">비중</Th>
              </tr>
            </thead>
            <tbody>
              {modelMix.map((m) => (
                <tr key={m.model}>
                  <Td className="font-medium">{m.label}</Td>
                  <Td align="right">{num(m.calls)}</Td>
                  <Td align="right">{tokens(m.inputTokens)}</Td>
                  <Td align="right">{tokens(m.outputTokens)}</Td>
                  <Td align="right">{won(m.costKrw)}</Td>
                  <Td align="right">{pct(m.share * 100)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>

        <Card
          title={`trace 표본 — ${ctx.to} 최근 20건`}
          action={<Badge tone="muted">메타데이터만 · 원문 없음</Badge>}
          padded={false}
        >
          <Table>
            <thead>
              <tr>
                <Th>시각</Th>
                <Th>trace_id</Th>
                <Th>유저</Th>
                <Th>상태</Th>
                <Th align="right">호출</Th>
                <Th align="right">재시도</Th>
                <Th align="right">입력/출력 토큰</Th>
                <Th align="right">지연 합</Th>
                <Th align="right">비용</Th>
              </tr>
            </thead>
            <tbody>
              {samples.map((t) => (
                <tr key={t.traceUid}>
                  <Td className="text-muted">{t.startedAt.slice(11, 19)}</Td>
                  <Td mono>{t.traceUid}</Td>
                  <Td className="text-muted">{t.userShort ? `user_${t.userShort} · ${t.plan}` : '—'}</Td>
                  <Td>
                    <Badge tone={t.status === 'ok' ? 'neutral' : 'loss'}>{t.status}</Badge>
                  </Td>
                  <Td align="right">{t.calls}</Td>
                  <Td align="right" className={t.retries ? 'text-loss' : 'text-muted'}>
                    {t.retries}
                  </Td>
                  <Td align="right" className="text-muted">
                    {num(t.inputTokens)} / {num(t.outputTokens)}
                  </Td>
                  <Td align="right" className="text-muted">
                    {(t.latencyMs / 1000).toFixed(1)}s
                  </Td>
                  <Td align="right">{exactWon(t.costKrw)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      </div>
    </>
  );
}
