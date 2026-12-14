/**
 * 수집 스키마 — Zero-Payload 원칙을 코드로 강제한다(§3.1).
 *  - 화이트리스트에 없는 키는 저장하지 않는다(zod 기본 strip).
 *  - 금지 필드(프롬프트·응답·PII)는 요청을 거부하지 않고 버린 뒤 `dropped`로 알려 준다.
 *    (도입 첫날 400 에러로 계측이 끊기는 것이 더 큰 사고이기 때문)
 *  - user_ref는 고객사 salt로 HMAC 한 64자 hex만 허용(원문 PII 유입 차단).
 */
import { z } from 'zod';

export const FORBIDDEN_FIELDS = [
  'prompt',
  'prompts',
  'messages',
  'completion',
  'response',
  'content',
  'text',
  'input',
  'output',
  'user_email',
  'email',
  'user_name',
  'name',
  'phone',
  'address',
  'tool_args',
  'file_content',
  'image_data',
  'embedding',
] as const;

const id = (max = 128) => z.string().min(1).max(max);

export const EventSchema = z.object({
  /** 수집 멱등 키. SDK가 이벤트마다 발급하며 재전송해도 같은 값을 유지한다(구버전 클라이언트 호환을 위해 선택) */
  event_id: id(128).optional(),
  trace_id: id(128),
  span_id: z.string().max(128).optional(),
  parent_span_id: z.string().max(128).optional(),
  span_name: z.string().max(64).optional(),
  service: id(64),
  env: z.enum(['production', 'staging', 'development']).default('production'),
  feature_id: z.string().max(64).optional(),
  team_id: z.string().max(64).optional(),
  user_ref: z
    .string()
    .regex(/^[a-f0-9]{64}$/, 'user_ref는 HMAC-SHA256 64자 hex만 허용합니다')
    .optional(),
  plan_tier: z.string().max(32).optional(),
  provider: z.enum(['openai', 'anthropic', 'google', 'azure', 'bedrock', 'other']),
  model: id(64),
  input_tokens: z.number().int().min(0).max(10_000_000),
  output_tokens: z.number().int().min(0).max(10_000_000),
  cached_input_tokens: z.number().int().min(0).max(10_000_000).default(0),
  cache_write_tokens: z.number().int().min(0).max(10_000_000).default(0),
  reasoning_tokens: z.number().int().min(0).max(10_000_000).default(0),
  started_at: z.coerce.date(),
  ended_at: z.coerce.date().optional(),
  latency_ms: z.number().int().min(0).max(3_600_000).optional(),
  first_token_ms: z.number().int().min(0).optional(),
  status: z.enum(['ok', 'error', 'timeout', 'aborted']),
  error_code: z.string().max(64).optional(),
  attempt: z.number().int().min(1).max(20).default(1),
  is_retry: z.boolean().default(false),
  stream: z.boolean().default(false),
  stream_aborted: z.boolean().default(false),
  tool_calls: z.number().int().min(0).max(1000).default(0),
  accepted: z.enum(['accept', 'edit', 'reject']).optional(),
  edit_ratio: z.number().min(0).max(1).optional(),
  cost_usd_micros: z.number().int().min(0).optional(),
  tags: z.record(z.string().max(32), z.string().max(128)).default({}),
});

export type FinOpsEvent = z.infer<typeof EventSchema>;

export interface SanitizeResult {
  ok: boolean;
  event?: FinOpsEvent;
  /** 금지 필드로 버려진 키 */
  dropped: string[];
  /** 화이트리스트 밖이라 저장하지 않은 키(금지 필드 제외) */
  ignored: string[];
  errors?: string[];
}

const ALLOWED = new Set(Object.keys(EventSchema.shape));
const FORBIDDEN = new Set<string>(FORBIDDEN_FIELDS);

