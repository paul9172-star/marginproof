import { getServiceDetail } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { db } from '@/lib/data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /v1/services/:slug — 단계·누수 분해·분포·trace 표본(메타데이터만) */
export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const d = await getServiceDetail(await db(), slug);
  return d ? NextResponse.json(d) : NextResponse.json({ error: 'not found' }, { status: 404 });
}
