-- Marginproof — PostgreSQL 16+ 스키마 (운영·Supabase)
-- SQLite 스키마(sql/sqlite/001_init.sql)와 테이블·컬럼 이름과 의미가 같다 — 같은 쿼리 코드가 두 DB에서 돈다.
--  · id는 TEXT(데모 'svc_chatbot' 같은 사람이 읽는 키 그대로), 플래그는 SMALLINT 0/1
--  · JSON은 TEXT로 저장(앱이 JSON.parse) — 두 DB에서 같은 비교식을 쓰기 위해
--  · 원시 이벤트(traces, llm_calls)는 월 파티션 + DEFAULT 파티션
--  · 금액은 정수(마이크로 USD BIGINT, 원 BIGINT)
-- 적용: DATABASE_URL=… pnpm db:reset  (Marginproof 테이블만 DROP 후 다시 만든다)

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tenants (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  plan       TEXT NOT NULL DEFAULT 'free' CHECK (plan IN ('free','team','business')),
  currency   TEXT NOT NULL DEFAULT 'KRW',
  usd_krw    DOUBLE PRECISION NOT NULL DEFAULT 1380,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS services (
  id              TEXT PRIMARY KEY,
  tenant_id       TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  slug            TEXT NOT NULL,
  name            TEXT NOT NULL,
  kind            TEXT NOT NULL DEFAULT 'customer' CHECK (kind IN ('customer','internal')),
  provider        TEXT NOT NULL,
  primary_model   TEXT NOT NULL,
  downgrade_model TEXT,
  owner_team      TEXT,
  steps           TEXT NOT NULL DEFAULT '[]',
  default_plan    TEXT,
  quality_rule    TEXT NOT NULL DEFAULT 'status=''ok''',
  sort_order      INTEGER NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, slug)
);

CREATE TABLE IF NOT EXISTS model_pricing (
  tenant_id          TEXT NOT NULL DEFAULT '',  -- '' = 공통 기본 단가표, 워크스페이스가 고친 단가는 그 테넌트 id
  provider           TEXT NOT NULL,
  model              TEXT NOT NULL,
  label              TEXT NOT NULL,
  effective_from     DATE NOT NULL,
  input_milli        INTEGER NOT NULL,   -- milli-USD / 1M tokens ($2.50 → 2500)
  output_milli       INTEGER NOT NULL,
  cached_input_milli INTEGER,
  cache_write_milli  INTEGER,
  input_micro        BIGINT,   -- micro-USD / 1M tokens ($0.0375 → 37500). 정본, milli는 구 DB 호환
  output_micro       BIGINT,
  cached_input_micro BIGINT,
  cache_write_micro  BIGINT,
  source_note        TEXT,
  PRIMARY KEY (tenant_id, provider, model, effective_from)
);

CREATE TABLE IF NOT EXISTS fx_rates (
  currency TEXT NOT NULL,
  date     DATE NOT NULL,
  krw      DOUBLE PRECISION NOT NULL,
  PRIMARY KEY (currency, date)
);

-- ─── 원시 이벤트(월 파티션) ───────────────────────────────────────
CREATE TABLE IF NOT EXISTS traces (
  id              BIGSERIAL,
  tenant_id       TEXT NOT NULL,
  service_id      TEXT NOT NULL,
  env             TEXT NOT NULL DEFAULT 'production',
  trace_uid       TEXT NOT NULL,
  feature_id      TEXT,
  user_ref        TEXT,
  plan_tier       TEXT,
  day             DATE NOT NULL,
  started_at      TIMESTAMPTZ NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('ok','error','timeout','aborted')),
  success         SMALLINT NOT NULL DEFAULT 1,
  call_count      INTEGER NOT NULL DEFAULT 1,
  retry_count     INTEGER NOT NULL DEFAULT 0,
  stream_aborted  SMALLINT NOT NULL DEFAULT 0,
  synthetic       SMALLINT NOT NULL DEFAULT 0,
  cost_usd_micros BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (id, started_at),
  UNIQUE (tenant_id, trace_uid, started_at)
) PARTITION BY RANGE (started_at);
CREATE INDEX IF NOT EXISTS idx_traces_service_day ON traces (tenant_id, service_id, day);
CREATE INDEX IF NOT EXISTS idx_traces_user ON traces (tenant_id, user_ref, day);

