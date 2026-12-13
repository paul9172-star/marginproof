import type { DB } from './client';
import { kstToday } from './queries';
import { kstStamp } from './workspace';

/**
 * 연동 확인 — "데이터가 제대로 들어오고 있나?"를 한 화면에서 답한다.
 * 실시간(SDK·수집 API)과 CSV를 나눠 보고, 업무 1건에 호출이 몇 번 묶였는지(호출/업무)를 서비스별로 보여 준다.
 * CSV로 들어온 업무는 trace_uid가 `csv:`로 시작한다.
 */

export type HealthTone = 'ok' | 'info' | 'warn';

export interface HealthServiceRow {
  slug: string;
  name: string;
  /** 최근 30일 */
  calls: number;
  traces: number;
  /** 실시간 호출 ÷ 실시간 업무(1.00이면 호출마다 업무가 따로 잡힘). 실시간이 없으면 전체 기준 */
  callsPerTrace: number | null;
  /** callsPerTrace를 무엇으로 계산했나 */
  ratioBasis: 'live' | 'all' | null;
  /** trace_id 없이 호출 1건 = 업무 1건으로 센 업무(CSV) */
  perCallTraces: number;
  /** 유저 ID 없는 업무 */
  untaggedTraces: number;
  unpricedCalls: number;
  /** 단계 이름(span_name) 종류 수 — 실시간 이벤트만 */
  spanKinds: number;
  liveCalls: number;
  csvCalls: number;
}

export interface HealthEvent {
  id: number;
  at: string;
  service: string;
  source: 'live' | 'csv';
  /** null이면 trace_id 없이 호출 1건 = 업무 1건으로 센 호출 */
  traceShort: string | null;
  span: string | null;
  model: string;
  status: string;
  inputTokens: number;
  outputTokens: number;
  costMicros: number;
  priced: boolean;
  hasUser: boolean;
}

export interface HealthCheck {
  tone: HealthTone;
  title: string;
  body: string;
}

export interface IntegrationHealth {
  today: string;
  windowFrom: string;
  /** 마지막으로 받은 실시간 이벤트(호출 시각, KST) */
  lastLiveAt: string | null;
  liveToday: number;
  live7d: number;
  lastCsvAt: string | null;
  csvImports: number;
  activeKeys: number;
  services: HealthServiceRow[];
  recent: HealthEvent[];
  checks: HealthCheck[];
}

function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const N = (v: unknown) => Number(v ?? 0);
const LIVE = "trace_uid NOT LIKE 'csv:%'";

