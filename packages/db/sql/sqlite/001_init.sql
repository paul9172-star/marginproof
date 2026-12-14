-- Marginproof — 로컬 데모용 SQLite 스키마
-- PostgreSQL 운영 스키마(sql/pg/001_init.sql)와 같은 이름·의미를 유지하고,
-- 파티션·JSONB·UUID 타입만 SQLite에 맞게 치환했다. 금액은 전부 정수(마이크로 USD, 원).

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tenants (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  plan       TEXT NOT NULL DEFAULT 'free' CHECK (plan IN ('free','team','business')),
  currency   TEXT NOT NULL DEFAULT 'KRW',
  usd_krw    REAL NOT NULL DEFAULT 1380,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS services (
  id           TEXT PRIMARY KEY,
  tenant_id    TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  slug         TEXT NOT NULL,
  name         TEXT NOT NULL,
  kind         TEXT NOT NULL DEFAULT 'customer' CHECK (kind IN ('customer','internal')),
  provider     TEXT NOT NULL,
  primary_model TEXT NOT NULL,
  downgrade_model TEXT,
  owner_team   TEXT,
  steps        TEXT NOT NULL DEFAULT '[]',     -- JSON 배열(단계 순서)
  default_plan TEXT,
  quality_rule TEXT NOT NULL DEFAULT 'status=''ok''',
  sort_order   INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (tenant_id, slug)
);

CREATE TABLE IF NOT EXISTS model_pricing (
  tenant_id          TEXT NOT NULL DEFAULT '',  -- '' = 공통 기본 단가표, 워크스페이스가 고친 단가는 그 테넌트 id
  provider           TEXT NOT NULL,
  model              TEXT NOT NULL,
  label              TEXT NOT NULL,
  effective_from     TEXT NOT NULL,
  input_milli        INTEGER NOT NULL,   -- milli-USD / 1M tokens ($2.50 → 2500)
  output_milli       INTEGER NOT NULL,
  cached_input_milli INTEGER,
  cache_write_milli  INTEGER,
  input_micro        INTEGER,   -- micro-USD / 1M tokens ($0.0375 → 37500). 정본, milli는 구 DB 호환
  output_micro       INTEGER,
  cached_input_micro INTEGER,
  cache_write_micro  INTEGER,
  source_note        TEXT,
  PRIMARY KEY (tenant_id, provider, model, effective_from)
);

CREATE TABLE IF NOT EXISTS fx_rates (
  currency TEXT NOT NULL,
  date     TEXT NOT NULL,
  krw      REAL NOT NULL,
  PRIMARY KEY (currency, date)
);

CREATE TABLE IF NOT EXISTS traces (
  id             INTEGER PRIMARY KEY,
  tenant_id      TEXT NOT NULL,
  service_id     TEXT NOT NULL,
  env            TEXT NOT NULL DEFAULT 'production',
  trace_uid      TEXT NOT NULL,
  feature_id     TEXT,
  user_ref       TEXT,
  plan_tier      TEXT,
  day            TEXT NOT NULL,                 -- 테넌트 현지 날짜(YYYY-MM-DD) — 집계 키
  started_at     TEXT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('ok','error','timeout','aborted')),
  success        INTEGER NOT NULL DEFAULT 1,    -- quality_rule 통과 여부
  call_count     INTEGER NOT NULL DEFAULT 1,
  retry_count    INTEGER NOT NULL DEFAULT 0,
  stream_aborted INTEGER NOT NULL DEFAULT 0,
  synthetic      INTEGER NOT NULL DEFAULT 0,    -- trace_id 없이 1콜=1업무로 만든 가상 trace
  cost_usd_micros INTEGER NOT NULL DEFAULT 0,
  UNIQUE (tenant_id, trace_uid, started_at)
);
CREATE INDEX IF NOT EXISTS idx_traces_service_day ON traces (tenant_id, service_id, day);
CREATE INDEX IF NOT EXISTS idx_traces_user ON traces (tenant_id, user_ref, day);

