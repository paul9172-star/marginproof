import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { PRICE_SEED } from '@marginproof/core';
import { type DemoDataset, generateDemo, mulberry32, SCENARIO } from '@marginproof/demo-data';
import { analyzeDiff } from '@marginproof/pr-bot';
import { type DB, databaseUrl, dbPath, findRepoRoot, openForWrite } from './client';
import { type Dialect, SqliteSql } from './sql';
import { getTraceProfile, rebuildGuardrailEvents, savePrCheck } from './stage23';

export const TENANT = SCENARIO.tenantId;

/** 이 순서의 역순으로 지운다(PG 리셋) */
export const TABLES = [
  'meta',
  'tenants',
  'services',
  'model_pricing',
  'fx_rates',
  'traces',
  'llm_calls',
  'ingest_event_keys',
  'rate_limits',
  'rollup_daily',
  'user_usage_daily',
  'subscriptions',
  'budget_rules',
  'guardrail_rules',
  'guardrail_events',
  'eval_runs',
  'service_settings',
  'acceptance_events',
  'pr_checks',
  'simulation_runs',
  'ingest_dropped_fields',
  'audit_logs',
  'api_keys',
  'csv_imports',
] as const;

export function schemaSql(dialect: Dialect = 'sqlite'): string {
  return readFileSync(
    join(findRepoRoot(), `packages/db/sql/${dialect === 'pg' ? 'pg' : 'sqlite'}/001_init.sql`),
    'utf8',
  );
}

/**
 * 데모 DB를 처음부터 다시 만든다.
 *  - DATABASE_URL이 있으면 PostgreSQL: Marginproof 테이블만 DROP 후 스키마 적용(다른 테이블은 건드리지 않음)
 *  - 없으면 SQLite 파일을 지우고 새로 만든다
 */
export async function resetDatabase(
  p = dbPath(),
  url: string | null = databaseUrl(),
): Promise<{ target: string; ms: number; data: DemoDataset }> {
  const t0 = Date.now();
  if (!url) {
    for (const suffix of ['', '-wal', '-shm']) {
      if (existsSync(p + suffix)) rmSync(p + suffix);
    }
  }
  const db = await openForWrite(p, url);
  try {
    if (db.dialect === 'pg') {
      await db.exec(`DROP TABLE IF EXISTS ${[...TABLES].reverse().join(', ')} CASCADE;`);
      await db.exec(schemaSql('pg'));
    } else {
      await db.exec(schemaSql('sqlite'));
    }
    const data = generateDemo();
    await seed(db, data);
    if (db instanceof SqliteSql) {
      // 배포(읽기 전용)에서도 열리도록 WAL을 정리하고 단일 파일(DELETE 저널)로 남긴다
      db.raw.pragma('wal_checkpoint(TRUNCATE)');
      db.raw.pragma('journal_mode = DELETE');
    }
    return { target: url ? redact(url) : p, ms: Date.now() - t0, data };
  } finally {
    await db.close();
  }
}

/** 연결 문자열의 비밀번호를 가린다(로그용) */
export function redact(url: string): string {
  return url.replace(/(\/\/[^:/@]+:)[^@]*@/, '$1****@');
}

function dayOf(subscribedDay: number): string {
  // 이전 달 가입자는 2026-11-01로 기록
  if (subscribedDay <= 0) return '2026-11-01';
  return `${SCENARIO.month}-${String(subscribedDay).padStart(2, '0')}`;
}

