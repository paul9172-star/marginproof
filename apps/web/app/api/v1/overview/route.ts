import { getOverview } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { db } from '@/lib/data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /v1/overview — 전사 종합 KPI·차트·예측·서비스 표 */
export async function GET() {
  const o = await getOverview(await db());
  return NextResponse.json({
    ...o,
    services: o.services.map(({ dailyMicros, ...s }) => ({ ...s, dailyMicros })),
  });
}
