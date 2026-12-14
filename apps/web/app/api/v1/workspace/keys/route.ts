import { createApiKey, listApiKeys } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { requireAdminSameOrigin } from '@/lib/admin-auth';
import { T, writeBody, wsOrError } from '../_util';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /v1/workspace/keys — 목록(원문 없음) */
export async function GET(req: Request): Promise<Response> {
  const denied = requireAdminSameOrigin(req);
  if (denied) return denied;
  const ws = await wsOrError();
  if (!ws.ok) return ws.error;
  return NextResponse.json({ keys: await listApiKeys(ws.d, T) });
}

/** POST /v1/workspace/keys {name?} — 새 키. 응답의 key는 이번 한 번만 보인다 */
export async function POST(req: Request): Promise<Response> {
  const denied = requireAdminSameOrigin(req);
  if (denied) return denied;
  const w = await writeBody(req);
  if (!w.ok) return w.error;
  const ws = await wsOrError();
  if (!ws.ok) return ws.error;
  const k = await createApiKey(ws.d, T, String((w.body as { name?: string } | null)?.name ?? '기본 키'));
  return NextResponse.json(k, { status: 201, headers: { 'cache-control': 'no-store' } });
}
