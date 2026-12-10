import { ingestEvents } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { db } from '@/lib/data';
import { apiKeyOf, clientIp, LIMITS, rateLimit, readJson, safeEqual } from '@/lib/http';

export const runtime = 'nodejs';

/** 로컬 개발용 키(운영은 테넌트별 argon2id 해시 키 — 2단계) */
const LOCAL_KEY = process.env.MARGINPROOF_INGEST_KEY ?? 'mp_local_dev';

/**
 * POST /v1/ingest/events — 이벤트 배치(최대 500건).
 * Zero-Payload: 금지 필드는 버리고 dropped로 알려 준다(요청은 거부하지 않음). 데모 테넌트가 아닌 sandbox에 저장.
 */
export async function POST(req: Request) {
  const key = apiKeyOf(req);
  if (!safeEqual(key, LOCAL_KEY)) return NextResponse.json({ error: 'invalid api key' }, { status: 401 });
  const limited = rateLimit('ingest', `${key}:${clientIp(req)}`, LIMITS.ingest.perMinute);
  if (limited) return limited.res;
  const read = await readJson(req, LIMITS.ingest.maxBytes);
  if (!read.ok) return read.res;
  const body = read.value as { events?: unknown } | unknown[] | null;
  const events = Array.isArray(body) ? body : (body as { events?: unknown } | null)?.events;
  if (!Array.isArray(events))
    return NextResponse.json({ error: 'events 배열이 필요합니다' }, { status: 400 });
  const r = await ingestEvents(await db(), events);
  return NextResponse.json(r, { status: r.accepted > 0 || events.length === 0 ? 200 : 400 });
}