export function sanitizeEvent(raw: unknown): SanitizeResult {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, dropped: [], ignored: [], errors: ['이벤트는 객체여야 합니다'] };
  }
  const dropped: string[] = [];
  const ignored: string[] = [];
  for (const k of Object.keys(raw)) {
    if (FORBIDDEN.has(k)) dropped.push(k);
    else if (!ALLOWED.has(k)) ignored.push(k);
  }
  const parsed = EventSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      dropped,
      ignored,
      errors: parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`),
    };
  }
  return { ok: true, event: parsed.data, dropped, ignored };
}

export interface IngestBatchResult {
  accepted: FinOpsEvent[];
  /** accepted와 같은 순서의 금지 필드 목록(중복 이벤트는 카운터에 다시 더하지 않기 위해 분리) */
  acceptedDropped: string[][];
  rejected: { index: number; errors: string[] }[];
  dropped: string[];
  droppedCounts: Record<string, number>;
}

export const MAX_BATCH = 500;

export function sanitizeBatch(events: unknown): IngestBatchResult {
  const list = Array.isArray(events) ? events : [];
  const res: IngestBatchResult = {
    accepted: [],
    acceptedDropped: [],
    rejected: [],
    dropped: [],
    droppedCounts: {},
  };
  if (list.length > MAX_BATCH) {
    res.rejected.push({ index: -1, errors: [`배치는 최대 ${MAX_BATCH}건입니다`] });
    return res;
  }
  list.forEach((ev, index) => {
    const r = sanitizeEvent(ev);
    for (const k of r.dropped) {
      res.droppedCounts[k] = (res.droppedCounts[k] ?? 0) + 1;
    }
    if (r.ok && r.event) {
      res.accepted.push(r.event);
      res.acceptedDropped.push(r.dropped);
    } else res.rejected.push({ index, errors: r.errors ?? [] });
  });
  res.dropped = Object.keys(res.droppedCounts);
  return res;
}

/** 수락 이벤트(그대로/고쳐서/버림) — POST /v1/acceptance. 산출물 원문은 받지 않는다 */
export const AcceptanceSchema = z.object({
  service: id(64),
  trace_id: z.string().max(128).optional(),
  output_ref: z.string().max(128).optional(),
  user_ref: z
    .string()
    .regex(/^[a-f0-9]{64}$/, 'user_ref는 HMAC-SHA256 64자 hex만 허용합니다')
    .optional(),
  action: z.enum(['accept', 'edit', 'reject']),
  edit_ratio: z.number().min(0).max(1).optional(),
  handled_ms: z.number().int().min(0).max(86_400_000).optional(),
  occurred_at: z.coerce.date().optional(),
});
export type AcceptanceEvent = z.infer<typeof AcceptanceSchema>;

export function sanitizeAcceptanceBatch(events: unknown): {
  accepted: AcceptanceEvent[];
  rejected: { index: number; errors: string[] }[];
  dropped: string[];
} {
  const list = Array.isArray(events) ? events : [];
  const accepted: AcceptanceEvent[] = [];
  const rejected: { index: number; errors: string[] }[] = [];
  const dropped = new Set<string>();
  if (list.length > MAX_BATCH)
    return { accepted, rejected: [{ index: -1, errors: [`배치는 최대 ${MAX_BATCH}건입니다`] }], dropped: [] };
  list.forEach((ev, index) => {
    if (ev && typeof ev === 'object') for (const k of Object.keys(ev)) if (FORBIDDEN.has(k)) dropped.add(k);
    const r = AcceptanceSchema.safeParse(ev);
    if (r.success) accepted.push(r.data);
    else
      rejected.push({
        index,
        errors: r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`),
      });
  });
  return { accepted, rejected, dropped: [...dropped] };
}

/** 가드레일 규칙 편집 입력 */
export const GuardrailRuleInputSchema = z
  .object({
    name: z.string().max(64).default(''),
    scope_type: z.enum(['tenant', 'service']),
    scope_id: z.string().max(64).nullable().optional(),
    alert_pct: z.number().min(1).max(500),
    downgrade_pct: z.number().min(1).max(500),
    hardcap_pct: z.number().min(1).max(1000).nullable(),
    hysteresis_pct: z.number().min(0).max(50).default(5),
    cooldown_hours: z
      .number()
      .int()
      .min(0)
      .max(24 * 31)
      .default(24),
    downgrade_map: z
      .array(
        z.object({
          from: z.string().max(64),
          to: z.string().max(64),
          traffic_pct: z.number().min(0).max(100),
        }),
      )
      .max(10),
    user_downgrade: z.boolean().default(true),
    whitelist: z.array(z.string().max(64)).max(500).default([]),
    notify: z
      .array(z.enum(['email', 'slack', 'webhook']))
      .max(3)
      .default(['email']),
    auto_downgrade: z.boolean().default(false),
    active: z.boolean().default(true),
  })
  .refine((r) => r.alert_pct < r.downgrade_pct, {
    message: '경보 임계치는 자동 강등 임계치보다 낮아야 합니다',
    path: ['alert_pct'],
  })
  .refine((r) => r.hardcap_pct === null || r.hardcap_pct > r.downgrade_pct, {
    message: '하드캡은 자동 강등 임계치보다 높아야 합니다',
    path: ['hardcap_pct'],
  });
export type GuardrailRuleInput = z.infer<typeof GuardrailRuleInputSchema>;