CREATE TABLE IF NOT EXISTS llm_calls (
  id             INTEGER PRIMARY KEY,
  event_id       TEXT,                         -- 수집 멱등 키(SDK 발급, 구버전 이벤트는 NULL)
  tenant_id      TEXT NOT NULL,
  service_id     TEXT NOT NULL,
  trace_uid      TEXT NOT NULL,
  span_name      TEXT,
  provider       TEXT NOT NULL,
  model          TEXT NOT NULL,
  priced         INTEGER NOT NULL DEFAULT 1,    -- 0이면 단가 미등록(금액 미포함, 0원 처리 금지)
  input_tokens   INTEGER NOT NULL DEFAULT 0,
  output_tokens  INTEGER NOT NULL DEFAULT 0,
  cached_input_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens  INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens    INTEGER NOT NULL DEFAULT 0,
  day            TEXT NOT NULL,
  started_at     TEXT NOT NULL,
  latency_ms     INTEGER,
  first_token_ms INTEGER,
  status         TEXT NOT NULL,
  error_code     TEXT,
  attempt        INTEGER NOT NULL DEFAULT 1,
  is_retry       INTEGER NOT NULL DEFAULT 0,
  stream         INTEGER NOT NULL DEFAULT 0,
  stream_aborted INTEGER NOT NULL DEFAULT 0,
  tool_calls     INTEGER NOT NULL DEFAULT 0,
  accepted       TEXT CHECK (accepted IN ('accept','edit','reject')),
  edit_ratio     REAL,
  cost_usd_micros INTEGER NOT NULL,
  reported_cost_usd_micros INTEGER
);
CREATE INDEX IF NOT EXISTS idx_calls_service_day ON llm_calls (tenant_id, service_id, day);
CREATE INDEX IF NOT EXISTS idx_calls_trace ON llm_calls (tenant_id, trace_uid);
CREATE UNIQUE INDEX IF NOT EXISTS uq_llm_calls_tenant_event ON llm_calls (tenant_id, event_id) WHERE event_id IS NOT NULL;

-- 수집 멱등 원장: 같은 이벤트 재전송을 저장·집계 전에 거른다
CREATE TABLE IF NOT EXISTS ingest_event_keys (
  tenant_id  TEXT NOT NULL,
  event_id   TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (tenant_id, event_id)
);

-- 호출 횟수 카운터: PostgreSQL 배포에서 서버리스 인스턴스 사이 한도 공유(고정 1분 창)
CREATE TABLE IF NOT EXISTS rate_limits (
  key          TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count        INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (key, window_start)
);

-- 일별 집계(대시보드는 원시 테이블 대신 이것을 읽는다)
CREATE TABLE IF NOT EXISTS rollup_daily (
  tenant_id       TEXT NOT NULL,
  service_id      TEXT NOT NULL,
  day             TEXT NOT NULL,
  calls           INTEGER NOT NULL DEFAULT 0,
  traces          INTEGER NOT NULL DEFAULT 0,
  retries         INTEGER NOT NULL DEFAULT 0,
  aborted         INTEGER NOT NULL DEFAULT 0,
  input_tokens    INTEGER NOT NULL DEFAULT 0,
  output_tokens   INTEGER NOT NULL DEFAULT 0,
  cost_usd_micros INTEGER NOT NULL DEFAULT 0,
  success_traces  INTEGER NOT NULL DEFAULT 0,
  untagged_traces INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, service_id, day)
);

