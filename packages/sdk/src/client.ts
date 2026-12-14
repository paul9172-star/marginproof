/**
 * Marginproof SDK 클라이언트.
 *
 *   const mp = new Marginproof({ key: process.env.MARGINPROOF_KEY!, service: 'chatbot' });
 *   const res = await mp.track({ traceId, featureId: 'refund_qa', userId, planTier: 'pro' },
 *     () => openai.chat.completions.create({ model: 'gpt-4o', messages }));
 *
 * 원칙
 *  - Zero-Payload: 응답에서 model·usage만 읽는다. 프롬프트·응답 본문은 이벤트에 들어갈 경로가 없다.
 *  - fail-open: 계측 실패는 절대 서비스 장애가 되지 않는다. SDK 자체 오류는 throw하지 않고 onError로만 알린다.
 *    (사용자 함수가 던진 에러는 그대로 다시 던진다 — 원래 동작을 바꾸지 않는다)
 *  - 비동기 배치: 5초 또는 100건마다 전송, 실패 시 지수 백오프 3회(최대 30초), 그래도 실패하면 메모리 큐 보관
 *    (+ 선택: queueFile에 JSONL로 남겨 프로세스 재시작 후 복구)
 */
import { type NormalizedUsage, normalizeUsage, type Provider } from './usage.js';

export interface MarginproofOptions {
  /** ingest API 키 */
  key: string;
  /** 기본 서비스 슬러그(필수 태그) */
  service: string;
  /** 기본: http://localhost:3000/api/v1/ingest/events */
  endpoint?: string;
  env?: 'production' | 'staging' | 'development';
  /** userId를 HMAC 할 고객사 salt. 없으면 userId는 이미 64자 hex여야 한다(아니면 버림) */
  userSalt?: string;
  flushIntervalMs?: number;
  maxBatch?: number;
  /** 메모리 큐 상한(넘치면 오래된 것부터 버림) */
  maxQueue?: number;
  maxRetries?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  /** Node 전용: 전송 실패분을 JSONL로 보관했다가 다음 실행 때 다시 보낸다 */
  queueFile?: string;
  /** 테스트·특수 런타임용 */
  fetch?: typeof fetch;
  onError?: (err: unknown) => void;
  /** 이벤트를 보내지 않고 콘솔에만 찍기(개발용) */
  dryRun?: boolean;
  /** 서버가 dropped(금지 필드)를 돌려줄 때 처음 3회 경고 */
  warn?: (msg: string) => void;
}

export interface TrackContext {
  traceId: string;
  /** 수집 멱등 키. 생략하면 SDK가 이벤트마다 UUID를 발급한다. 직접 줄 때는 호출마다 유일해야 한다 */
  eventId?: string;
  /** 단계 이름(예: analyze, critique) — 업무 1건 안의 단계별 원가 분해에 쓰인다 */
  step?: string;
  spanId?: string;
  parentSpanId?: string;
  featureId?: string;
  teamId?: string;
  /** 원문 유저 ID. SDK가 userSalt로 HMAC-SHA256 해서 user_ref로만 보낸다 */
  userId?: string;
  planTier?: string;
  service?: string;
  provider?: Provider;
  /** 응답에 model이 없을 때 */
  model?: string;
  attempt?: number;
  isRetry?: boolean;
  stream?: boolean;
  tags?: Record<string, string>;
}

/** 서버 ingest 스키마(packages/core/src/schema.ts)와 같은 필드 이름 */
export interface IngestEvent {
  /** 수집 멱등 키 — 재시도·큐 복구에서도 바뀌지 않는다 */
  event_id: string;
  trace_id: string;
  span_id?: string;
  parent_span_id?: string;
  span_name?: string;
  service: string;
  env: string;
  feature_id?: string;
  team_id?: string;
  user_ref?: string;
  plan_tier?: string;
  provider: Provider;
  model: string;
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens: number;
  cache_write_tokens: number;
  reasoning_tokens: number;
  started_at: string;
  ended_at?: string;
  latency_ms?: number;
  first_token_ms?: number;
  status: 'ok' | 'error' | 'timeout' | 'aborted';
  error_code?: string;
  attempt: number;
  is_retry: boolean;
  stream: boolean;
  stream_aborted: boolean;
  accepted?: 'accept' | 'edit' | 'reject';
  edit_ratio?: number;
  tags?: Record<string, string>;
}

