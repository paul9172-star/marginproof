import { getWorkspaceDb, insertAcceptance, withTenant } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { machineWritableDb } from '@/lib/data';
import { apiKeyOf, clientIp, LIMITS, rateLimit, readJson, resolveIngestKey } from '@/lib/http';

export const runtime = 'nodejs';

/** POST /v1/acceptance — 수락 이벤트(그대로/고쳐서/버림). SDK accept()가 호출. 산출물 원문은 버린다 */
export async function POST(req: Request) {
  // 키 조회(DB) 전에 IP 선행 제한 — 틀린 키 홍수가 매번 DB를 두드리지 않게
  const preLimited = await rateLimit('acceptance-ip', clientIp(req), LIMITS.acceptance.ipPerMinute);
  if (preLimited) return preLimited.res;
  const key = apiKeyOf(req);
  const target = await resolveIngestKey(key);
  if (!target) return NextResponse.json({ error: 'invalid api key' }, { status: 401 });
  const limited = await rateLimit(
    'acceptance',
    `${key!.slice(0, 16)}:${clientIp(req)}`,
    LIMITS.acceptance.perMinute,
  );
  if (limited) return limited.res;
  const read = await readJson(req, LIMITS.acceptance.maxBytes);
  if (!read.ok) return read.res;
  const body = read.value as { events?: unknown } | unknown[] | null;
  const events = Array.isArray(body) ? body : (body as { events?: unknown } | null)?.events;
  if (!Array.isArray(events))
    return NextResponse.json({ error: 'events 배열이 필요합니다' }, { status: 400 });
  // 수락 이벤트는 등록된 서비스에만 붙는다 — sandbox(개발 키)는 데모 서비스 이름으로 시험
  const r =
    target.kind === 'workspace'
      ? await insertAcceptance(withTenant(await getWorkspaceDb(), target.tenantId), events, target.tenantId)
      : await insertAcceptance(await machineWritableDb(req), events);
  return NextResponse.json(r, { status: r.accepted > 0 || events.length === 0 ? 200 : 400 });
}
