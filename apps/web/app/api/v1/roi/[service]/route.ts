import { getRoi } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { db } from '@/lib/data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /v1/roi/:service — 행동 기반 ROI(수락률·재작업 강도·추정 절감) */
export async function GET(_req: Request, { params }: { params: Promise<{ service: string }> }) {
  const { service } = await params;
  const r = await getRoi(await db(), service);
  return r ? NextResponse.json(r) : NextResponse.json({ error: 'not found' }, { status: 404 });
}
