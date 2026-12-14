import { listPrices, resetPrice, upsertPrice } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { requireAdminSameOrigin } from '@/lib/admin-auth';
import { clientIp, LIMITS, rateLimit } from '@/lib/http';
import { T, writeBody, wsOrError } from '../_util';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /v1/workspace/prices — 지금 적용되는 단가(USD/1M 토큰) */
export async function GET(req: Request): Promise<Response> {
  const denied = requireAdminSameOrigin(req);
  if (denied) return denied;
  const ws = await wsOrError();
  if (!ws.ok) return ws.error;
  return NextResponse.json({ prices: await listPrices(ws.d, T) });
}

/** PUT /v1/workspace/prices {provider, model, effectiveFrom, input, output, cachedInput?, cacheWrite?, label?, note?} */
export async function PUT(req: Request): Promise<Response> {
  const denied = requireAdminSameOrigin(req);
  if (denied) return denied;
  const w = await writeBody(req);
  if (!w.ok) return w.error;
  const ws = await wsOrError();
  if (!ws.ok) return ws.error;
  const r = await upsertPrice(ws.d, T, w.body);
  if (!r.ok) return NextResponse.json({ errors: r.errors }, { status: 400 });
  return NextResponse.json({ ok: true, prices: await listPrices(ws.d, T) });
}

/** DELETE /v1/workspace/prices?model= — 내가 고친 단가를 지우고 기본값으로 */
export async function DELETE(req: Request): Promise<Response> {
  const denied = requireAdminSameOrigin(req);
  if (denied) return denied;
  const limited = await rateLimit('workspace', clientIp(req), LIMITS.write.perMinute * 2);
  if (limited) return limited.res;
  const ws = await wsOrError();
  if (!ws.ok) return ws.error;
  const model = new URL(req.url).searchParams.get('model') ?? '';
  if (!model) return NextResponse.json({ error: 'model이 필요합니다' }, { status: 400 });
  await resetPrice(ws.d, T, model);
  return NextResponse.json({ ok: true, prices: await listPrices(ws.d, T) });
}
