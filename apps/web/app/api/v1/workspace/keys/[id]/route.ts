import { revokeApiKey } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { requireAdminSameOrigin } from '@/lib/admin-auth';
import { clientIp, LIMITS, rateLimit } from '@/lib/http';
import { T, wsOrError } from '../../_util';

export const runtime = 'nodejs';

/** DELETE /v1/workspace/keys/:id — 폐기(이 키로 오는 수집은 401) */
export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const denied = requireAdminSameOrigin(req);
  if (denied) return denied;
  const limited = await rateLimit('workspace', clientIp(req), LIMITS.write.perMinute * 2);
  if (limited) return limited.res;
  const ws = await wsOrError();
  if (!ws.ok) return ws.error;
  const id = Number((await params).id);
  if (!Number.isSafeInteger(id) || id <= 0)
    return NextResponse.json({ error: 'id는 양의 정수' }, { status: 400 });
  return (await revokeApiKey(ws.d, T, id))
    ? NextResponse.json({ ok: true })
    : NextResponse.json({ error: '없거나 이미 폐기된 키' }, { status: 404 });
}