export async function seed(db: DB, data: DemoDataset): Promise<void> {
  const svcId = new Map(data.services.map((s) => [s.slug, s.id]));
  const month1 = `${data.scenario.month}-01`;

  await db.tx(async (t) => {
    await t.insertMany(
      'meta',
      ['key', 'value'],
      [
        ['scenario', JSON.stringify(data.scenario)],
        ['seeded_at', new Date().toISOString()],
      ],
    );
    await t.run('INSERT INTO tenants(id, name, plan, usd_krw) VALUES (?, ?, ?, ?)', [
      TENANT,
      data.scenario.company,
      'team',
      data.scenario.usdKrw,
    ]);
    await t.insertMany(
      'model_pricing',
      [
        'provider',
        'model',
        'label',
        'effective_from',
        'input_milli',
        'output_milli',
        'cached_input_milli',
        'cache_write_milli',
        'input_micro',
        'output_micro',
        'cached_input_micro',
        'cache_write_micro',
        'source_note',
      ],
      PRICE_SEED.map((p) => [
        p.provider,
        p.model,
        p.label,
        p.effectiveFrom,
        Math.round(p.inputMicro / 1000),
        Math.round(p.outputMicro / 1000),
        p.cachedInputMicro === undefined ? null : Math.round(p.cachedInputMicro / 1000),
        p.cacheWriteMicro === undefined ? null : Math.round(p.cacheWriteMicro / 1000),
        p.inputMicro,
        p.outputMicro,
        p.cachedInputMicro ?? null,
        p.cacheWriteMicro ?? null,
        p.sourceNote,
      ]),
    );
    await t.insertMany(
      'fx_rates',
      ['currency', 'date', 'krw'],
      Array.from({ length: data.scenario.elapsedDays }, (_, i) => [
        'USD',
        `${data.scenario.month}-${String(i + 1).padStart(2, '0')}`,
        data.scenario.usdKrw,
      ]),
    );
    await t.insertMany(
      'services',
      [
        'id',
        'tenant_id',
        'slug',
        'name',
        'kind',
        'provider',
        'primary_model',
        'downgrade_model',
        'owner_team',
        'steps',
        'quality_rule',
        'sort_order',
      ],
      data.services.map((s, i) => [
        s.id,
        TENANT,
        s.slug,
        s.name,
        s.kind,
        s.provider,
        s.model,
        s.downgradeModel,
        s.ownerTeam,
        JSON.stringify(s.steps),
        s.qualityRule,
        i + 1,
      ]),
    );
    await t.insertMany(
      'budget_rules',
      ['tenant_id', 'scope_type', 'scope_id', 'amount_krw', 'effective_from'],
      [
        ...data.services.map((s) => [TENANT, 'service', s.id, s.budgetKrw, month1]),
        [TENANT, 'tenant', null, data.companyBudgetKrw, month1],
      ],
    );
    await t.insertMany(
      'guardrail_rules',
      [
        'tenant_id',
        'name',
        'scope_type',
        'scope_id',
        'alert_pct',
        'downgrade_pct',
        'hardcap_pct',
        'downgrade_map',
        'user_downgrade',
        'auto_downgrade',
      ],
      [
        ...data.services.map((s) => [
          TENANT,
          `${s.name} 예산 가드레일`,
          'service',
          s.id,
          80,
          100,
          120,
          JSON.stringify([{ from: s.model, to: s.downgradeModel, traffic_pct: 100 }]),
          1,
          0,
        ]),
        [TENANT, '전사 AI 예산', 'tenant', null, 80, 100, null, '[]', 0, 0],
      ],
    );
    // ROI 가정값(고객 입력) — 사내 번역기: 사람이 문서 1건 번역·검토에 10분(보수적), 시간당 ₩35,000
    await t.run('INSERT INTO service_settings(service_id, std_minutes, hourly_krw) VALUES (?, ?, ?)', [
      'svc_translate',
      10,
      35_000,
    ]);

    await t.insertMany(
      'subscriptions',
      [
        'tenant_id',
        'service_id',
        'user_ref',
        'short_id',
        'plan_name',
        'billing_period',
        'fee_krw',
        'seats',
        'started_at',
      ],
      data.subscriptions.map((s) => [
        TENANT,
        svcId.get(s.service),
        s.userRef,
        s.shortId,
        s.plan,
        s.billingPeriod,
        s.monthlyFeeKrw,
        s.seats,
        dayOf(s.subscribedDay),
      ]),
    );
    await t.insertMany(
      'traces',
      [
        'tenant_id',
        'service_id',
        'trace_uid',
        'feature_id',
        'user_ref',
        'plan_tier',
        'day',
        'started_at',
        'status',
        'success',
        'call_count',
        'retry_count',
        'stream_aborted',
        'cost_usd_micros',
      ],
      data.traces.map((x) => [
        TENANT,
        svcId.get(x.service),
        x.uid,
        x.featureId,
        x.userRef,
        x.plan,
        x.day,
        x.startedAt,
        x.status,
        x.success ? 1 : 0,
        x.callCount,
        x.retryCount,
        x.streamAborted ? 1 : 0,
        x.costMicros,
      ]),
    );
    await t.insertMany(
      'llm_calls',
      [
        'tenant_id',
        'service_id',
        'trace_uid',
        'span_name',
        'provider',
        'model',
        'input_tokens',
        'output_tokens',
        'cached_input_tokens',
        'cache_write_tokens',
        'day',
        'started_at',
        'latency_ms',
        'first_token_ms',
        'status',
        'error_code',
        'attempt',
        'is_retry',
        'stream',
        'stream_aborted',
        'accepted',
        'cost_usd_micros',
      ],
      data.calls.map((c) => [
        TENANT,
        svcId.get(c.service),
        c.traceUid,
        c.step,
        c.provider,
        c.model,
        c.inputTokens,
        c.outputTokens,
        c.cachedInputTokens,
        c.cacheWriteTokens,
        c.day,
        c.startedAt,
        c.latencyMs,
        c.firstTokenMs,
        c.status,
        c.errorCode,
        c.attempt,
        c.isRetry ? 1 : 0,
        c.stream ? 1 : 0,
        c.streamAborted ? 1 : 0,
        c.accepted,
        c.costMicros,
      ]),
    );
    await t.insertMany(
      'eval_runs',
      [
        'tenant_id',
        'service_id',
        'baseline_model',
        'candidate_model',
        'sample_size',
        'score_baseline',
        'score_candidate',
        'judge_cost_krw',
        'human_sample_size',
        'confidence',
      ],
      data.evals.map((e) => [
        TENANT,
        svcId.get(e.service),
        e.baselineModel,
        e.candidateModel,
        e.sampleSize,
        e.scoreBaseline,
        e.scoreCandidate,
        e.judgeCostKrw,
        e.humanSampleSize,
        e.confidence,
      ]),
    );
    await rebuildRollups(t);
    await seedAcceptance(t, data);
  });
  // 아래는 집계(rollup) 결과를 읽어야 해서 순서대로
  await db.tx(async (t) => {
    await seedPrChecks(t);
    await rebuildGuardrailEvents(t);
  });
}

