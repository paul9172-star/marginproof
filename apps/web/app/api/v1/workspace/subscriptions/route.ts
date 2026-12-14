import { importSubscriptions } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { requireAdminSameOrigin } from '@/lib/admin-auth';
import { T, writeBody, wsOrError } from '../_util';

export const runtime = 'nodejs';

/**
 * POST /v1/workspace/subscriptions {rows: [{userRef, service, plan, feeKrw, billingPeriod?, startedAt?, status?, seats?}], mode?: 'replace'|'append'}
 * userRef는 브라우저에서 SDK와 같은 salt로 HMAC 한 64자 hex — 원문 유저 ID는 서버에 오지 않는다.
 */
export async function POST(req: Request): Promise<Response> {
  const denied = requireAdminSameOrigin(req);
  if (denied) return denied;
  const w = await writeBody(req, 40_000_000);
  if (!w.ok) return w.error;
  const ws = await wsOrError();
  if (!ws.ok) return ws.error;
  const b = (w.body ?? {}) as { rows?: unknown; mode?: string };
  const mode = b.mode === 'append' ? 'append' : 'replace';
  const r = await importSubscriptions(ws.d, T, b.rows, mode);
  return NextResponse.json(r, {
    status: r.accepted > 0 || (Array.isArray(b.rows) && b.rows.length === 0) ? 200 : 400,
  });
}
