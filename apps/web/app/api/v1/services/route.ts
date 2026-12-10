import { getServiceSummaries } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { db } from '@/lib/data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /v1/services — 서비스 목록·건당 원가 */
export async function GET() {
  return NextResponse.json({ services: await getServiceSummaries(await db()) });
}
