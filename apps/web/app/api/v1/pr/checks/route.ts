import { getPrChecks } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { db } from '@/lib/data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /v1/pr/checks — PR별 예측 이력 + 보정 리포트(예측 vs 배포 후 실측) */
export async function GET() {
  return NextResponse.json(await getPrChecks(await db()));
}