-- 유저×일 사용량 스냅샷(적자 연속일 판정의 원천)
CREATE TABLE IF NOT EXISTS user_usage_daily (
  tenant_id       TEXT NOT NULL,
  service_id      TEXT NOT NULL,
  user_ref        TEXT NOT NULL,
  day             TEXT NOT NULL,
  traces          INTEGER NOT NULL DEFAULT 0,
  calls           INTEGER NOT NULL DEFAULT 0,
  cost_usd_micros INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, service_id, user_ref, day)
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id             INTEGER PRIMARY KEY,
  tenant_id      TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  service_id     TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  user_ref       TEXT NOT NULL,
  short_id       TEXT NOT NULL,
  plan_name      TEXT NOT NULL,
  billing_period TEXT NOT NULL CHECK (billing_period IN ('monthly','annual')),
  fee_krw        INTEGER NOT NULL,              -- 청구 주기 금액(연간이면 연 금액)
  seats          INTEGER NOT NULL DEFAULT 1,
  status         TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','past_due','canceled','trial')),
  started_at     TEXT NOT NULL,
  canceled_at    TEXT,
  whitelisted    INTEGER NOT NULL DEFAULT 0,
  UNIQUE (service_id, user_ref, plan_name, started_at)
);
CREATE INDEX IF NOT EXISTS idx_subs_service ON subscriptions (tenant_id, service_id);

CREATE TABLE IF NOT EXISTS budget_rules (
  id            INTEGER PRIMARY KEY,
  tenant_id     TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  scope_type    TEXT NOT NULL CHECK (scope_type IN ('tenant','team','service')),
  scope_id      TEXT,
  period        TEXT NOT NULL DEFAULT 'monthly',
  amount_krw    INTEGER NOT NULL,
  effective_from TEXT NOT NULL,
  effective_to  TEXT
);

CREATE TABLE IF NOT EXISTS guardrail_rules (
  id            INTEGER PRIMARY KEY,
  tenant_id     TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name          TEXT NOT NULL DEFAULT '',
  scope_type    TEXT NOT NULL CHECK (scope_type IN ('tenant','team','service','user')),
  scope_id      TEXT,
  metric        TEXT NOT NULL DEFAULT 'projected_burn_pct',
  alert_pct     REAL NOT NULL DEFAULT 80,
  downgrade_pct REAL NOT NULL DEFAULT 100,
  hardcap_pct   REAL,
  hysteresis_pct REAL NOT NULL DEFAULT 5,      -- 해제는 임계치 −5%p 이하에서만
  cooldown_hours INTEGER NOT NULL DEFAULT 24,  -- 같은 스코프·같은 종류는 24시간에 1회
  downgrade_map TEXT NOT NULL DEFAULT '[]',    -- [{from,to,traffic_pct}]
  user_downgrade INTEGER NOT NULL DEFAULT 1,   -- 적자 유저(3일 연속) 단위 강등 포함
  whitelist     TEXT NOT NULL DEFAULT '[]',    -- 제외할 user short_id / 플랜
  notify        TEXT NOT NULL DEFAULT '["email"]',
  auto_downgrade INTEGER NOT NULL DEFAULT 0,   -- 기본 OFF(관찰 모드)
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 가드레일 발동 이력(시뮬레이션·실제 공통)
CREATE TABLE IF NOT EXISTS guardrail_events (
  id         INTEGER PRIMARY KEY,
  tenant_id  TEXT NOT NULL,
  rule_id    INTEGER REFERENCES guardrail_rules(id) ON DELETE SET NULL,
  fired_at   TEXT NOT NULL,
  day        TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('alert','downgrade','hardcap','recover','manual_release')),
  scope_type TEXT NOT NULL,
  scope_id   TEXT,
  burn_pct   REAL,
  observe_only INTEGER NOT NULL DEFAULT 1,     -- 관찰 모드: 설정 발급 제안만, 집행 없음
  detail     TEXT NOT NULL DEFAULT '{}',
  actor      TEXT NOT NULL DEFAULT 'system'
);

