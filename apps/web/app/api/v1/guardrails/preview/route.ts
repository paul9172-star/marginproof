import { previewGuardrail } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { requireSameOrigin } from '@/lib/csrf';
import { db } from '@/lib/data';
import { clientIp, LIMITS, rateLimit, readJson } from '@/lib/http';

export const runtime = 'nodejs';

/** POST /v1/guardrails/preview — 저장 전 미리보기: 이 규칙이면 이번 달 언제 무엇이 발동했을지 */
export async function POST(req: Request) {
  const denied = requireSameOrigin(req);
  if (denied) return denied;
  // 편집기가 입력할 때마다 부르므로 넉넉하게
  const limited = await rateLimit('preview', clientIp(req), LIMITS.write.perMinute * 5);
  if (limited) return limited.res;
  const read = await readJson(req, LIMITS.write.maxBytes);
  if (!read.ok) return read.res;
  const r = await previewGuardrail(await db(), read.value);
  return r.ok ? NextResponse.json(r) : NextResponse.json({ errors: r.errors }, { status: 400 });
}
