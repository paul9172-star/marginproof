import { createWorkspace, getWorkspace, setTenantBudget, updateWorkspace } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { requireAdminSameOrigin } from '@/lib/admin-auth';
import { MODE_COOKIE, workspaceDb } from '@/lib/data';
import { T, writeBody, wsOrError } from './_util';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /v1/workspace — 내 워크스페이스 정보(없으면 null) */
export async function GET(req: Request): Promise<Response> {
  const denied = requireAdminSameOrigin(req);
  if (denied) return denied;
  try {
    return NextResponse.json({ workspace: await getWorkspace(await workspaceDb(), T) });
  } catch (e) {
    return NextResponse.json({ workspace: null, unavailable: (e as Error).message });
  }
}

/** POST /v1/workspace {name?, usdKrw?} — 「내 데이터로 시작」: 만들고 화면을 워크스페이스로 전환 */
export async function POST(req: Request): Promise<Response> {
  const denied = requireAdminSameOrigin(req);
  if (denied) return denied;
  const w = await writeBody(req);
  if (!w.ok) return w.error;
  const b = (w.body ?? {}) as { name?: string; usdKrw?: number };
  let ws: Awaited<ReturnType<typeof createWorkspace>>;
  try {
    ws = await createWorkspace(await workspaceDb(), { name: b.name, usdKrw: b.usdKrw }, T);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
  const res = NextResponse.json({ workspace: ws }, { status: 201 });
  res.cookies.set(MODE_COOKIE, 'workspace', { path: '/', sameSite: 'lax', maxAge: 60 * 60 * 24 * 365 });
  return res;
}

/** PATCH /v1/workspace {name?, usdKrw?, month?, budgetKrw?} */
export async function PATCH(req: Request): Promise<Response> {
  const denied = requireAdminSameOrigin(req);
  if (denied) return denied;
  const w = await writeBody(req);
  if (!w.ok) return w.error;
  const ws = await wsOrError();
  if (!ws.ok) return ws.error;
  const b = (w.body ?? {}) as { name?: string; usdKrw?: number; month?: string; budgetKrw?: number | null };
  const r = await updateWorkspace(ws.d, T, { name: b.name, usdKrw: b.usdKrw, month: b.month });
  if (!r.ok) return NextResponse.json({ errors: r.errors }, { status: 400 });
  if (b.budgetKrw !== undefined) {
    if (b.budgetKrw !== null && !(Number.isSafeInteger(b.budgetKrw) && b.budgetKrw >= 0))
      return NextResponse.json({ errors: ['budgetKrw: 0 이상 정수(원)'] }, { status: 400 });
    await setTenantBudget(ws.d, T, b.budgetKrw);
  }
  return NextResponse.json({ workspace: await getWorkspace(ws.d, T) });
}
