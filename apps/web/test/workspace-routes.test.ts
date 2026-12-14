/** 내 워크스페이스 API — 화면 없이 라우트 함수를 직접 부른다(쿠키는 테스트 저장소) */
import { createHmac } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { POST as report } from '@/app/api/v1/guardrails/report/route';
import { POST as ingest } from '@/app/api/v1/ingest/events/route';
import { GET as overview } from '@/app/api/v1/overview/route';
import { GET as health } from '@/app/api/v1/workspace/health/route';
import { DELETE as deleteImport } from '@/app/api/v1/workspace/imports/[id]/route';
import { GET as imports } from '@/app/api/v1/workspace/imports/route';
import { DELETE as revokeKey } from '@/app/api/v1/workspace/keys/[id]/route';
import { POST as createKey, GET as listKeys } from '@/app/api/v1/workspace/keys/route';
import { POST as setMode } from '@/app/api/v1/workspace/mode/route';
import { POST as recalc } from '@/app/api/v1/workspace/prices/recalc/route';
import { GET as prices, PUT as putPrice, DELETE as resetPrice } from '@/app/api/v1/workspace/prices/route';
import { POST as wsCreate, GET as wsGet, PATCH as wsPatch } from '@/app/api/v1/workspace/route';
import { POST as addService } from '@/app/api/v1/workspace/services/route';
import { POST as subs } from '@/app/api/v1/workspace/subscriptions/route';
import { POST as usage } from '@/app/api/v1/workspace/usage/route';
import { MODE_COOKIE } from '@/lib/data';
import { resetRateLimits } from '@/lib/http';
import { setTestCookie } from './next-headers-stub';

