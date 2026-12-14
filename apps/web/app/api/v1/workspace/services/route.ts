import { listWorkspaceServices, upsertService } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { requireAdminSameOrigin } from '@/lib/admin-auth';
import { T, writeBody, wsOrError } from '../_util';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /v1/workspace/services */
export async function GET(req: Request): Promise<Response> {
  const denied = requireAdminSameOrigin(req);
  if (denied) return denied;
  const ws = await wsOrError();
  if (!ws.ok) return ws.error;
  return NextResponse.json({ services: await listWorkspaceServices(ws.d, T) });
}

/** POST /v1/workspace/services — 추가·수정(slug가 같으면 수정). budgetKrw: 월 예산(원), null이면 없음 */
export async function POST(req: Request): Promise<Response> {
  const denied = requireAdminSameOrigin(req);
  if (denied) return denied;
  const w = await writeBody(req);
  if (!w.ok) return w.error;
  const ws = await wsOrError();
  if (!ws.ok) return ws.error;
  const r = await upsertService(ws.d, T, w.body);
  if (!r.ok) return NextResponse.json({ errors: r.errors }, { status: 400 });
  return NextResponse.json({ ...r, services: await listWorkspaceServices(ws.d, T) });
}
