import { NextResponse } from 'next/server';
import { requireAdminSameOrigin, sameOrigin } from '@/lib/admin-auth';
import { MODE_COOKIE } from '@/lib/data';
import { writeBody } from '../_util';

export const runtime = 'nodejs';

/**
 * POST /v1/workspace/mode {mode: 'demo'|'workspace'} — 화면이 볼 데이터를 바꾼다(브라우저 쿠키).
 * 공개 데모로 돌아가는 전환은 누구나, 내 데이터로 들어가는 전환은 관리자만 할 수 있다.
 */
export async function POST(req: Request): Promise<Response> {
  if (!sameOrigin(req)) return NextResponse.json({ error: '같은 출처의 요청만 받습니다' }, { status: 403 });
  const w = await writeBody(req);
  if (!w.ok) return w.error;
  const mode = (w.body as { mode?: string } | null)?.mode;
  if (mode !== 'demo' && mode !== 'workspace')
    return NextResponse.json({ error: "mode는 'demo' 또는 'workspace'" }, { status: 400 });
  if (mode === 'workspace') {
    const denied = requireAdminSameOrigin(req);
    if (denied) return denied;
  }
  const res = NextResponse.json({ mode });
  res.cookies.set(MODE_COOKIE, mode, { path: '/', sameSite: 'lax', maxAge: 60 * 60 * 24 * 365 });
  return res;
}
