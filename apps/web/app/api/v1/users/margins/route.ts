import type { UserState } from '@marginproof/core';
import { getUserMargins } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { db } from '@/lib/data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /v1/users/margins?service=&state=&limit=&offset= */
export async function GET(req: Request) {
  const u = new URL(req.url);
  const r = await getUserMargins(await db(), {
    service: u.searchParams.get('service') || undefined,
    state: (u.searchParams.get('state') as UserState | 'all' | null) ?? 'all',
  });
  // 숫자가 아니면 기본값, 범위 밖이면 경계로(limit 1~1000, offset ≥ 0)
  const int = (v: string | null, d: number) => {
    const n = Math.trunc(Number(v ?? d));
    return Number.isFinite(n) ? n : d;
  };
  const limit = Math.min(Math.max(int(u.searchParams.get('limit'), 100), 1), 1000);
  const offset = Math.max(int(u.searchParams.get('offset'), 0), 0);
  return NextResponse.json({ ...r, total: r.rows.length, rows: r.rows.slice(offset, offset + limit) });
}