/** 수락 이벤트: 번역기 호출의 accepted에서 만든다(edit_ratio·처리시간은 결정론적 난수) */
async function seedAcceptance(db: DB, data: DemoDataset): Promise<void> {
  const rng = mulberry32(2026);
  const userOf = new Map(data.traces.filter((t) => t.service === 'translate').map((t) => [t.uid, t.userRef]));
  const rows: unknown[][] = [];
  for (const c of data.calls) {
    if (c.service !== 'translate' || !c.accepted) continue;
    const editRatio = c.accepted === 'edit' ? Math.round((0.08 + rng() * 0.42) * 1000) / 1000 : null;
    const handled = Math.round(
      (c.accepted === 'edit' ? 240 : c.accepted === 'accept' ? 45 : 20) * 1000 * (0.6 + rng() * 0.8),
    );
    rows.push([
      TENANT,
      'svc_translate',
      c.traceUid,
      userOf.get(c.traceUid) ?? null,
      `doc-${c.traceUid}`,
      c.accepted,
      editRatio,
      handled,
      c.day,
      c.startedAt,
    ]);
  }
  await db.insertMany(
    'acceptance_events',
    [
      'tenant_id',
      'service_id',
      'trace_uid',
      'user_ref',
      'output_ref',
      'action',
      'edit_ratio',
      'handled_ms',
      'day',
      'occurred_at',
    ],
    rows,
  );
}

/**
 * 데모 PR 체크: 픽스처 diff를 실측 프로파일로 실제 분석해 저장한다(숫자는 pr-bot 계산 결과).
 * 머지된 PR의 "배포 후 7일 실측"은 데모용 가상값이다(보정 리포트 화면 시연용) — 화면에 그렇게 표시한다.
 */
