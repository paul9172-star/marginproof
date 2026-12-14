import { getOverview } from '@marginproof/db';
import {
  Badge,
  Card,
  exactWon,
  KpiCard,
  num,
  ProgressBar,
  pct,
  Table,
  Td,
  Th,
  unitWon,
  won,
} from '@marginproof/ui';
import { DailyCostChart } from '@/components/DailyCostChart';
import { PerCallBadge } from '@/components/PerCallBadge';
import { RowLink } from '@/components/RowLink';
import { Toolbar } from '@/components/Toolbar';
import { db } from '@/lib/data';

export const dynamic = 'force-dynamic';

export default async function OverviewPage() {
  const o = await getOverview(await db());
  const k = o.kpi;
  const range = `${o.range.from.slice(5).replace('-', '.')}–${o.range.to.slice(5).replace('-', '.')}`;
  return (
    <>
      <Toolbar section="전사 종합" page="개요" from={o.range.from} to={o.range.to} />
      <div className="space-y-6 px-4 py-5 sm:px-8 sm:py-6">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
          <KpiCard
            label="이번 달 누적 비용"
            value={won(k.costKrw)}
            hint="해당 기간 모든 업무(trace) 원가 합 × 환율. 확정 청구서가 아니라 단가표(정가) 기준 추정입니다."
            sub={
              <>
                일평균 {won(k.avgDailyKrw)} · {o.range.elapsedDays}/{o.range.monthDays}일 경과
              </>
            }
            href="#daily"
          />
          <KpiCard
            label="월말 예상 청구액"
            value={k.forecastKrw === null ? '예측 보류' : won(k.forecastKrw)}
            hint={
              k.forecastBandKrw
                ? `선형 예측(누적 ÷ ${o.range.elapsedDays}일 × ${o.range.monthDays}일). 관측 28일 미만이라 요일 계수 미적용. p10~p90: ${won(k.forecastBandKrw[0])} ~ ${won(k.forecastBandKrw[1])}${k.forecastTrend ? ` · ${k.forecastTrend === 'up' ? '증가' : '감소'} 추세 감지 — 구간을 추세 쪽으로 넓혔습니다` : ''}`
                : '경과 2일 이하는 예측하지 않습니다.'
            }
            sub={
              <>
                {k.budgetKrw ? (
                  <>
                    예산 {won(k.budgetKrw)} 대비{' '}
                    <span className="font-semibold text-accent">{pct(k.projectedBurnPct)}</span>
                    <span className="text-slate-500"> (예상 소진율)</span>
                  </>
                ) : (
                  <span className="text-slate-500">전사 예산 미설정(설정 → 워크스페이스)</span>
                )}
                {k.forecastTrend && (
                  <span className="ml-1.5 inline-block rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap text-amber-700">
                    {k.forecastTrend === 'up' ? '↑ 증가 추세' : '↓ 감소 추세'}
                  </span>
                )}
              </>
            }
            href="/budget"
          />
          <KpiCard
            label="전사 평균 AI 원가 차감 마진"
            value={pct(k.aiMarginPct)}
            tone={k.aiMarginPct !== null && k.aiMarginPct < 0 ? 'loss' : 'positive'}
            hint="구독 매출에서 AI 비용(월말 예상)만 뺀 뒤 남는 비율. 매출 100원에 AI 비용이 39원이면 61%. 서버비·인건비·결제수수료는 빼지 않아 실제 이익률보다 높게 나옵니다. 대고객 서비스만 포함."
            sub={
              k.customerRevenueKrw > 0 ? (
                <>매출 {won(k.customerRevenueKrw)} · 변동원가 기준</>
              ) : (
                <span className="text-slate-500">구독 매출 미등록(설정 → 구독 매출)</span>
              )
            }
            href="#services"
          />
          <KpiCard
            label="적자 유저"
            value={`${num(k.deficitUsers)}명`}
            hint="월말 예상 AI 원가가 구독료를 넘고, 그 상태가 3일 연속이며, 최소 표본(30일 환산 20콜·₩1,000)과 가입 7일 유예를 통과한 유저."
            sub={
              k.customerRevenueKrw > 0 ? (
                <span className={k.deficitUsers > 0 ? 'text-loss' : 'text-slate-500'}>
                  강등 시 {num(k.recoverableUsers)}명 흑자 전환 · 판정 보류 {num(k.pendingUsers)}명 별도
                </span>
              ) : (
                <span className="text-slate-500">구독 매출을 넣으면 유저별로 판정합니다</span>
              )
            }
            href="/users?state=deficit"
          />
        </div>

        <Card title="일별 AI 원가 추이 및 월말 예측" id="daily" action={<Badge tone="muted">일별</Badge>}>
          <DailyCostChart data={o.daily} elapsedDays={o.range.elapsedDays} />
        </Card>

        <Card
          id="services"
          title="서비스별 원가 및 마진 현황"
          padded={false}
          action={
            <span className="text-[12px] text-muted">
              태깅 누락 {pct(k.taggingMissingPct)} · 단가 미등록 {num(k.unpricedCalls)}건
            </span>
          }
        >
          <Table>
            <thead>
              <tr>
                <Th>서비스명</Th>
                <Th>주력 모델</Th>
                <Th align="right">건당 원가</Th>
                <Th align="right">월 누적 비용 ({range})</Th>
                <Th align="right">월말 예상</Th>
                <Th align="right">AI 원가 차감 마진 / 수락률</Th>
                <Th className="w-[220px]">예상 소진율</Th>
              </tr>
            </thead>
            <tbody>
              {o.services.map((s) => (
                <RowLink key={s.slug} href={`/services/${s.slug}`} label={`${s.name} 상세 보기`}>
                  <Td className="font-medium">
                    {s.name}
                    {s.kind === 'internal' && <span className="ml-2 text-[11px] text-muted">사내</span>}
                  </Td>
                  <Td className="text-slate-600">{s.modelLabel}</Td>
                  <Td align="right">
                    <span title={`정확값 ${exactWon(s.unitCostKrw)} (업무 ${num(s.traces)}건 평균)`}>
                      {unitWon(s.unitCostKrw)}
                    </span>
                    {s.perCallTraces > 0 && (
                      <PerCallBadge share={s.traces ? s.perCallTraces / s.traces : 1} className="ml-1.5" />
                    )}
                  </Td>
                  <Td align="right">{won(s.monthCostKrw)}</Td>
                  <Td align="right" className="text-slate-600">
                    {won(s.forecastKrw)}
                  </Td>
                  <Td align="right">
                    {s.marginPct === null ? (
                      s.kind === 'customer' ? (
                        <span className="text-slate-500">매출 미등록</span>
                      ) : (
                        <span className="text-slate-600">수락률 {pct(s.acceptancePct, 0)}</span>
                      )
                    ) : s.marginPct < 0 ? (
                      <Badge tone="loss">▼ {pct(s.marginPct)}</Badge>
                    ) : (
                      <span className="text-positive">+{pct(s.marginPct)}</span>
                    )}
                  </Td>
                  <Td>
                    <div className="flex items-center gap-3">
                      <span
                        className={`w-14 text-right tabular-nums ${(s.burnPct ?? 0) >= 100 ? 'font-semibold text-loss' : ''}`}
                      >
                        {pct(s.burnPct, 1)}
                      </span>
                      <ProgressBar value={s.burnPct} label={`${s.name} 예상 소진율`} />
                    </div>
                  </Td>
                </RowLink>
              ))}
            </tbody>
          </Table>
          <p className="px-6 py-3 text-[12px] leading-relaxed text-muted">
            월 누적 비용은 KPI의 “이번 달 누적”과 같은 기간({range})입니다. 예상 소진율 = 월말 예상 ÷ 월 예산.
            서비스별 금액은 각각 원 단위로 환산해 합계와 최대 ±2원 차이가 날 수 있습니다. 환율 1 USD = ₩
            {num(o.usdKrw)}.
          </p>
        </Card>
      </div>
    </>
  );
}