const U = 'http://localhost/api/v1';
const json = (path: string, body: unknown, method = 'POST', headers: Record<string, string> = {}) =>
  new Request(`${U}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const params = <T>(v: T) => ({ params: Promise.resolve(v) });
const getReq = (path: string) => new Request(`${U}${path}`);
const ref = (s: string) => createHmac('sha256', 'salt').update(s).digest('hex');
const today = new Date().toISOString().slice(0, 10);

afterAll(() => setTestCookie(MODE_COOKIE, null));

describe('워크스페이스 만들기·전환', () => {
  it('처음엔 없음 → 만들면 모드 쿠키가 workspace로', async () => {
    resetRateLimits();
    expect((await (await wsGet(getReq('/workspace'))).json()).workspace).toBeNull();
    expect(
      (await addService(json('/workspace/services', { slug: 'a', name: 'a', primaryModel: 'gpt-4o' })))
        .status,
    ).toBe(404);
    const r = await wsCreate(json('/workspace', { name: '테스트 회사', usdKrw: 1400 }));
    expect(r.status).toBe(201);
    expect(r.headers.get('set-cookie')).toContain(`${MODE_COOKIE}=workspace`);
    expect((await r.json()).workspace).toMatchObject({ name: '테스트 회사', usdKrw: 1400 });
  });

  it('모드 전환: 잘못된 값 400 · 쿠키에 따라 overview가 데모/내 데이터', async () => {
    expect((await setMode(json('/workspace/mode', { mode: 'hack' }))).status).toBe(400);
    expect(
      (await setMode(json('/workspace/mode', { mode: 'workspace' }))).headers.get('set-cookie'),
    ).toContain('workspace');
    setTestCookie(MODE_COOKIE, 'demo');
    expect((await (await overview()).json()).kpi.costKrw).toBe(4_837_508);
    setTestCookie(MODE_COOKIE, 'workspace');
    const o = await (await overview()).json();
    expect(o).toMatchObject({ company: '테스트 회사', kpi: { costKrw: 0 } });
  });

  it('수정: 미래 기준 월·음수 예산은 400', async () => {
    expect((await wsPatch(json('/workspace', { month: '2999-01' }, 'PATCH'))).status).toBe(400);
    expect((await wsPatch(json('/workspace', { budgetKrw: -5 }, 'PATCH'))).status).toBe(400);
    const ok = await wsPatch(
      json('/workspace', { name: '새 이름', budgetKrw: 1_000_000, month: 'auto' }, 'PATCH'),
    );
    expect(ok.status).toBe(200);
    expect((await ok.json()).workspace.name).toBe('새 이름');
  });
});

describe('서비스·키·수집', () => {
  let keyId = 0;
  let key = '';

  it('서비스: 잘못된 slug 400 · 정상 저장', async () => {
    expect(
      (
        await addService(
          json('/workspace/services', { slug: 'Has Space', name: 'x', primaryModel: 'gpt-4o' }),
        )
      ).status,
    ).toBe(400);
    const r = await addService(
      json('/workspace/services', {
        slug: 'bot',
        name: '봇',
        primaryModel: 'gpt-4o-mini',
        budgetKrw: 300_000,
      }),
    );
    expect(r.status).toBe(200);
    expect((await r.json()).services.map((s: { slug: string }) => s.slug)).toEqual(['bot']);
  });

  it('키 발급(no-store) → 수집 → 화면 숫자 → 폐기하면 401', async () => {
    const r = await createKey(json('/workspace/keys', { name: 'ci' }));
    expect(r.status).toBe(201);
    expect(r.headers.get('cache-control')).toBe('no-store');
    ({ id: keyId, key } = await r.json());
    expect(JSON.stringify(await (await listKeys(getReq('/workspace/keys'))).json())).not.toContain(key);
    const ev = {
      trace_id: 'x1',
      service: 'bot',
      provider: 'openai',
      model: 'gpt-4o-mini',
      input_tokens: 10_000,
      output_tokens: 2_000,
      started_at: `${today}T03:00:00Z`,
      status: 'ok',
      user_ref: ref('kim'),
    };
    const ok = await ingest(
      json('/ingest/events', { events: [ev] }, 'POST', { authorization: `Bearer ${key}` }),
    );
    expect(ok.status).toBe(200);
    setTestCookie(MODE_COOKIE, 'workspace');
    expect((await (await overview()).json()).kpi.costMicros).toBe(2_700);
    expect(
      (await revokeKey(new Request(`${U}/workspace/keys/abc`, { method: 'DELETE' }), params({ id: 'abc' })))
        .status,
    ).toBe(400);
    expect(
      (
        await revokeKey(
          new Request(`${U}/workspace/keys/${keyId}`, { method: 'DELETE' }),
          params({ id: String(keyId) }),
        )
      ).status,
    ).toBe(200);
    expect(
      (await ingest(json('/ingest/events', { events: [ev] }, 'POST', { 'x-api-key': key }))).status,
    ).toBe(401);
    expect(
      (await ingest(json('/ingest/events', { events: [] }, 'POST', { 'x-api-key': 'mp_live_nope' }))).status,
    ).toBe(401);
  });

  it('구독: 원문 이메일은 거부, 64자 해시만 저장', async () => {
    const r = await subs(
      json('/workspace/subscriptions', {
        rows: [{ userRef: 'kim@example.com', service: 'bot', plan: 'Pro', feeKrw: 1 }],
      }),
    );
    expect(r.status).toBe(400);
    const ok = await (
      await subs(
        json('/workspace/subscriptions', {
          rows: [{ userRef: ref('kim'), service: 'bot', plan: 'Pro', feeKrw: 19_000 }],
        }),
      )
    ).json();
    expect(ok).toMatchObject({ accepted: 1, total: 1 });
    const o = await (await overview()).json();
    expect(o.services[0].revenueKrw).toBe(19_000);
  });
});

describe('단가·CSV', () => {
  it('단가: 잘못된 값 400 · 고치고 재계산 · model 없이 DELETE는 400', async () => {
    expect(
      (
        await putPrice(
          json(
            '/workspace/prices',
            { provider: 'openai', model: 'gpt-4o-mini', effectiveFrom: 'x', input: 1, output: 1 },
            'PUT',
          ),
        )
      ).status,
    ).toBe(400);
    const r = await putPrice(
      json(
        '/workspace/prices',
        { provider: 'openai', model: 'gpt-4o-mini', effectiveFrom: '2020-01-01', input: 0.3, output: 1.2 },
        'PUT',
      ),
    );
    expect(r.status).toBe(200);
    const rc = await (await recalc(new Request(`${U}/workspace/prices/recalc`, { method: 'POST' }))).json();
    expect(rc.changed).toBe(1);
    expect((await (await overview()).json()).kpi.costMicros).toBe(5_400);
    expect((await resetPrice(new Request(`${U}/workspace/prices`, { method: 'DELETE' }))).status).toBe(400);
    await resetPrice(new Request(`${U}/workspace/prices?model=gpt-4o-mini`, { method: 'DELETE' }));
    await recalc(new Request(`${U}/workspace/prices/recalc`, { method: 'POST' }));
    expect(
      (await (await prices(getReq('/workspace/prices'))).json()).prices.find(
        (p: { model: string }) => p.model === 'gpt-4o-mini',
      ).source,
    ).toBe('default');
  });

  it('사용량 CSV 저장 → 중복 400 → 기록 → 되돌리기', async () => {
    const csv = `timestamp,model,input_tokens,output_tokens,service\n${today}T01:00:00Z,gpt-4o-mini,10000,2000,bot\n${today}T02:00:00Z,gpt-4o-mini,10000,2000,bot\n`;
    const form = () => {
      const f = new FormData();
      f.append('file', new File([csv], 'u.csv', { type: 'text/csv' }));
      return new Request(`${U}/workspace/usage`, { method: 'POST', body: f });
    };
    const r = await usage(form());
    expect(r.status).toBe(201);
    expect(await r.json()).toMatchObject({ ok: true, tasks: 2, costMicros: 5_400 });
    expect((await usage(form())).status).toBe(400);
    const list = (await (await imports(getReq('/workspace/imports'))).json()).imports;
    expect(list).toHaveLength(1);
    // trace_id 없는 CSV → 호출 1건 = 업무 1건으로 셌다는 표시가 기록·서비스·연동 확인에 남는다
    expect(list[0]).toMatchObject({ tasks: 2, calls: 2, perCallTasks: 2 });
    const o = await (await overview()).json();
    expect(o.kpi.costMicros).toBe(2_700 * 3);
    expect(o.services.find((x: { slug: string }) => x.slug === 'bot')).toMatchObject({
      traces: 3,
      perCallTraces: 2,
    });
    const h = (await (await health(getReq('/workspace/health'))).json()).health;
    expect(h.services.find((x: { slug: string }) => x.slug === 'bot')).toMatchObject({
      calls: 3,
      traces: 3,
      liveCalls: 1,
      csvCalls: 2,
      perCallTraces: 2,
      callsPerTrace: 1,
      ratioBasis: 'live',
    });
    expect(
      h.checks.some(
        (c: { tone: string; title: string }) => c.tone === 'warn' && c.title.includes('호출 1건 = 업무 1건'),
      ),
    ).toBe(true);
    expect(
      h.recent.map((e: { source: string; traceShort: string | null }) => [e.source, e.traceShort]),
    ).toEqual([
      ['csv', null],
      ['csv', null],
      ['live', 'x1'],
    ]);
    expect(
      (await deleteImport(new Request(`${U}/x`, { method: 'DELETE' }), params({ id: String(list[0].id) })))
        .status,
    ).toBe(200);
    expect((await (await overview()).json()).kpi.costMicros).toBe(2_700);
    expect(
      (await deleteImport(new Request(`${U}/x`, { method: 'DELETE' }), params({ id: '999' }))).status,
    ).toBe(404);
  });
});

describe('가드레일 report 워크스페이스 키', () => {
  it('mp_live 키로 보고하면 워크스페이스에 저장되고 overview에 반영된다', async () => {
    const created = await createKey(json('/workspace/keys', { name: 'guardrail' }));
    expect(created.status).toBe(201);
    const { key: wsKey } = await created.json();
    setTestCookie(MODE_COOKIE, 'workspace');
    const before = (await (await overview()).json()).kpi.costMicros;
    const r = await report(
      json(
        '/guardrails/report',
        {
          user_ref: ref('kim'),
          service: 'bot',
          model: 'gpt-4o-mini',
          input_tokens: 10_000,
          output_tokens: 2_000,
        },
        'POST',
        { 'x-api-key': wsKey },
      ),
    );
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.persisted).toBe(true);
    expect(j.tenant).toBe('workspace');
    expect((await (await overview()).json()).kpi.costMicros).toBeGreaterThan(before);
  });
});
