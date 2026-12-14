import { listImports } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { requireAdminSameOrigin } from '@/lib/admin-auth';
import { T, wsOrError } from '../_util';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /v1/workspace/imports — CSV 가져오기 기록 */
export async function GET(req: Request): Promise<Response> {
  const denied = requireAdminSameOrigin(req);
  if (denied) return denied;
  const ws = await wsOrError();
  if (!ws.ok) return ws.error;
  return NextResponse.json({ imports: await listImports(ws.d, T) });
}