CREATE TABLE IF NOT EXISTS llm_calls (
  id                  BIGSERIAL,
  event_id            TEXT,                   -- 수집 멱등 키(SDK 발급, 구버전 이벤트는 NULL)
  tenant_id           TEXT NOT NULL,
  service_id          TEXT NOT NULL,
  trace_uid           TEXT NOT NULL,      -- 파티션 키가 달라 FK 대신 uid로 조인
  span_name           TEXT,
  provider            TEXT NOT NULL,
  model               TEXT NOT NULL,
  priced              SMALLINT NOT NULL DEFAULT 1,
  input_tokens        INTEGER NOT NULL DEFAULT 0,
  output_tokens       INTEGER NOT NULL DEFAULT 0,
  cached_input_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens  INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens    INTEGER NOT NULL DEFAULT 0,
  day                 DATE NOT NULL,
  started_at          TIMESTAMPTZ NOT NULL,
  latency_ms          INTEGER,
  first_token_ms      INTEGER,
  status              TEXT NOT NULL,
  error_code          TEXT,
  attempt             INTEGER NOT NULL DEFAULT 1,
  is_retry            SMALLINT NOT NULL DEFAULT 0,
  stream              SMALLINT NOT NULL DEFAULT 0,
  stream_aborted      SMALLINT NOT NULL DEFAULT 0,
  tool_calls          INTEGER NOT NULL DEFAULT 0,
  accepted            TEXT CHECK (accepted IN ('accept','edit','reject')),
  edit_ratio          REAL,
  cost_usd_micros     BIGINT NOT NULL,
  reported_cost_usd_micros BIGINT,
  PRIMARY KEY (id, started_at)
) PARTITION BY RANGE (started_at);
CREATE INDEX IF NOT EXISTS idx_calls_service_day ON llm_calls (tenant_id, service_id, day);
CREATE INDEX IF NOT EXISTS idx_calls_trace ON llm_calls (tenant_id, trace_uid);
-- 파티션 테이블이라 유일 인덱스에는 파티션 키(started_at)가 필요하다. 재전송 시각이 바뀌어도 막는 정본은 아래 원장이다
CREATE UNIQUE INDEX IF NOT EXISTS uq_llm_calls_tenant_event_started ON llm_calls (tenant_id, event_id, started_at) WHERE event_id IS NOT NULL;

-- 수집 멱등 원장(파티션 없음): 같은 이벤트 재전송을 저장·집계 전에 거른다
CREATE TABLE IF NOT EXISTS ingest_event_keys (
  tenant_id  TEXT NOT NULL,
  event_id   TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, event_id)
);

-- 호출 횟수 카운터: PostgreSQL 배포에서 서버리스 인스턴스 사이 한도 공유(고정 1분 창)
CREATE TABLE IF NOT EXISTS rate_limits (
  key          TEXT NOT NULL,
  window_start BIGINT NOT NULL,
  count        BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (key, window_start)
);

-- 월 파티션(운영에서는 크론이 다음 달 것을 미리 만든다) + 범위 밖은 DEFAULT로
CREATE TABLE IF NOT EXISTS traces_2026_11 PARTITION OF traces FOR VALUES FROM ('2026-11-01 00:00+09') TO ('2026-12-01 00:00+09');
CREATE TABLE IF NOT EXISTS traces_2026_12 PARTITION OF traces FOR VALUES FROM ('2026-12-01 00:00+09') TO ('2027-01-01 00:00+09');
CREATE TABLE IF NOT EXISTS traces_2027_01 PARTITION OF traces FOR VALUES FROM ('2027-01-01 00:00+09') TO ('2027-02-01 00:00+09');
CREATE TABLE IF NOT EXISTS traces_default PARTITION OF traces DEFAULT;
CREATE TABLE IF NOT EXISTS llm_calls_2026_11 PARTITION OF llm_calls FOR VALUES FROM ('2026-11-01 00:00+09') TO ('2026-12-01 00:00+09');
CREATE TABLE IF NOT EXISTS llm_calls_2026_12 PARTITION OF llm_calls FOR VALUES FROM ('2026-12-01 00:00+09') TO ('2027-01-01 00:00+09');
CREATE TABLE IF NOT EXISTS llm_calls_2027_01 PARTITION OF llm_calls FOR VALUES FROM ('2027-01-01 00:00+09') TO ('2027-02-01 00:00+09');
CREATE TABLE IF NOT EXISTS llm_calls_default PARTITION OF llm_calls DEFAULT;