export async function getIntegrationHealth(db: DB, tenantId: string): Promise<IntegrationHealth> {
  const today = kstToday();
  const windowFrom = addDays(today, -29);
  const weekFrom = addDays(today, -6);

  const lastLive = (await db.get(
    `SELECT started_at FROM llm_calls WHERE tenant_id = ? AND ${LIVE} ORDER BY id DESC LIMIT 1`,
    [tenantId],
  )) as { started_at: unknown } | undefined;
  const liveCounts = (await db.get(
    `SELECT SUM(CASE WHEN day = ? THEN 1 ELSE 0 END) AS today, COUNT(*) AS week
       FROM llm_calls WHERE tenant_id = ? AND ${LIVE} AND day >= ?`,
    [today, tenantId, weekFrom],
  )) as { today: unknown; week: unknown } | undefined;
  const csv = (await db.get(
    'SELECT COUNT(*) AS n, MAX(created_at) AS last FROM csv_imports WHERE tenant_id = ?',
    [tenantId],
  )) as { n: unknown; last: unknown } | undefined;
  const keys = (await db.get(
    'SELECT COUNT(*) AS n FROM api_keys WHERE tenant_id = ? AND revoked_at IS NULL',
    [tenantId],
  )) as { n: unknown } | undefined;

  const svc = (await db.all(
    'SELECT id, slug, name FROM services WHERE tenant_id = ? ORDER BY sort_order, slug',
    [tenantId],
  )) as { id: string; slug: string; name: string }[];
  const callAgg = new Map(
    (
      (await db.all(
        `SELECT service_id, COUNT(*) AS calls,
                SUM(CASE WHEN priced = 0 THEN 1 ELSE 0 END) AS unpriced,
                SUM(CASE WHEN trace_uid LIKE 'csv:%' THEN 1 ELSE 0 END) AS csv,
                COUNT(DISTINCT CASE WHEN trace_uid NOT LIKE 'csv:%' THEN span_name END) AS spans
           FROM llm_calls WHERE tenant_id = ? AND day >= ? GROUP BY service_id`,
        [tenantId, windowFrom],
      )) as { service_id: string; calls: unknown; unpriced: unknown; csv: unknown; spans: unknown }[]
    ).map((r) => [r.service_id, r]),
  );
  const traceAgg = new Map(
    (
      (await db.all(
        `SELECT service_id, COUNT(*) AS traces, SUM(synthetic) AS synthetic,
                SUM(CASE WHEN trace_uid NOT LIKE 'csv:%' THEN 1 ELSE 0 END) AS live,
                SUM(CASE WHEN user_ref IS NULL THEN 1 ELSE 0 END) AS untagged
           FROM traces WHERE tenant_id = ? AND day >= ? GROUP BY service_id`,
        [tenantId, windowFrom],
      )) as { service_id: string; traces: unknown; synthetic: unknown; live: unknown; untagged: unknown }[]
    ).map((r) => [r.service_id, r]),
  );
  const services: HealthServiceRow[] = svc.map((s) => {
    const c = callAgg.get(s.id);
    const t = traceAgg.get(s.id);
    const calls = N(c?.calls);
    const traces = N(t?.traces);
    const csvCalls = N(c?.csv);
    const liveTraces = N(t?.live);
    const liveCalls = calls - csvCalls;
    const ratio = (a: number, b: number) => Math.round((a / b) * 100) / 100;
    return {
      slug: s.slug,
      name: s.name,
      calls,
      traces,
      callsPerTrace: liveTraces ? ratio(liveCalls, liveTraces) : traces ? ratio(calls, traces) : null,
      ratioBasis: liveTraces ? 'live' : traces ? 'all' : null,
      perCallTraces: N(t?.synthetic),
      untaggedTraces: N(t?.untagged),
      unpricedCalls: N(c?.unpriced),
      spanKinds: N(c?.spans),
      liveCalls,
      csvCalls,
    };
  });
  const names = new Map(svc.map((s) => [s.id, s.name]));

  const recentRows = (await db.all(
    `SELECT c.id, c.service_id, c.trace_uid, c.span_name, c.model, c.status, c.priced, c.input_tokens, c.output_tokens,
            c.cost_usd_micros, c.started_at,
            (SELECT COUNT(*) FROM traces t WHERE t.tenant_id = c.tenant_id AND t.trace_uid = c.trace_uid AND t.user_ref IS NOT NULL) AS has_user,
            (SELECT COUNT(*) FROM traces t WHERE t.tenant_id = c.tenant_id AND t.trace_uid = c.trace_uid AND t.synthetic = 1) AS per_call
       FROM llm_calls c WHERE c.tenant_id = ? ORDER BY c.id DESC LIMIT 12`,
    [tenantId],
  )) as {
    id: unknown;
    service_id: string;
    trace_uid: string;
    span_name: string | null;
    model: string;
    status: string;
    priced: unknown;
    input_tokens: unknown;
    output_tokens: unknown;
    cost_usd_micros: unknown;
    started_at: unknown;
    has_user: unknown;
    per_call: unknown;
  }[];
  const recent: HealthEvent[] = recentRows.map((r) => {
    const csvRow = r.trace_uid.startsWith('csv:');
    const raw = csvRow ? r.trace_uid.split(':').slice(2).join(':') : r.trace_uid;
    return {
      id: N(r.id),
      at: kstStamp(r.started_at instanceof Date ? r.started_at.toISOString() : r.started_at),
      service: names.get(r.service_id) ?? r.service_id,
      source: csvRow ? 'csv' : 'live',
      traceShort: N(r.per_call) > 0 ? null : raw.length > 14 ? `${raw.slice(0, 12)}…` : raw,
      span: r.span_name,
      model: r.model,
      status: r.status,
      inputTokens: N(r.input_tokens),
      outputTokens: N(r.output_tokens),
      costMicros: N(r.cost_usd_micros),
      priced: N(r.priced) === 1,
      hasUser: N(r.has_user) > 0,
    };
  });

  const h: IntegrationHealth = {
    today,
    windowFrom,
    lastLiveAt: lastLive
      ? kstStamp(
          lastLive.started_at instanceof Date ? lastLive.started_at.toISOString() : lastLive.started_at,
        )
      : null,
    liveToday: N(liveCounts?.today),
    live7d: N(liveCounts?.week),
    lastCsvAt: csv?.last ? kstStamp(csv.last) : null,
    csvImports: N(csv?.n),
    activeKeys: N(keys?.n),
    services,
    recent,
    checks: [],
  };
  h.checks = buildChecks(h);
  return h;
}

