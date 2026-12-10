import { insertAcceptance } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { db } from '@/lib/data';
import { apiKeyOf, clientIp, LIMITS, rateLimit, readJson, safeEqual } from '@/lib/http';

export const runtime = 'nodejs';

const LOCAL_KEY = process.env.MARGINPROOF_INGEST_KEY ?? 'mp_local_dev';

/** POST /v1/acceptance — 수락 이벤트(그대로/고쳐서/버림). SDK accept()가 호출. 산출물 원문은 버린다 */
export async function POST(req: Request) {
  const key = apiKeyOf(req);
  if (!safeEqual(key, LOCAL_KEY)) return NextResponse.json({ error: 'invalid api key' }, { status: 401 });
  const limited = rateLimit('acceptance', `${key}:${clientIp(req)}`, LIMITS.acceptance.perMinute);
  if (limited) return limited.res;
  const read = await readJson(req, LIMITS.acceptance.maxBytes);
  if (!read.ok) return read.res;
  const body = read.value as { events?: unknown } | unknown[] | null;
  const events = Array.isArray(body) ? body : (body as { events?: unknown } | null)?.events;
  if (!Array.isArray(events))
    return NextResponse.json({ error: 'events 배열이 필요합니다' }, { status: 400 });
  const r = await insertAcceptance(await db(), events);
  return NextResponse.json(r, { status: r.accepted > 0 || events.length === 0 ? 200 : 400 });
}
