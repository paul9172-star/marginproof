import { getTraceProfile } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { db } from '@/lib/data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /v1/profiles/:service — PR 봇이 예측 보정에 쓰는 실측 trace 프로파일 */
export async function GET(_req: Request, { params }: { params: Promise<{ service: string }> }) {
  const { service } = await params;
  const p = await getTraceProfile(await db(), service);
  return p ? NextResponse.json(p) : NextResponse.json({ error: 'no profile' }, { status: 404 });
}
