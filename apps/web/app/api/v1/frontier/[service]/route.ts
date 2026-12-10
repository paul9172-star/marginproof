import { getFrontier } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { db } from '@/lib/data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /v1/frontier/:service — 비용-품질 프론티어 */
export async function GET(_req: Request, { params }: { params: Promise<{ service: string }> }) {
  const { service } = await params;
  const f = await getFrontier(await db(), service);
  return f ? NextResponse.json(f) : NextResponse.json({ error: 'no eval data' }, { status: 404 });
}
