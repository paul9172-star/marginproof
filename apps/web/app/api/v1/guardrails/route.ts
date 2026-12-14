import { getGuardrailRules, rebuildGuardrailEvents, saveGuardrailRule } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { requireAdminSameOrigin } from '@/lib/admin-auth';
import { db } from '@/lib/data';
import { clientIp, LIMITS, rateLimit, readJson } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /v1/guardrails — 규칙 목록 */
export async function GET() {
  return NextResponse.json({ rules: await getGuardrailRules(await db()) });
}

/** POST /v1/guardrails — 규칙 생성(검증·감사 로그) */
export async function POST(req: Request) {
  const denied = requireAdminSameOrigin(req);
  if (denied) return denied;
  const limited = rateLimit('write', clientIp(req), LIMITS.write.perMinute);
  if (limited) return limited.res;
  const read = await readJson(req, LIMITS.write.maxBytes);
  if (!read.ok) return read.res;
  const d = await db();
  const r = await saveGuardrailRule(d, read.value, null);
  if (!r.ok) return NextResponse.json({ errors: r.errors }, { status: 400 });
  await rebuildGuardrailEvents(d);
  return NextResponse.json(r, { status: 201 });
}
