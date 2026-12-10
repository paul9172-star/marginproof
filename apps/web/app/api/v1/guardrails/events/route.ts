import { getGuardrailEvents } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { db } from '@/lib/data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /v1/guardrails/events — 발동 이력 */
export async function GET() {
  return NextResponse.json({ events: await getGuardrailEvents(await db()) });
}