-- ─── 집계 ─────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS rollup_daily (
  tenant_id       TEXT NOT NULL,
  service_id      TEXT NOT NULL,
  day             DATE NOT NULL,
  calls           BIGINT NOT NULL DEFAULT 0,
  traces          BIGINT NOT NULL DEFAULT 0,
  retries         BIGINT NOT NULL DEFAULT 0,
  aborted         BIGINT NOT NULL DEFAULT 0,
  input_tokens    BIGINT NOT NULL DEFAULT 0,
  output_tokens   BIGINT NOT NULL DEFAULT 0,
  cost_usd_micros BIGINT NOT NULL DEFAULT 0,
  success_traces  BIGINT NOT NULL DEFAULT 0,
  untagged_traces BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, service_id, day)
);

CREATE TABLE IF NOT EXISTS user_usage_daily (
  tenant_id       TEXT NOT NULL,
  service_id      TEXT NOT NULL,
  user_ref        TEXT NOT NULL,
  day             DATE NOT NULL,
  traces          INTEGER NOT NULL DEFAULT 0,
  calls           INTEGER NOT NULL DEFAULT 0,
  cost_usd_micros BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, service_id, user_ref, day)
);

-- ─── 구독·예산·가드레일 ──────────────────────────────────────────
CREATE TABLE IF NOT EXISTS subscriptions (
  id             BIGSERIAL PRIMARY KEY,
  tenant_id      TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  service_id     TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  user_ref       TEXT NOT NULL,
  short_id       TEXT NOT NULL,
  plan_name      TEXT NOT NULL,
  billing_period TEXT NOT NULL CHECK (billing_period IN ('monthly','annual')),
  fee_krw        BIGINT NOT NULL,
  seats          INTEGER NOT NULL DEFAULT 1,
  status         TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','past_due','canceled','trial')),
  started_at     DATE NOT NULL,
  canceled_at    DATE,
  whitelisted    SMALLINT NOT NULL DEFAULT 0,
  UNIQUE (service_id, user_ref, plan_name, started_at)
);
CREATE INDEX IF NOT EXISTS idx_subs_service ON subscriptions (tenant_id, service_id);

CREATE TABLE IF NOT EXISTS budget_rules (
  id             BIGSERIAL PRIMARY KEY,
  tenant_id      TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  scope_type     TEXT NOT NULL CHECK (scope_type IN ('tenant','team','service')),
  scope_id       TEXT,
  period         TEXT NOT NULL DEFAULT 'monthly',
  amount_krw     BIGINT NOT NULL,
  effective_from DATE NOT NULL,
  effective_to   DATE
);

CREATE TABLE IF NOT EXISTS guardrail_rules (
  id             BIGSERIAL PRIMARY KEY,
  tenant_id      TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name           TEXT NOT NULL DEFAULT '',
  scope_type     TEXT NOT NULL CHECK (scope_type IN ('tenant','team','service','user')),
  scope_id       TEXT,
  metric         TEXT NOT NULL DEFAULT 'projected_burn_pct',
  alert_pct      DOUBLE PRECISION NOT NULL DEFAULT 80,
  downgrade_pct  DOUBLE PRECISION NOT NULL DEFAULT 100,
  hardcap_pct    DOUBLE PRECISION,
  hysteresis_pct DOUBLE PRECISION NOT NULL DEFAULT 5,
  cooldown_hours INTEGER NOT NULL DEFAULT 24,
  downgrade_map  TEXT NOT NULL DEFAULT '[]',
  user_downgrade SMALLINT NOT NULL DEFAULT 1,
  whitelist      TEXT NOT NULL DEFAULT '[]',
  notify         TEXT NOT NULL DEFAULT '["email"]',
  auto_downgrade SMALLINT NOT NULL DEFAULT 0,  -- 기본 OFF(관찰 모드)
  active         SMALLINT NOT NULL DEFAULT 1,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS guardrail_events (
  id           BIGSERIAL PRIMARY KEY,
  tenant_id    TEXT NOT NULL,
  rule_id      BIGINT REFERENCES guardrail_rules(id) ON DELETE SET NULL,
  fired_at     TIMESTAMPTZ NOT NULL,
  day          DATE NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('alert','downgrade','hardcap','recover','manual_release')),
  scope_type   TEXT NOT NULL,
  scope_id     TEXT,
  burn_pct     DOUBLE PRECISION,
  observe_only SMALLINT NOT NULL DEFAULT 1,
  detail       TEXT NOT NULL DEFAULT '{}',
  actor        TEXT NOT NULL DEFAULT 'system'
);

