import { type DB, getGuardrailRules, rebuildGuardrailEvents, saveGuardrailRule } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { db, demoCopyLimitResponse, requireDemoWriteAccess, writableDb } from '@/lib/data';
import { clientIp, LIMITS, rateLimit, readJson } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /v1/guardrails — 규칙 목록 */
export async function GET() {
  return NextResponse.json({ rules: await getGuardrailRules(await db()) });
}

/** POST /v1/guardrails — 규칙 생성(검증·감사 로그) */
export async function POST(req: Request) {
  const denied = await requireDemoWriteAccess(req);
  if (denied) return denied;
  const limited = await rateLimit('write', clientIp(req), LIMITS.write.perMinute);
  if (limited) return limited.res;
  const read = await readJson(req, LIMITS.write.maxBytes);
  if (!read.ok) return read.res;
  let d: DB;
  try {
    d = await writableDb(req);
  } catch (e) {
    const limited = demoCopyLimitResponse(e);
    if (limited) return limited;
    throw e;
  }
  const r = await saveGuardrailRule(d, read.value, null);
  if (!r.ok) return NextResponse.json({ errors: r.errors }, { status: 400 });
  await rebuildGuardrailEvents(d);
  return NextResponse.json(r, { status: 201 });
}
