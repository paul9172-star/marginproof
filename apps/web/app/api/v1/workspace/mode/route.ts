import { NextResponse } from 'next/server';
import { MODE_COOKIE } from '@/lib/data';
import { writeBody } from '../_util';

export const runtime = 'nodejs';

/** POST /v1/workspace/mode {mode: 'demo'|'workspace'} — 화면이 볼 데이터를 바꾼다(브라우저 쿠키) */
export async function POST(req: Request): Promise<Response> {
  const w = await writeBody(req);
  if (!w.ok) return w.error;
  const mode = (w.body as { mode?: string } | null)?.mode;
  if (mode !== 'demo' && mode !== 'workspace')
    return NextResponse.json({ error: "mode는 'demo' 또는 'workspace'" }, { status: 400 });
  const res = NextResponse.json({ mode });
  res.cookies.set(MODE_COOKIE, mode, { path: '/', sameSite: 'lax', maxAge: 60 * 60 * 24 * 365 });
  return res;
}
