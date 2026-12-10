/**
 * 이벤트 수집(POST /v1/ingest/events) 저장 계층.
 * 데모 테넌트를 오염시키지 않도록 별도 `sandbox` 테넌트에 저장한다.
 * Zero-Payload: core.sanitizeBatch를 통과한 화이트리스트 필드만 INSERT 한다.
 */
import { callCostMicros, type FinOpsEvent, normalizeModel, sanitizeBatch } from '@marginproof/core';
import type { DB } from './client';
import { loadPriceBook } from './queries';

export const SANDBOX_TENANT = 'sandbox';

export interface IngestResult {
  accepted: number;
  rejected: { index: number; errors: string[] }[];
  dropped: string[];
  unpriced: number;
}

export async function ingestEvents(db: DB, body: unknown, tenantId = SANDBOX_TENANT): Promise<IngestResult> {
  const batch = sanitizeBatch(body);
  const book = await loadPriceBook(db);
  const day = new Date().toISOString().slice(0, 10);
  let unpriced = 0;

  await db.tx(async (t) => {
    for (const e of batch.accepted as FinOpsEvent[]) {
      const model = normalizeModel(e.model);
      const price = book.find(model, e.started_at.toISOString().slice(0, 10));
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
      if (!price) unpriced++;
      const service = `${tenantId}:${e.service}`;
      await t.run(
        `INSERT INTO llm_calls(tenant_id, service_id, trace_uid, span_name, provider, model, priced, input_tokens, output_tokens,
           cached_input_tokens, cache_write_tokens, reasoning_tokens, day, started_at, latency_ms, first_token_ms, status, error_code,
           attempt, is_retry, stream, stream_aborted, tool_calls, accepted, edit_ratio, cost_usd_micros, reported_cost_usd_micros)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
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
      // 같은 trace의 호출을 하루 단위로 묶는다(started_at = 그날 00:00Z)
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
          `${day}T00:00:00Z`,
          e.status,
          e.status === 'ok' && e.accepted !== 'reject' ? 1 : 0,
          e.is_retry ? 1 : 0,
          e.stream_aborted ? 1 : 0,
          cost,
        ],
      );
    }
    for (const [field, count] of Object.entries(batch.droppedCounts)) {
      await t.run(
        `INSERT INTO ingest_dropped_fields(tenant_id, day, field, count) VALUES (?, ?, ?, ?)
         ON CONFLICT(tenant_id, day, field) DO UPDATE SET count = ingest_dropped_fields.count + excluded.count`,
        [tenantId, day, field, count],
      );
    }
  });

  return { accepted: batch.accepted.length, rejected: batch.rejected, dropped: batch.dropped, unpriced };
}