export interface ManualRecord extends TrackContext {
  usage: Partial<NormalizedUsage> & { inputTokens: number; outputTokens: number };
  status?: IngestEvent['status'];
  errorCode?: string;
  startedAt?: Date;
  endedAt?: Date;
  firstTokenMs?: number;
  streamAborted?: boolean;
}

const HEX64 = /^[a-f0-9]{64}$/;
const DEFAULT_ENDPOINT = 'http://localhost:3000/api/v1/ingest/events';

export class Marginproof {
  private readonly o: Required<
    Omit<MarginproofOptions, 'userSalt' | 'queueFile' | 'fetch' | 'onError' | 'warn'>
  > &
    Pick<MarginproofOptions, 'userSalt' | 'queueFile' | 'fetch' | 'onError' | 'warn'>;
  private queue: IngestEvent[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private flushing: Promise<void> | null = null;
  private warnings = 0;
  private restored = false;
  /** 아직 큐에 들어가지 않은 이벤트(유저 ID 해시 등 비동기 조립 중) — flush가 기다린다 */
  private readonly building = new Set<Promise<unknown>>();

  constructor(opts: MarginproofOptions) {
    this.o = {
      endpoint: DEFAULT_ENDPOINT,
      env: 'production',
      flushIntervalMs: 5_000,
      maxBatch: 100,
      maxQueue: 10_000,
      maxRetries: 3,
      retryBaseMs: 1_000,
      retryMaxMs: 30_000,
      dryRun: false,
      ...opts,
    };
    if (this.o.flushIntervalMs > 0) {
      this.timer = setInterval(() => void this.flush(), this.o.flushIntervalMs);
      (this.timer as { unref?: () => void }).unref?.();
    }
  }

  /**
   * LLM 호출을 감싸 메타데이터만 기록한다. fn의 반환값을 그대로 돌려준다.
   * fn이 { result, usage } 형태를 돌려주면 usage를 쓰고 result를 반환한다.
   */
  async track<T>(ctx: TrackContext, fn: () => Promise<T>): Promise<T> {
    const startedAt = new Date();
    const t0 = now();
    let result: T;
    try {
      result = await fn();
    } catch (err) {
      // 큐에 들어간 뒤에 돌려준다 — 바로 shutdown()해도 빠지지 않게(실패해도 throw하지 않음)
      await this.safe(() =>
        this.enqueue(ctx, startedAt, t0, null, {
          status: isTimeout(err) ? 'timeout' : 'error',
          errorCode: errorCode(err),
        }),
      );
      throw err;
    }
    const unwrapped = unwrap(result);
    await this.safe(() => this.enqueue(ctx, startedAt, t0, unwrapped.usageSource, { status: 'ok' }));
    return unwrapped.value as T;
  }

  /** 스트리밍처럼 usage를 나중에 아는 경우 직접 기록 */
  record(r: ManualRecord): void {
    this.safe(async () => {
      const startedAt = r.startedAt ?? new Date();
      const ended = r.endedAt ?? new Date();
      const ev = await this.buildEvent(
        r,
        startedAt,
        ended.getTime() - startedAt.getTime(),
        {
          provider: r.usage.provider ?? r.provider ?? 'other',
          model: r.usage.model ?? r.model ?? null,
          inputTokens: r.usage.inputTokens,
          outputTokens: r.usage.outputTokens,
          cachedInputTokens: r.usage.cachedInputTokens ?? 0,
          cacheWriteTokens: r.usage.cacheWriteTokens ?? 0,
          reasoningTokens: r.usage.reasoningTokens ?? 0,
        },
        {
          status: r.status ?? (r.streamAborted ? 'aborted' : 'ok'),
          errorCode: r.errorCode,
          firstTokenMs: r.firstTokenMs,
          streamAborted: r.streamAborted,
        },
      );
      if (ev) this.push(ev);
    });
  }

  /** 산출물 수락 이벤트(그대로/고쳐서/버림) — 행동 기반 ROI */
  async accept(input: {
    traceId?: string;
    outputRef?: string;
    userId?: string;
    service?: string;
    action: 'accept' | 'edit' | 'reject';
    editRatio?: number;
    handledMs?: number;
  }): Promise<void> {
    try {
      const userRef = await this.userRef(input.userId);
      const url = this.o.endpoint.replace(/\/ingest\/events$/, '/acceptance');
      await this.post(url, {
        events: [
          {
            service: input.service ?? this.o.service,
            trace_id: input.traceId,
            output_ref: input.outputRef,
            user_ref: userRef,
            action: input.action,
            edit_ratio: input.editRatio,
            handled_ms: input.handledMs,
            occurred_at: new Date().toISOString(),
          },
        ],
      });
    } catch (err) {
      this.o.onError?.(err);
    }
  }

  /** 큐를 비운다. 동시 호출은 하나로 합친다 */
  flush(): Promise<void> {
    if (this.flushing) return this.flushing;
    this.flushing = this.doFlush().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  /** 종료 전 호출(서버리스 핸들러 끝, 프로세스 종료 훅) */
  async shutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.flush();
  }

  /** 테스트·디버그용 */
  pending(): readonly IngestEvent[] {
    return this.queue;
  }

  // ── 내부 ──────────────────────────────────────────────────────
  private async enqueue(
    ctx: TrackContext,
    startedAt: Date,
    t0: number,
    usageSource: unknown,
    s: { status: IngestEvent['status']; errorCode?: string },
  ): Promise<void> {
    const usage = usageSource ? normalizeUsage(usageSource, ctx.provider) : null;
    const ev = await this.buildEvent(
      ctx,
      startedAt,
      Math.round(now() - t0),
      usage ?? {
        provider: ctx.provider ?? 'other',
        model: ctx.model ?? null,
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
      },
      s,
    );
    if (ev) this.push(ev);
  }

  private async buildEvent(
    ctx: TrackContext,
    startedAt: Date,
    latencyMs: number,
    u: NormalizedUsage,
    s: { status: IngestEvent['status']; errorCode?: string; firstTokenMs?: number; streamAborted?: boolean },
  ): Promise<IngestEvent | null> {
    const model = u.model ?? ctx.model;
    if (!model) {
      this.o.onError?.(
        new Error('Marginproof: model을 알 수 없어 이벤트를 버렸습니다(track ctx.model로 지정하세요)'),
      );
      return null;
    }
    // 화이트리스트 필드만 명시적으로 조립 — 본문이 섞일 경로가 없다
    const ev: IngestEvent = {
      event_id: ctx.eventId ?? newEventId(),
      trace_id: ctx.traceId,
      span_id: ctx.spanId,
      parent_span_id: ctx.parentSpanId,
      span_name: ctx.step,
      service: ctx.service ?? this.o.service,
      env: this.o.env,
      feature_id: ctx.featureId,
      team_id: ctx.teamId,
      user_ref: await this.userRef(ctx.userId),
      plan_tier: ctx.planTier,
      provider: ctx.provider ?? u.provider,
      model,
      input_tokens: u.inputTokens,
      output_tokens: u.outputTokens,
      cached_input_tokens: u.cachedInputTokens,
      cache_write_tokens: u.cacheWriteTokens,
      reasoning_tokens: u.reasoningTokens,
      started_at: startedAt.toISOString(),
      ended_at: new Date(startedAt.getTime() + Math.max(0, latencyMs)).toISOString(),
      latency_ms: Math.max(0, latencyMs),
      first_token_ms: s.firstTokenMs,
      status: s.status,
      error_code: s.errorCode,
      attempt: ctx.attempt ?? 1,
      is_retry: ctx.isRetry ?? (ctx.attempt ?? 1) > 1,
      stream: ctx.stream ?? false,
      stream_aborted: s.streamAborted ?? false,
      tags: ctx.tags,
    };
    return stripUndefined(ev);
  }

  private async userRef(userId: string | undefined): Promise<string | undefined> {
    if (!userId) return undefined;
    if (HEX64.test(userId)) return userId;
    if (!this.o.userSalt) {
      this.warnOnce('Marginproof: userSalt가 없어 userId를 보내지 않았습니다(원문 ID는 전송하지 않음)');
      return undefined;
    }
    return hmacSha256Hex(this.o.userSalt, userId);
  }

  private push(ev: IngestEvent): void {
    ev.event_id ||= newEventId();
    this.queue.push(ev);
    if (this.queue.length > this.o.maxQueue) this.queue.splice(0, this.queue.length - this.o.maxQueue);
    if (this.queue.length >= this.o.maxBatch) void this.flush();
  }

  private async doFlush(): Promise<void> {
    // record()처럼 기다리지 않는 호출이 아직 조립 중이면 먼저 끝낸다
    if (this.building.size) await Promise.allSettled([...this.building]);
    if (!this.restored) {
      this.restored = true;
      await this.restoreQueueFile();
    }
    while (this.queue.length > 0) {
      const batch = this.queue.slice(0, Math.min(this.o.maxBatch, 500));
      // 앞에서부터 몇 건이 처리됐는지(413으로 쪼개 보내다 중간에 실패해도 보낸 만큼만 큐에서 뺀다 → 중복 전송 없음)
      const done = await this.sendWithRetry(batch);
      this.queue.splice(0, done);
      if (done < batch.length) {
        await this.persistQueueFile();
        return;
      }
    }
  }

  /** 배치를 보내고, 앞에서부터 처리(저장 또는 재시도해도 소용없어 버림)된 건수를 돌려준다 */
  private async sendWithRetry(batch: IngestEvent[]): Promise<number> {
    if (this.o.dryRun) {
      console.info('[marginproof:dry-run]', JSON.stringify(batch));
      return batch.length;
    }
    for (let attempt = 0; attempt <= this.o.maxRetries; attempt++) {
      let waitMs = Math.min(this.o.retryMaxMs, this.o.retryBaseMs * 2 ** attempt);
      try {
        const res = await this.post(this.o.endpoint, { events: batch });
        if (res.ok) {
          const body = (await res.json().catch(() => ({}))) as { dropped?: string[] };
          if (body.dropped?.length)
            this.warnOnce(`Marginproof: 서버가 금지 필드를 버렸습니다: ${body.dropped.join(', ')}`);
          return batch.length;
        }
        // 413(본문이 너무 큼): 반으로 나눠 다시 보낸다. 1건짜리도 크면 버리고 알림
        if (res.status === 413) {
          if (batch.length === 1) {
            this.o.onError?.(
              new Error('Marginproof ingest 413: 이벤트 1건이 상한보다 큽니다(태그를 줄이세요)'),
            );
            return 1;
          }
          const mid = Math.ceil(batch.length / 2);
          const first = await this.sendWithRetry(batch.slice(0, mid));
          if (first < mid) return first;
          return mid + (await this.sendWithRetry(batch.slice(mid)));
        }
        // 4xx(429 제외)는 재시도해도 같다 → 버리고 알림
        if (res.status >= 400 && res.status < 500 && res.status !== 429) {
          this.o.onError?.(
            new Error(`Marginproof ingest ${res.status}: ${await res.text().catch(() => '')}`),
          );
          return batch.length;
        }
        // 429·503: 서버가 Retry-After(초)를 주면 그만큼은 기다린다(최대 2분)
        const ra = Number(res.headers.get('retry-after'));
        if (Number.isFinite(ra) && ra > 0) waitMs = Math.max(waitMs, Math.min(ra * 1000, 120_000));
      } catch (err) {
        if (attempt === this.o.maxRetries) this.o.onError?.(err);
      }
      if (attempt < this.o.maxRetries) await sleep(waitMs);
    }
    return 0;
  }

  private post(url: string, body: unknown): Promise<Response> {
    const f = this.o.fetch ?? globalThis.fetch;
    return f(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': this.o.key },
      body: JSON.stringify(body),
    });
  }

