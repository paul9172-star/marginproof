import { getIntegrationHealth } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { T, wsOrError } from '../_util';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /v1/workspace/health — 연동 확인(최근 이벤트, 서비스별 호출/업무, 점검 결과) */
export async function GET(): Promise<Response> {
  const ws = await wsOrError();
  if (!ws.ok) return ws.error;
  return NextResponse.json({ health: await getIntegrationHealth(ws.d, T) });
}
