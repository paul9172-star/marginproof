import { getOverview } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { db } from '@/lib/data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /v1/forecast — 전사·서비스별 월말 예측(p10/p50/p90 + 추세). 구간 근거: docs/spec/08-forecast-backtest.md */
export async function GET() {
  const o = await getOverview(await db());
  return NextResponse.json({
    method: o.kpi.forecastMethod,
    elapsed_days: o.range.elapsedDays,
    month_days: o.range.monthDays,
    company: {
      p50: o.kpi.forecastKrw,
      p10: o.kpi.forecastBandKrw?.[0] ?? null,
      p90: o.kpi.forecastBandKrw?.[1] ?? null,
      trend: o.kpi.forecastTrend,
    },
    services: o.services.map((s) => ({
      slug: s.slug,
      p50: s.forecastKrw,
      p10: s.forecastBandKrw?.[0] ?? null,
      p90: s.forecastBandKrw?.[1] ?? null,
      trend: s.forecastTrend,
    })),
  });
}