  private async persistQueueFile(): Promise<void> {
    if (!this.o.queueFile || this.queue.length === 0) return;
    try {
      const fs = await import('node:fs/promises');
      await fs.writeFile(this.o.queueFile, `${this.queue.map((e) => JSON.stringify(e)).join('\n')}\n`);
    } catch (err) {
      this.o.onError?.(err);
    }
  }

  private async restoreQueueFile(): Promise<void> {
    if (!this.o.queueFile) return;
    try {
      const fs = await import('node:fs/promises');
      const text = await fs.readFile(this.o.queueFile, 'utf8').catch(() => '');
      if (!text.trim()) return;
      const restored = text
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as IngestEvent);
      // 구버전 큐 파일에는 event_id가 없다. 복구 시 한 번 발급하면 이후 재시도·재보관에서도 유지된다
      for (const ev of restored) ev.event_id ||= newEventId();
      this.queue = [...restored, ...this.queue].slice(-this.o.maxQueue);
      await fs.writeFile(this.o.queueFile, '');
    } catch (err) {
      this.o.onError?.(err);
    }
  }

  /** SDK 내부 작업을 실행한다. 절대 throw·reject하지 않고, 비동기면 flush가 기다릴 수 있게 추적한다 */
  private safe(fn: () => unknown): Promise<void> {
    try {
      const r = fn();
      if (r instanceof Promise) {
        const p = r.then(
          () => undefined,
          (e) => this.o.onError?.(e),
        );
        this.building.add(p);
        void p.finally(() => this.building.delete(p));
        return p as Promise<void>;
      }
    } catch (err) {
      this.o.onError?.(err);
    }
    return Promise.resolve();
  }

  private warnOnce(msg: string): void {
    if (this.warnings >= 3) return;
    this.warnings++;
    (this.o.warn ?? console.warn)(msg);
  }
}

