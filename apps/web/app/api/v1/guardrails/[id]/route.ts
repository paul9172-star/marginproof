import { type DB, rebuildGuardrailEvents, saveGuardrailRule } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { demoCopyLimitResponse, requireDemoWriteAccess, writableDb } from '@/lib/data';
import { clientIp, LIMITS, rateLimit, readJson } from '@/lib/http';

export const runtime = 'nodejs';

/** PATCH /v1/guardrails/:id — 규칙 수정 → 이번 달 발동 이력 재계산 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireDemoWriteAccess(req);
  if (denied) return denied;
  const limited = await rateLimit('write', clientIp(req), LIMITS.write.perMinute);
  if (limited) return limited.res;
  const read = await readJson(req, LIMITS.write.maxBytes);
  if (!read.ok) return read.res;
  const { id } = await params;
  let d: DB;
  try {
    d = await writableDb(req);
  } catch (e) {
    const limited = demoCopyLimitResponse(e);
    if (limited) return limited;
    throw e;
  }
  const r = await saveGuardrailRule(d, read.value, Number(id));
  if (!r.ok) return NextResponse.json({ errors: r.errors }, { status: r.notFound ? 404 : 400 });
  const events = await rebuildGuardrailEvents(d);
  return NextResponse.json({ ...r, events });
}
