import { listImports } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { T, wsOrError } from '../_util';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /v1/workspace/imports — CSV 가져오기 기록 */
export async function GET(): Promise<Response> {
  const ws = await wsOrError();
  if (!ws.ok) return ws.error;
  return NextResponse.json({ imports: await listImports(ws.d, T) });
}