async function seedPrChecks(db: DB): Promise<void> {
  const dir = join(findRepoRoot(), 'packages/pr-bot/fixtures');
  const prs: {
    n: number;
    title: string;
    author: string;
    fixture: string;
    service: string;
    day: number;
    merged: number | null;
    actualFactor: number | null;
    labels?: string[];
  }[] = [
    {
      n: 141,
      title: 'feat(cs): 환불 정책 표를 시스템 프롬프트에 추가',
      author: 'jiwoo',
      fixture: 'prompt-growth',
      service: 'chatbot',
      day: 2,
      merged: 3,
      actualFactor: 1.08,
    },
    {
      n: 142,
      title: 'perf(resume): 구조 분석 단계를 Haiku로',
      author: 'hyunwoo',
      fixture: 'model-downgrade',
      service: 'resume',
      day: 3,
      merged: 4,
      actualFactor: 0.62,
    },
    {
      n: 143,
      title: 'chore(rag): 검색 결과 10개로 확대',
      author: 'seoyeon',
      fixture: 'rag-topk',
      service: 'chatbot',
      day: 5,
      merged: 6,
      actualFactor: 1.11,
    },
    {
      n: 144,
      title: 'style: 버튼 여백 조정',
      author: 'minsu',
      fixture: 'no-ai',
      service: 'chatbot',
      day: 6,
      merged: 6,
      actualFactor: 1.0,
    },
    {
      n: 145,
      title: 'refactor(resume): 시스템 프롬프트 캐시 제거',
      author: 'minsu',
      fixture: 'cache-removed',
      service: 'resume',
      day: 8,
      merged: null,
      actualFactor: null,
      labels: ['cost-override'],
    },
    {
      n: 146,
      title: 'feat(resume): 문항별 첨삭을 질문마다 호출',
      author: 'jiwoo',
      fixture: 'loop-call',
      service: 'resume',
      day: 9,
      merged: null,
      actualFactor: null,
    },
  ];
  for (const pr of prs) {
    const profile = await getTraceProfile(db, pr.service);
    if (!profile) continue;
    const r = analyzeDiff({
      diff: readFileSync(join(dir, `${pr.fixture}.diff`), 'utf8'),
      profile,
      config: `service: ${pr.service}\n`,
      labels: pr.labels,
    });
    const at = (d: number, h: number) =>
      `2026-12-${String(d).padStart(2, '0')}T${String(h).padStart(2, '0')}:20:00+09:00`;
    const p = r.prediction;
    // 실측 = base + (예측 변화량 × 계수) — 예측이 맞은 정도를 계수로 표현(데모 가상값)
    const actual =
      pr.actualFactor === null
        ? null
        : p.base.unitKrw +
          (p.head.unitKrw - p.base.unitKrw) * pr.actualFactor +
          (pr.fixture === 'no-ai' ? p.base.unitKrw * 0.004 : 0);
    await savePrCheck(db, r, {
      repo: 'harumarket/shop',
      prNumber: pr.n,
      title: pr.title,
      author: pr.author,
      baseSha: `b${pr.n}`,
      headSha: `h${pr.n}`,
      createdAt: at(pr.day, 14),
      mergedAt: pr.merged === null ? null : at(pr.merged, 11),
      actualUnitKrw: actual,
    });
  }
}

/** 시간당 rollup 크론이 하는 일과 같은 SQL(SQLite·PostgreSQL 공통) */
export async function rebuildRollups(db: DB): Promise<void> {
  await db.exec(`
    DELETE FROM rollup_daily;
    INSERT INTO rollup_daily(tenant_id, service_id, day, calls, traces, retries, aborted, input_tokens, output_tokens, cost_usd_micros, success_traces, untagged_traces)
    SELECT c.tenant_id, c.service_id, c.day, c.calls, COALESCE(t.traces, 0), c.retries, c.aborted, c.inp, c.outp, c.cost,
           COALESCE(t.success, 0), COALESCE(t.untagged, 0)
      FROM (SELECT tenant_id, service_id, day, COUNT(*) AS calls, SUM(is_retry) AS retries, SUM(stream_aborted) AS aborted,
                   SUM(input_tokens) AS inp, SUM(output_tokens) AS outp, SUM(cost_usd_micros) AS cost
              FROM llm_calls WHERE priced = 1 GROUP BY tenant_id, service_id, day) c
      LEFT JOIN (SELECT tenant_id, service_id, day, COUNT(*) AS traces, SUM(success) AS success,
                        SUM(CASE WHEN user_ref IS NULL THEN 1 ELSE 0 END) AS untagged
                   FROM traces GROUP BY tenant_id, service_id, day) t
        ON t.tenant_id = c.tenant_id AND t.service_id = c.service_id AND t.day = c.day;

    DELETE FROM user_usage_daily;
    INSERT INTO user_usage_daily(tenant_id, service_id, user_ref, day, traces, calls, cost_usd_micros)
    SELECT tenant_id, service_id, user_ref, day, COUNT(*), SUM(call_count), SUM(cost_usd_micros)
      FROM traces
     WHERE user_ref IS NOT NULL
     GROUP BY tenant_id, service_id, user_ref, day;
  `);
}