function unwrap(result: unknown): { value: unknown; usageSource: unknown } {
  if (result && typeof result === 'object' && 'result' in result && 'usage' in result) {
    const r = result as { result: unknown; usage: unknown; model?: unknown };
    const src =
      r.usage && typeof r.usage === 'object'
        ? { model: r.model ?? (r.result as { model?: unknown })?.model, usage: r.usage }
        : r.result;
    return { value: r.result, usageSource: src };
  }
  return { value: result, usageSource: result };
}

function isTimeout(err: unknown): boolean {
  const e = err as { name?: string; code?: string; status?: number } | null;
  return (
    e?.name === 'AbortError' || e?.name === 'TimeoutError' || e?.code === 'ETIMEDOUT' || e?.status === 408
  );
}

function errorCode(err: unknown): string | undefined {
  const e = err as { status?: number; code?: string; name?: string } | null;
  if (e?.status === 429) return 'rate_limit';
  const c = e?.code ?? (e?.status ? `http_${e.status}` : e?.name);
  return c ? String(c).slice(0, 64) : undefined;
}

function stripUndefined<T extends object>(o: T): T {
  for (const k of Object.keys(o) as (keyof T)[]) if (o[k] === undefined) delete o[k];
  return o;
}

function newEventId(): string {
  const c = globalThis.crypto;
  if (typeof c?.randomUUID === 'function') return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof c?.getRandomValues === 'function') c.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const now = () => globalThis.performance?.now?.() ?? Date.now();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** HMAC-SHA256 hex (WebCrypto — Node 20+, 브라우저, Edge 공통) */
export async function hmacSha256Hex(salt: string, value: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    enc.encode(salt),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await globalThis.crypto.subtle.sign('HMAC', key, enc.encode(value));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
