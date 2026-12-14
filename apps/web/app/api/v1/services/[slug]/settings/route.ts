import { saveServiceSettings } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAdminSameOrigin } from '@/lib/admin-auth';
import { db } from '@/lib/data';
import { clientIp, LIMITS, rateLimit, readJson } from '@/lib/http';

export const runtime = 'nodejs';

const Body = z.object({
  std_minutes: z.number().min(0).max(1440).nullable(),
  hourly_krw: z.number().min(0).max(10_000_000).nullable(),
});

/** PATCH /v1/services/:slug/settings — ROI 가정값(표준 처리시간·시간당 단가) */
export async function PATCH(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const denied = requireAdminSameOrigin(req);
  if (denied) return denied;
  const { slug } = await params;
  const limited = rateLimit('write', clientIp(req), LIMITS.write.perMinute);
  if (limited) return limited.res;
  const read = await readJson(req, LIMITS.write.maxBytes);
  if (!read.ok) return read.res;
  const p = Body.safeParse(read.value);
  if (!p.success) return NextResponse.json({ error: p.error.issues }, { status: 400 });
  const ok = await saveServiceSettings(await db(), slug, {
    stdMinutes: p.data.std_minutes,
    hourlyKrw: p.data.hourly_krw,
  });
  return ok
    ? NextResponse.json({ ok: true })
    : NextResponse.json({ error: 'not found or invalid' }, { status: 400 });
}