-- ─── 평가·ROI·PR·시뮬 ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS eval_runs (
  id                BIGSERIAL PRIMARY KEY,
  tenant_id         TEXT NOT NULL,
  service_id        TEXT NOT NULL,
  baseline_model    TEXT NOT NULL,
  candidate_model   TEXT NOT NULL,
  sample_size       INTEGER NOT NULL,
  score_baseline    DOUBLE PRECISION,
  score_candidate   DOUBLE PRECISION,
  judge_cost_krw    BIGINT,
  human_sample_size INTEGER,
  confidence        TEXT CHECK (confidence IN ('high','medium','low')),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS service_settings (
  service_id  TEXT PRIMARY KEY,
  std_minutes DOUBLE PRECISION,
  hourly_krw  BIGINT,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS acceptance_events (
  id          BIGSERIAL PRIMARY KEY,
  tenant_id   TEXT NOT NULL,
  service_id  TEXT NOT NULL,
  trace_uid   TEXT,
  user_ref    TEXT,
  output_ref  TEXT,
  action      TEXT NOT NULL CHECK (action IN ('accept','edit','reject')),
  edit_ratio  DOUBLE PRECISION,
  handled_ms  INTEGER,
  day         DATE NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_accept_service_day ON acceptance_events (tenant_id, service_id, day);

CREATE TABLE IF NOT EXISTS pr_checks (
  id                BIGSERIAL PRIMARY KEY,
  tenant_id         TEXT NOT NULL,
  repo              TEXT NOT NULL,
  pr_number         INTEGER NOT NULL,
  title             TEXT,
  author            TEXT,
  service           TEXT NOT NULL,
  base_sha          TEXT,
  head_sha          TEXT,
  base_unit_krw     DOUBLE PRECISION NOT NULL,
  head_unit_krw     DOUBLE PRECISION NOT NULL,
  delta_pct         DOUBLE PRECISION,
  monthly_delta_krw BIGINT NOT NULL,
  confidence        DOUBLE PRECISION NOT NULL,
  gate_result       TEXT NOT NULL CHECK (gate_result IN ('pass','warn','block','override')),
  would_block       SMALLINT NOT NULL DEFAULT 0,
  detections        TEXT NOT NULL DEFAULT '[]',
  comment           TEXT NOT NULL DEFAULT '',
  merged_at         TIMESTAMPTZ,
  actual_unit_krw   DOUBLE PRECISION,
  created_at        TIMESTAMPTZ NOT NULL,
  UNIQUE (repo, pr_number, head_sha)
);

CREATE TABLE IF NOT EXISTS simulation_runs (
  id                 BIGSERIAL PRIMARY KEY,
  tenant_id          TEXT NOT NULL,
  service_id         TEXT NOT NULL,
  params             TEXT NOT NULL,
  before_monthly_krw BIGINT NOT NULL,
  after_monthly_krw  BIGINT NOT NULL,
  quality_before     DOUBLE PRECISION,
  quality_after      DOUBLE PRECISION,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Zero-Payload: 버려진 금지 필드 카운터(값은 저장하지 않는다)
CREATE TABLE IF NOT EXISTS ingest_dropped_fields (
  tenant_id TEXT NOT NULL,
  day       DATE NOT NULL,
  field     TEXT NOT NULL,
  count     BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, day, field)
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id         BIGSERIAL PRIMARY KEY,
  tenant_id  TEXT,
  actor      TEXT,
  action     TEXT NOT NULL,
  target     TEXT,
  detail     TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);


-- 수집 API 키(원문은 발급할 때 한 번만 보여 주고, 해시만 저장)
CREATE TABLE IF NOT EXISTS api_keys (
  id           BIGSERIAL PRIMARY KEY,
  tenant_id    TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  prefix       TEXT NOT NULL,
  key_hash     TEXT NOT NULL UNIQUE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ,
  revoked_at   TIMESTAMPTZ
);

-- CSV 사용량 가져오기 기록(같은 파일 중복 저장 방지·되돌리기)
CREATE TABLE IF NOT EXISTS csv_imports (
  id          BIGSERIAL PRIMARY KEY,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  file_name   TEXT NOT NULL,
  sha256      TEXT NOT NULL,
  rows        INTEGER NOT NULL,
  requests    INTEGER NOT NULL,
  cost_usd_micros BIGINT NOT NULL,
  period_from DATE,
  period_to   DATE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, sha256)
);
