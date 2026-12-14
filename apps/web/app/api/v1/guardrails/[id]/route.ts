import { rebuildGuardrailEvents, saveGuardrailRule } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { requireAdminSameOrigin } from '@/lib/admin-auth';
import { db } from '@/lib/data';
import { clientIp, LIMITS, rateLimit, readJson } from '@/lib/http';

export const runtime = 'nodejs';

/** PATCH /v1/guardrails/:id — 규칙 수정 → 이번 달 발동 이력 재계산 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = requireAdminSameOrigin(req);
  if (denied) return denied;
  const limited = rateLimit('write', clientIp(req), LIMITS.write.perMinute);
  if (limited) return limited.res;
  const read = await readJson(req, LIMITS.write.maxBytes);
  if (!read.ok) return read.res;
  const { id } = await params;
  const d = await db();
  const r = await saveGuardrailRule(d, read.value, Number(id));
  if (!r.ok) return NextResponse.json({ errors: r.errors }, { status: r.notFound ? 404 : 400 });
  const events = await rebuildGuardrailEvents(d);
  return NextResponse.json({ ...r, events });
}
