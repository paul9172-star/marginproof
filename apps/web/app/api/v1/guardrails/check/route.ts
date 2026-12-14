import {
  type DB,
  getDemoDb,
  getServiceSummaries,
  getUserMargins,
  getWorkspaceDb,
  withTenant,
} from '@marginproof/db';
import { NextResponse } from 'next/server';
import { demoSessionId } from '@/lib/data';
import { apiKeyOf, clientIp, LIMITS, rateLimit, readJson, resolveIngestKey } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /v1/guardrails/check — 프록시(LiteLLM 등) pre-call 가드레일 판단.
 *
 * 요청: { user_ref(또는 user_id), service?, model?, mode?: 'downgrade' | 'block' }
 *  - user_ref는 수집 API와 같은 HMAC 64자 hex. 데모에서는 화면의 shortId(4자리)도 받는다.
 * 응답:
 *  - 마진 ≥ 0 또는 모르는 유저(fail-open): 200 { decision: 'allow' }
 *  - 마진 < 0 + mode=downgrade(기본): 200 { decision: 'downgrade', model: <경량 모델> }
 *  - 마진 < 0 + mode=block(또는 강등 모델 없음): 429 { decision: 'block' }
 *
 * 판단 데이터는 API 키로 정한다(화면 모드 쿠키는 보지 않는다):
 *  - 워크스페이스 키(mp_live_…, x-api-key 또는 Bearer): 그 워크스페이스의 실데이터
 *  - 키 없음·개발 키: 공개 데모 데이터
 * 쿠키로 고르면 인증 없는 호출이 mp_ws=workspace 쿠키만으로 실제 유저별 매출·마진을
 * 읽을 수 있고, 쿠키 없는 실제 프록시는 늘 데모로 판단하게 된다.
 *
 * 주의(정직 표기): 키 없이 부르면 판단 근거는 데모 데이터다. 데모 모드에서는 가상 회사
 * 「하루마켓」(seed=42) 데이터이며 실제 운영 수치가 아니다. 이 엔드포인트는
 * 판단만 돌려주고 실제 트래픽을 중계하지 않는다 — 중계는 LiteLLM 같은
 * 게이트웨이가 하고, 시연은 packages/demo-proxy(목 업스트림)를 참고.
 */
export async function POST(req: Request) {
  const preLimited = rateLimit('guardrail-ip', clientIp(req), LIMITS.guardrail.ipPerMinute);
  if (preLimited) return preLimited.res;
  let d: DB;
  const key = apiKeyOf(req);
  if (key) {
    const target = await resolveIngestKey(key);
    if (!target) return NextResponse.json({ error: 'invalid api key' }, { status: 401 });
    d =
      target.kind === 'workspace'
        ? withTenant(await getWorkspaceDb(), target.tenantId)
        : await getDemoDb(await demoSessionId());
  } else {
    d = await getDemoDb(await demoSessionId());
  }
  // 기계 연동이라 출처 검사는 하지 않지만, JSON Content-Type은 강제한다.
  const read = await readJson(req, LIMITS.write.maxBytes);
  if (!read.ok) return read.res;
  if (!read.value || typeof read.value !== 'object' || Array.isArray(read.value)) {
    return NextResponse.json({ error: 'JSON 본문이 필요합니다' }, { status: 400 });
  }
  const body = read.value as {
    user_ref?: unknown;
    user_id?: unknown;
    service?: unknown;
    model?: unknown;
    mode?: unknown;
  };
  const userRef =
    typeof body.user_ref === 'string' ? body.user_ref : typeof body.user_id === 'string' ? body.user_id : '';
  if (!userRef) return NextResponse.json({ error: 'user_ref가 필요합니다' }, { status: 400 });
  const service = typeof body.service === 'string' && body.service ? body.service : undefined;
  const mode = body.mode === 'block' ? 'block' : 'downgrade';

  const { rows } = await getUserMargins(d, { service, state: 'all' });
  const row = rows.find((r) => r.userRef === userRef || r.shortId === userRef);
  if (!row) {
    // 모르는 유저는 막지 않는다(fail-open) — 계측 누락이 서비스 장애가 되면 안 된다
    return NextResponse.json({ decision: 'allow', reason: 'unknown_user_fail_open', user_ref: userRef });
  }
  const base = {
    user_ref: row.userRef,
    short_id: row.shortId,
    service: row.service,
    state: row.state,
    margin_krw: row.marginKrw,
    projected_cost_krw: row.projectedCostKrw,
    revenue_krw: row.revenueKrw,
  };
  if (row.marginKrw >= 0)
    return NextResponse.json({ decision: 'allow', reason: 'margin_non_negative', ...base });

  const summaries = await getServiceSummaries(d);
  const svc = summaries.find((s) => s.slug === row.service);
  if (mode === 'downgrade' && svc?.downgradeModel) {
    return NextResponse.json({
      decision: 'downgrade',
      reason: 'margin_negative',
      model: svc.downgradeModel,
      from_model: typeof body.model === 'string' && body.model ? body.model : svc.model,
      ...base,
    });
  }
  return NextResponse.json(
    { decision: 'block', reason: 'margin_negative_hardcap', ...base },
    { status: 429, headers: { 'retry-after': '3600' } },
  );
}
