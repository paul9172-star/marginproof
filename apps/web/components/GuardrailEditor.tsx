'use client';

import type { GuardrailRuleRow } from '@marginproof/db';
import { Badge, cx, shortDate } from '@marginproof/ui';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceDot,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

type Draft = Omit<GuardrailRuleRow, 'id' | 'scopeName' | 'updatedAt'>;

interface Preview {
  series: { day: string; burnPct: number | null }[];
  events: { day: string; kind: string; burnPct: number }[];
  suppressed: number;
  finalLevel: string;
}

const KIND = {
  alert: { label: '경보', color: '#d97706' },
  downgrade: { label: '자동 강등', color: '#dc2626' },
  hardcap: { label: '하드캡', color: '#7f1d1d' },
  recover: { label: '정상 복귀', color: '#047857' },
} as Record<string, { label: string; color: string }>;

function toDraft(r: GuardrailRuleRow): Draft {
  const { id: _i, scopeName: _s, updatedAt: _u, ...d } = r;
  return d;
}

export function GuardrailEditor({
  rules,
  models,
}: {
  rules: GuardrailRuleRow[];
  models: { model: string; label: string }[];
}) {
  const router = useRouter();
  const [sel, setSel] = useState(
    rules.find((r) => r.scope_type === 'service' && r.scope_id === 'svc_resume')?.id ?? rules[0]?.id ?? 0,
  );
  const rule = rules.find((r) => r.id === sel);
  const [draft, setDraft] = useState<Draft | null>(rule ? toDraft(rule) : null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const r = rules.find((x) => x.id === sel);
    setDraft(r ? toDraft(r) : null);
    setErrors([]);
    setSaved(null);
  }, [sel, rules]);

  // 입력이 바뀌면 300ms 뒤 미리보기 재계산(저장 전)
  useEffect(() => {
    if (!draft) return;
    const t = setTimeout(async () => {
      const r = await fetch('/api/v1/guardrails/preview', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(draft),
      });
      const j = await r.json();
      if (r.ok) {
        setPreview(j);
        setErrors([]);
      } else setErrors(j.errors ?? ['미리보기 실패']);
    }, 300);
    return () => clearTimeout(t);
  }, [draft]);

  if (!draft || !rule) return null;
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => {
    setDraft({ ...draft, [k]: v });
    setSaved(null);
  };

  async function save() {
    setBusy(true);
    const r = await fetch(`/api/v1/guardrails/${sel}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(draft),
    });
    const j = await r.json();
    setBusy(false);
    if (!r.ok) {
      setErrors(j.errors ?? ['저장 실패']);
      return;
    }
    setSaved(`저장했습니다 · 이번 달 발동 이력 ${j.events}건으로 다시 계산`);
    router.refresh();
  }

  const num = (
    k: 'alert_pct' | 'downgrade_pct' | 'hysteresis_pct' | 'cooldown_hours',
    label: string,
    unit: string,
    step = 1,
  ) => (
    <label className="flex flex-col gap-1 text-[12px] text-muted">
      {label}
      <span className="flex items-center gap-1">
        <input
          type="number"
          step={step}
          value={draft[k]}
          onChange={(e) => set(k, Number(e.target.value))}
          className="h-8 w-20 rounded-md border border-line bg-white px-2 text-right text-[13px] text-ink tabular-nums"
        />
        <span>{unit}</span>
      </span>
    </label>
  );

  const rows = (preview?.series ?? []).map((s) => ({ ...s, label: shortDate(s.day) }));
  const map = draft.downgrade_map[0];

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <div className="space-y-5">
        <div className="flex flex-wrap gap-1.5">
          {rules.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => setSel(r.id)}
              className={cx(
                'rounded-md border px-2.5 py-1 text-[12px]',
                r.id === sel
                  ? 'border-ink bg-ink text-white'
                  : 'border-line text-slate-600 hover:bg-slate-50',
              )}
            >
              {r.scopeName}
              {!r.active && ' (꺼짐)'}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap gap-4">
          {num('alert_pct', '경보', '%')}
          {num('downgrade_pct', '자동 강등', '%')}
          <label className="flex flex-col gap-1 text-[12px] text-muted">
            하드캡(선택)
            <span className="flex items-center gap-1">
              <input
                type="number"
                value={draft.hardcap_pct ?? ''}
                placeholder="없음"
                onChange={(e) => set('hardcap_pct', e.target.value === '' ? null : Number(e.target.value))}
                className="h-8 w-20 rounded-md border border-line bg-white px-2 text-right text-[13px] text-ink tabular-nums"
              />
              <span>%</span>
            </span>
          </label>
          {num('hysteresis_pct', '해제 여유(히스테리시스)', '%p', 0.5)}
          {num('cooldown_hours', '같은 알림 재발동 간격', '시간')}
        </div>

        {draft.scope_type === 'service' && (
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-[12px] text-muted">
              강등 매핑
              <span className="flex items-center gap-2 text-[13px] text-ink">
                <code className="rounded bg-canvas px-1.5 py-1 text-[12px]">{map?.from ?? '—'}</code>→
                <select
                  value={map?.to ?? ''}
                  onChange={(e) =>
                    set('downgrade_map', [
                      { from: map?.from ?? '', to: e.target.value, traffic_pct: map?.traffic_pct ?? 100 },
                    ])
                  }
                  className="h-8 rounded-md border border-line bg-white px-2 text-[12px]"
                >
                  {models
                    .filter((m) => m.model !== map?.from)
                    .map((m) => (
                      <option key={m.model} value={m.model}>
                        {m.label}
                      </option>
                    ))}
                </select>
              </span>
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-muted">
              전환 트래픽
              <span className="flex items-center gap-1">
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={map?.traffic_pct ?? 100}
                  onChange={(e) =>
                    set('downgrade_map', [
                      { from: map?.from ?? '', to: map?.to ?? '', traffic_pct: Number(e.target.value) },
                    ])
                  }
                  className="h-8 w-20 rounded-md border border-line bg-white px-2 text-right text-[13px] tabular-nums"
                />
                %
              </span>
            </label>
          </div>
        )}

        <div className="space-y-2 text-[13px]">
          {draft.scope_type === 'service' && (
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={draft.user_downgrade}
                onChange={(e) => set('user_downgrade', e.target.checked)}
              />
              적자 유저(3일 연속) 단위 강등도 포함
            </label>
          )}
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={draft.auto_downgrade}
              onChange={(e) => set('auto_downgrade', e.target.checked)}
            />
            자동 강등 집행(설정 발급·웹훅 자동 발송){' '}
            <span className="text-muted">— 끄면 관찰 모드: 제안만 기록</span>
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={draft.active} onChange={(e) => set('active', e.target.checked)} />
            규칙 사용
          </label>
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-muted">알림</span>
            {(['email', 'slack', 'webhook'] as const).map((c) => (
              <label key={c} className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={draft.notify.includes(c)}
                  onChange={(e) =>
                    set(
                      'notify',
                      e.target.checked ? [...draft.notify, c] : draft.notify.filter((x) => x !== c),
                    )
                  }
                />
                {c === 'email' ? '이메일' : c === 'slack' ? '슬랙' : '웹훅'}
              </label>
            ))}
          </div>
          <label className="flex flex-col gap-1 text-[12px] text-muted">
            화이트리스트(유저 ID 또는 플랜, 쉼표로 구분)
            <input
              value={draft.whitelist.join(', ')}
              onChange={(e) =>
                set(
                  'whitelist',
                  e.target.value
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean),
                )
              }
              placeholder="예: user_1317, Team"
              className="h-8 rounded-md border border-line bg-white px-2 text-[13px] text-ink"
            />
          </label>
        </div>

        {errors.length > 0 && (
          <ul className="rounded-md bg-red-50 px-3 py-2 text-[12px] text-red-700">
            {errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        )}
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => void save()}
            disabled={busy || errors.length > 0}
            className="inline-flex h-9 items-center rounded-lg bg-ink px-4 text-[13px] font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {busy ? '저장 중…' : '규칙 저장'}
          </button>
          <button
            type="button"
            onClick={() => setDraft(toDraft(rule))}
            className="h-9 rounded-lg border border-line px-3 text-[13px] hover:bg-slate-50"
          >
            되돌리기
          </button>
          {saved && <span className="text-[12px] text-positive">{saved}</span>}
        </div>
        <p className="text-[12px] text-muted">
          변경은 감사 로그(audit_logs)에 남습니다. 저장하면 이번 달 발동 이력을 새 규칙으로 다시 계산합니다.
        </p>
      </div>

      <div className="min-w-0">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-[14px] font-semibold">미리보기 — 이 규칙이면 이번 달 언제 발동했을까</h3>
          {preview && (
            <span className="text-[12px] text-muted">
              발동 {preview.events.length}건 · 쿨다운으로 억제 {preview.suppressed}건
            </span>
          )}
        </div>
        <div className="h-[240px]" role="img" aria-label="일별 예상 소진율과 규칙 임계치">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={rows} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
              <CartesianGrid vertical={false} stroke="#e5e7eb" strokeDasharray="4 4" />
              <XAxis
                dataKey="label"
                tickLine={false}
                axisLine={{ stroke: '#cbd5e1' }}
                tick={{ fontSize: 11, fill: '#64748b' }}
              />
              <YAxis
                tickLine={false}
                axisLine={false}
                tick={{ fontSize: 11, fill: '#64748b' }}
                width={44}
                domain={[0, (max: number) => Math.max(130, Math.ceil(max / 10) * 10)]}
                tickFormatter={(v: number) => `${v}%`}
              />
              <Tooltip
                contentStyle={{ borderRadius: 8, border: '1px solid #e5e7eb', fontSize: 12 }}
                formatter={(v) => [`${(v as number).toFixed(1)}%`, '예상 소진율']}
              />
              <ReferenceLine
                y={draft.alert_pct}
                stroke="#d97706"
                strokeDasharray="4 4"
                label={{
                  value: `경보 ${draft.alert_pct}%`,
                  position: 'insideTopLeft',
                  fontSize: 10,
                  fill: '#d97706',
                }}
              />
              <ReferenceLine
                y={draft.downgrade_pct}
                stroke="#dc2626"
                strokeDasharray="4 4"
                label={{
                  value: `강등 ${draft.downgrade_pct}%`,
                  position: 'insideTopLeft',
                  fontSize: 10,
                  fill: '#dc2626',
                }}
              />
              {draft.hardcap_pct !== null && (
                <ReferenceLine
                  y={draft.hardcap_pct}
                  stroke="#7f1d1d"
                  strokeDasharray="4 4"
                  label={{
                    value: `하드캡 ${draft.hardcap_pct}%`,
                    position: 'insideTopLeft',
                    fontSize: 10,
                    fill: '#7f1d1d',
                  }}
                />
              )}
              <Line
                dataKey="burnPct"
                stroke="#2563eb"
                strokeWidth={2}
                dot={{ r: 2.5 }}
                connectNulls={false}
                isAnimationActive={false}
              />
              {(preview?.events ?? []).map((e, i) => (
                <ReferenceDot
                  key={i}
                  x={shortDate(e.day)}
                  y={e.burnPct}
                  r={6}
                  fill={KIND[e.kind]?.color ?? '#000'}
                  stroke="#fff"
                />
              ))}
            </LineChart>
          </ResponsiveContainer>
        </div>
        <ul className="mt-3 space-y-1.5 text-[13px]">
          {(preview?.events ?? []).length === 0 && (
            <li className="text-muted">이번 달에는 발동하지 않았을 것입니다.</li>
          )}
          {(preview?.events ?? []).map((e, i) => (
            <li key={i} className="flex items-center gap-2">
              <span className="size-2 rounded-full" style={{ background: KIND[e.kind]?.color }} />
              <span className="tabular-nums text-muted">{e.day}</span>
              <Badge tone={e.kind === 'recover' ? 'positive' : e.kind === 'alert' ? 'warn' : 'loss'}>
                {KIND[e.kind]?.label ?? e.kind}
              </Badge>
              <span className="tabular-nums">예상 소진율 {e.burnPct.toFixed(1)}%</span>
              {(e.kind === 'downgrade' || e.kind === 'hardcap') && !draft.auto_downgrade && (
                <span className="text-[12px] text-muted">· 관찰 모드(제안만)</span>
              )}
            </li>
          ))}
        </ul>
        <p className="mt-3 text-[12px] text-muted">
          예상 소진율은 경과 3일째부터 계산합니다(그 전은 예측 보류). 해제는 임계치 − {draft.hysteresis_pct}%p
          이하로 내려와야 합니다.
        </p>
      </div>
    </div>
  );
}