/** 규칙은 고정 — 같은 데이터면 같은 안내가 나온다 */
export function buildChecks(h: IntegrationHealth): HealthCheck[] {
  const out: HealthCheck[] = [];
  const total = h.services.reduce((a, s) => a + s.calls, 0);
  const num = (n: number) => n.toLocaleString('ko-KR');

  if (total === 0 && !h.lastLiveAt) {
    out.push({
      tone: 'info',
      title: '아직 들어온 호출이 없습니다',
      body:
        h.activeKeys === 0
          ? 'API 키를 발급하고 SDK나 수집 API로 보내거나, CSV 업로드에서 지난 사용량을 저장하세요.'
          : '키는 발급돼 있습니다. 앱에서 호출을 한 번 보낸 뒤 「다시 확인」을 누르세요. 수집 API가 202와 accepted 1을 돌려주면 정상입니다.',
    });
    return out;
  }

  if (h.lastLiveAt && h.liveToday === 0 && h.live7d === 0) {
    out.push({
      tone: 'warn',
      title: '최근 7일 동안 실시간 이벤트가 없습니다',
      body: `마지막 실시간 호출은 ${h.lastLiveAt}입니다. 키가 폐기됐거나, 앱의 endpoint 주소가 바뀌었거나, 프로세스가 종료 전에 shutdown()을 부르지 않았는지 확인하세요.`,
    });
  } else if (h.lastLiveAt) {
    out.push({
      tone: 'ok',
      title: '실시간 수집이 들어오고 있습니다',
      body: `오늘 ${num(h.liveToday)}건 · 최근 7일 ${num(h.live7d)}건 · 마지막 호출 ${h.lastLiveAt}`,
    });
  }

  for (const s of h.services) {
    if (s.perCallTraces > 0) {
      const share = s.traces ? Math.round((s.perCallTraces / s.traces) * 100) : 0;
      out.push({
        tone: 'warn',
        title: `${s.name}: 업무 ${num(s.perCallTraces)}건이 '호출 1건 = 업무 1건'으로 잡혔습니다`,
        body: `CSV에 trace_id가 없어서 호출을 하나씩 업무로 셌습니다(최근 30일 업무의 ${share}%). 한 업무에 AI를 여러 번 부른다면 업무 1건 원가가 실제보다 낮게 보입니다. 정확한 값은 SDK·수집 API로 traceId를 보내면 나옵니다.`,
      });
    } else if (s.liveCalls >= 20 && s.callsPerTrace === 1 && s.spanKinds <= 1) {
      out.push({
        tone: 'info',
        title: `${s.name}: 호출마다 업무가 따로 잡히고 있습니다(호출/업무 1.00)`,
        body: '정말 요청 1번에 AI를 1번만 부르는 기능이면 정상입니다. 한 요청에서 여러 번 부른다면 그 호출들에 같은 traceId를 넘기세요(가이드 3-4).',
      });
    }
    if (s.traces >= 10 && s.untaggedTraces / s.traces > 0.2) {
      out.push({
        tone: 'warn',
        title: `${s.name}: 유저 ID가 없는 업무 ${Math.round((s.untaggedTraces / s.traces) * 100)}%`,
        body: '이 업무들은 유저별 마진·적자 유저에서 빠집니다. SDK에 userSalt를 설정하고 track()에 userId를 넘기세요.',
      });
    }
    if (s.unpricedCalls > 0) {
      out.push({
        tone: 'warn',
        title: `${s.name}: 단가표에 없는 모델로 ${num(s.unpricedCalls)}건`,
        body: '이 호출은 금액에 넣지 않았습니다(0원 처리 안 함). 아래 단가표에서 모델을 추가하고 「비용 다시 계산」을 누르세요.',
      });
    }
  }
  return out;
}
