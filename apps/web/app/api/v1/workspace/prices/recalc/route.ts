import { recalcCosts } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { requireAdminSameOrigin } from '@/lib/admin-auth';
import { clientIp, rateLimit } from '@/lib/http';
import { T, wsOrError } from '../../_util';

export const runtime = 'nodejs';

/** POST /v1/workspace/prices/recalc — 바뀐 단가로 저장된 호출 금액을 다시 계산 */
export async function POST(req: Request): Promise<Response> {
  const denied = requireAdminSameOrigin(req);
  if (denied) return denied;
  const limited = await rateLimit('recalc', clientIp(req), 10);
  if (limited) return limited.res;
  const ws = await wsOrError();
  if (!ws.ok) return ws.error;
  return NextResponse.json(await recalcCosts(ws.d, T));
}