CREATE TABLE IF NOT EXISTS eval_runs (
  id              INTEGER PRIMARY KEY,
  tenant_id       TEXT NOT NULL,
  service_id      TEXT NOT NULL,
  baseline_model  TEXT NOT NULL,
  candidate_model TEXT NOT NULL,
  sample_size     INTEGER NOT NULL,
  score_baseline  REAL,
  score_candidate REAL,
  judge_cost_krw  INTEGER,
  human_sample_size INTEGER,
  confidence      TEXT CHECK (confidence IN ('high','medium','low')),
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 서비스별 ROI 가정값(고객 입력) — 사내 AX 행동 기반 ROI
CREATE TABLE IF NOT EXISTS service_settings (
  service_id    TEXT PRIMARY KEY,
  std_minutes   REAL,                         -- 사람이 할 때 산출물 1건 표준 처리시간(분)
  hourly_krw    INTEGER,                      -- 시간당 인건비(원)
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 수락 이벤트(그대로/고쳐서/버림) — SDK accept() · POST /v1/acceptance
CREATE TABLE IF NOT EXISTS acceptance_events (
  id          INTEGER PRIMARY KEY,
  tenant_id   TEXT NOT NULL,
  service_id  TEXT NOT NULL,
  trace_uid   TEXT,
  user_ref    TEXT,
  output_ref  TEXT,
  action      TEXT NOT NULL CHECK (action IN ('accept','edit','reject')),
  edit_ratio  REAL,
  handled_ms  INTEGER,
  day         TEXT NOT NULL,
  occurred_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_accept_service_day ON acceptance_events (tenant_id, service_id, day);

-- PR 원가 감시 결과
CREATE TABLE IF NOT EXISTS pr_checks (
  id                INTEGER PRIMARY KEY,
  tenant_id         TEXT NOT NULL,
  repo              TEXT NOT NULL,
  pr_number         INTEGER NOT NULL,
  title             TEXT,
  author            TEXT,
  service           TEXT NOT NULL,
  base_sha          TEXT,
  head_sha          TEXT,
  base_unit_krw     REAL NOT NULL,
  head_unit_krw     REAL NOT NULL,
  delta_pct         REAL,
  monthly_delta_krw INTEGER NOT NULL,
  confidence        REAL NOT NULL,
  gate_result       TEXT NOT NULL CHECK (gate_result IN ('pass','warn','block','override')),
  would_block       INTEGER NOT NULL DEFAULT 0,
  detections        TEXT NOT NULL DEFAULT '[]',
  comment           TEXT NOT NULL DEFAULT '',
  merged_at         TEXT,
  actual_unit_krw   REAL,                       -- 배포 후 7일 실측(보정 리포트)
  created_at        TEXT NOT NULL,
  UNIQUE (repo, pr_number, head_sha)
);

CREATE TABLE IF NOT EXISTS simulation_runs (
  id                 INTEGER PRIMARY KEY,
  tenant_id          TEXT NOT NULL,
  service_id         TEXT NOT NULL,
  params             TEXT NOT NULL,
  before_monthly_krw INTEGER NOT NULL,
  after_monthly_krw  INTEGER NOT NULL,
  quality_before     REAL,
  quality_after      REAL,
  created_at         TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Zero-Payload: 버려진 금지 필드 카운터(값은 저장하지 않는다)
CREATE TABLE IF NOT EXISTS ingest_dropped_fields (
  tenant_id TEXT NOT NULL,
  day       TEXT NOT NULL,
  field     TEXT NOT NULL,
  count     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, day, field)
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id         INTEGER PRIMARY KEY,
  tenant_id  TEXT,
  actor      TEXT,
  action     TEXT NOT NULL,
  target     TEXT,
  detail     TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);


-- 수집 API 키(원문은 발급할 때 한 번만 보여 주고, 해시만 저장)
CREATE TABLE IF NOT EXISTS api_keys (
  id           INTEGER PRIMARY KEY,
  tenant_id    TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  prefix       TEXT NOT NULL,                 -- 화면 표시용 앞부분(mp_live_ab12…)
  key_hash     TEXT NOT NULL UNIQUE,          -- sha256 hex
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT,
  revoked_at   TEXT
);

-- CSV 사용량 가져오기 기록(같은 파일 중복 저장 방지·되돌리기)
CREATE TABLE IF NOT EXISTS csv_imports (
  id          INTEGER PRIMARY KEY,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  file_name   TEXT NOT NULL,
  sha256      TEXT NOT NULL,
  rows        INTEGER NOT NULL,
  requests    INTEGER NOT NULL,
  cost_usd_micros INTEGER NOT NULL,
  period_from TEXT,
  period_to   TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (tenant_id, sha256)
);
