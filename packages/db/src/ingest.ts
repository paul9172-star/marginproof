/**
 * 이벤트 수집(POST /v1/ingest/events) 저장 계층.
 *  - API 키가 가리키는 워크스페이스에 저장한다. 개발용 고정 키(MARGINPROOF_INGEST_KEY)는 화면에 안 나오는 `sandbox`로.
 *  - 날짜는 이벤트 시각의 한국 날짜, 처음 보는 서비스는 자동 생성, 저장 뒤 그 기간의 집계를 다시 만든다.
 * Zero-Payload: core.sanitizeBatch를 통과한 화이트리스트 필드만 INSERT 한다.
 */
import { callCostMicros, type FinOpsEvent, normalizeModel, sanitizeBatch } from '@marginproof/core';
import type { DB } from './client';
import { ensureIngestIdempotency } from './migrations';
import { kstDay, loadPriceBook } from './queries';
import { ensureService, rebuildRollupsFor, serviceId } from './workspace';

export const SANDBOX_TENANT = 'sandbox';

export interface IngestResult {
  /** 새로 저장된 이벤트 수 */
  accepted: number;
  /** event_id가 이미 있어 저장·집계를 건너뛴 재전송 수 */
  duplicates: number;
  rejected: { index: number; errors: string[] }[];
  dropped: string[];
  unpriced: number;
}

export async function ingestEvents(db: DB, body: unknown, tenantId = SANDBOX_TENANT): Promise<IngestResult> {
  await ensureIngestIdempotency(db);
  const batch = sanitizeBatch(body);
  const book = await loadPriceBook(db, tenantId === SANDBOX_TENANT ? null : tenantId);
  const real = tenantId !== SANDBOX_TENANT;
  let unpriced = 0;
  let accepted = 0;
  let duplicates = 0;
  const droppedCounts = { ...batch.droppedCounts };
  let from = '';
  let to = '';
  const known = new Set<string>();

  await db.tx(async (t) => {
    for (const [index, e] of (batch.accepted as FinOpsEvent[]).entries()) {
      const model = normalizeModel(e.model);
      const day = kstDay(e.started_at);
      const price = book.find(model, day);
      const cost = price
        ? callCostMicros(
            {
              inputTokens: e.input_tokens,
              outputTokens: e.output_tokens,
              cachedInputTokens: e.cached_input_tokens,
              cacheWriteTokens: e.cache_write_tokens,
            },
            price,
          )
        : 0;
      const service = serviceId(tenantId, e.service);
      // 멱등 원장이 정본이다. 같은 (tenant_id, event_id) 재전송은 여기서 끝나
      // llm_calls·traces·집계·카운터 어느 것도 다시 더하지 않는다.
      if (e.event_id) {
        const key = await t.run(
          `INSERT INTO ingest_event_keys(tenant_id, event_id) VALUES (?, ?)
           ON CONFLICT(tenant_id, event_id) DO NOTHING`,
          [tenantId, e.event_id],
        );
        if (key.changes === 0) {
          duplicates++;
          for (const field of batch.acceptedDropped[index] ?? []) {
            droppedCounts[field] = Math.max(0, (droppedCounts[field] ?? 0) - 1);
          }
          continue;
        }
      }
      if (real && !known.has(service)) {
        await ensureService(t, tenantId, e.service, model);
        known.add(service);
      }
      const conflict =
        db.dialect === 'pg'
          ? 'ON CONFLICT(tenant_id, event_id, started_at) WHERE event_id IS NOT NULL DO NOTHING'
          : 'ON CONFLICT(tenant_id, event_id) WHERE event_id IS NOT NULL DO NOTHING';
      const inserted = await t.run(
        `INSERT INTO llm_calls(event_id, tenant_id, service_id, trace_uid, span_name, provider, model, priced, input_tokens, output_tokens,
           cached_input_tokens, cache_write_tokens, reasoning_tokens, day, started_at, latency_ms, first_token_ms, status, error_code,
           attempt, is_retry, stream, stream_aborted, tool_calls, accepted, edit_ratio, cost_usd_micros, reported_cost_usd_micros)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ${conflict}`,
        [
          e.event_id ?? null,
          tenantId,
          service,
          e.trace_id,
          e.span_name ?? null,
          e.provider,
          model,
          price ? 1 : 0,
          e.input_tokens,
          e.output_tokens,
          e.cached_input_tokens,
          e.cache_write_tokens,
          e.reasoning_tokens,
          day,
          e.started_at.toISOString(),
          e.latency_ms ?? null,
          e.first_token_ms ?? null,
          e.status,
          e.error_code ?? null,
          e.attempt,
          e.is_retry ? 1 : 0,
          e.stream ? 1 : 0,
          e.stream_aborted ? 1 : 0,
          e.tool_calls,
          e.accepted ?? null,
          e.edit_ratio ?? null,
          cost,
          e.cost_usd_micros ?? null,
        ],
      );
      if (inserted.changes === 0) {
        duplicates++;
        for (const field of batch.acceptedDropped[index] ?? []) {
          droppedCounts[field] = Math.max(0, (droppedCounts[field] ?? 0) - 1);
        }
        continue;
      }
      accepted++;
      if (!price) unpriced++;
      if (!from || day < from) from = day;
      if (!to || day > to) to = day;
      // 같은 trace의 호출을 하루 단위로 묶는다(started_at = 그날 00:00 KST)
      await t.run(
        `INSERT INTO traces(tenant_id, service_id, trace_uid, feature_id, user_ref, plan_tier, day, started_at, status, success,
           call_count, retry_count, stream_aborted, cost_usd_micros)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
         ON CONFLICT(tenant_id, trace_uid, started_at) DO UPDATE SET
           call_count = traces.call_count + 1, retry_count = traces.retry_count + excluded.retry_count,
           stream_aborted = CASE WHEN excluded.stream_aborted > traces.stream_aborted THEN excluded.stream_aborted ELSE traces.stream_aborted END,
           cost_usd_micros = traces.cost_usd_micros + excluded.cost_usd_micros,
           status = excluded.status, success = excluded.success`,
        [
          tenantId,
          service,
          e.trace_id,
          e.feature_id ?? null,
          e.user_ref ?? null,
          e.plan_tier ?? null,
          day,
          `${day}T00:00:00+09:00`,
          e.status,
          e.status === 'ok' && e.accepted !== 'reject' ? 1 : 0,
          e.is_retry ? 1 : 0,
          e.stream_aborted ? 1 : 0,
          cost,
        ],
      );
    }
    const today = kstDay(new Date());
    for (const [field, count] of Object.entries(droppedCounts)) {
      if (count === 0) continue;
      await t.run(
        `INSERT INTO ingest_dropped_fields(tenant_id, day, field, count) VALUES (?, ?, ?, ?)
         ON CONFLICT(tenant_id, day, field) DO UPDATE SET count = ingest_dropped_fields.count + excluded.count`,
        [tenantId, today, field, count],
      );
    }
    if (real && from) await rebuildRollupsFor(t, tenantId, from, to);
  });

  return { accepted, duplicates, rejected: batch.rejected, dropped: batch.dropped, unpriced };
}
