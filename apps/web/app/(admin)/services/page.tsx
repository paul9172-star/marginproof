import { getCtx, getServiceSummaries } from '@marginproof/db';
import { Badge, num, ProgressBar, pct, unitWon, won } from '@marginproof/ui';
import Link from 'next/link';
import { PerCallBadge } from '@/components/PerCallBadge';
import { Toolbar } from '@/components/Toolbar';
import { db } from '@/lib/data';

export const dynamic = 'force-dynamic';

export default async function ServicesPage() {
  const d = await db();
  const ctx = await getCtx(d);
  const svcs = await getServiceSummaries(d, ctx);
  return (
    <>
      <Toolbar section="서비스별 원가" page="전체 서비스" from={ctx.from} to={ctx.to} />
      <div className="grid grid-cols-1 gap-4 px-4 py-5 sm:px-8 sm:py-6 lg:grid-cols-3">
        {svcs.map((s) => (
          <Link
            key={s.slug}
            href={`/services/${s.slug}`}
            className="group rounded-lg border border-line bg-white p-4 transition-colors sm:p-6 hover:border-slate-300"
          >
            <div className="flex items-center justify-between">
              <div className="text-[15px] font-semibold text-ink group-hover:text-accent">{s.name}</div>
              <Badge tone={s.kind === 'internal' ? 'neutral' : 'info'}>
                {s.kind === 'internal' ? '사내 AX' : '대고객'}
              </Badge>
            </div>
            <div className="mt-1 text-[12px] text-muted">
              {s.modelLabel} · {s.ownerTeam} · 업무 {num(s.traces)}건
            </div>
            <div className="mt-5 grid grid-cols-2 gap-4">
              <div>
                <div className="flex items-center gap-1.5 text-[12px] text-muted">
                  건당 원가
                  {s.perCallTraces > 0 && <PerCallBadge share={s.traces ? s.perCallTraces / s.traces : 1} />}
                </div>
                <div className="mt-1 text-[24px] font-bold tabular-nums">{unitWon(s.unitCostKrw)}</div>
              </div>
              <div>
                <div className="text-[12px] text-muted">
                  {s.marginPct === null
                    ? s.kind === 'customer'
                      ? 'AI 원가 차감 마진'
                      : '수락률'
                    : 'AI 원가 차감 마진'}
                </div>
                <div
                  className={`mt-1 text-[24px] font-bold tabular-nums ${s.marginPct !== null && s.marginPct < 0 ? 'text-loss' : 'text-positive'}`}
                >
                  {s.marginPct === null ? (
                    s.kind === 'customer' ? (
                      <span className="text-[14px] font-medium text-slate-500">매출 미등록</span>
                    ) : (
                      pct(s.acceptancePct, 0)
                    )
                  ) : (
                    pct(s.marginPct)
                  )}
                </div>
              </div>
            </div>
            <div className="mt-5 text-[12px] text-muted">
              월 누적 {won(s.monthCostKrw)} · 월말 예상 {won(s.forecastKrw)}
            </div>
            <div className="mt-2 flex items-center gap-3">
              <ProgressBar value={s.burnPct} label="예상 소진율" />
              <span
                className={`text-[12px] tabular-nums ${(s.burnPct ?? 0) >= 100 ? 'font-semibold text-loss' : 'text-muted'}`}
              >
                {pct(s.burnPct)}
              </span>
            </div>
          </Link>
        ))}
      </div>
    </>
  );
}
