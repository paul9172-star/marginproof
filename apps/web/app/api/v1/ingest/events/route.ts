import { getWorkspaceDb, ingestEvents, withTenant } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { machineWritableDb } from '@/lib/data';
import { apiKeyOf, clientIp, LIMITS, rateLimit, readJson, resolveIngestKey } from '@/lib/http';

export const runtime = 'nodejs';

/**
 * POST /v1/ingest/events — 이벤트 배치(최대 500건). 헤더 x-api-key 또는 Authorization: Bearer.
 * 키는 설정 → API 키에서 발급(mp_live_…). 키가 가리키는 워크스페이스에 저장하고 집계를 바로 갱신한다.
 * Zero-Payload: 금지 필드는 버리고 dropped로 알려 준다(요청은 거부하지 않음).
 */
export async function POST(req: Request) {
  // 키 조회(DB) 전에 IP 선행 제한 — 틀린 키 홍수가 매번 DB를 두드리지 않게
  const preLimited = await rateLimit('ingest-ip', clientIp(req), LIMITS.ingest.ipPerMinute);
  if (preLimited) return preLimited.res;
  const key = apiKeyOf(req);
  const target = await resolveIngestKey(key);
  if (!target) return NextResponse.json({ error: 'invalid api key' }, { status: 401 });
  const limited = await rateLimit('ingest', `${key!.slice(0, 16)}:${clientIp(req)}`, LIMITS.ingest.perMinute);
  if (limited) return limited.res;
  const read = await readJson(req, LIMITS.ingest.maxBytes);
  if (!read.ok) return read.res;
  const body = read.value as { events?: unknown } | unknown[] | null;
  const events = Array.isArray(body) ? body : (body as { events?: unknown } | null)?.events;
  if (!Array.isArray(events))
    return NextResponse.json({ error: 'events 배열이 필요합니다' }, { status: 400 });
  const r =
    target.kind === 'workspace'
      ? await ingestEvents(withTenant(await getWorkspaceDb(), target.tenantId), events, target.tenantId)
      : await ingestEvents(await machineWritableDb(req), events);
  // 중복 재전송만 있는 배치도 이미 저장된 상태라 성공이다(SDK가 버리면 안 됨)
  return NextResponse.json(r, { status: r.accepted + r.duplicates > 0 || events.length === 0 ? 200 : 400 });
}
