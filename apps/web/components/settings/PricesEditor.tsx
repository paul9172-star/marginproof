'use client';

import { Badge, Table, Td, Th } from '@marginproof/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { btn2Cls, btnCls, call, inputCls, Msg } from './api';

export interface PriceView {
  provider: string;
  model: string;
  label: string;
  effectiveFrom: string;
  input: number;
  output: number;
  cachedInput: number | null;
  cacheWrite: number | null;
  source: 'default' | 'custom';
}

const OFFICIAL: Record<string, string> = {
  openai: 'https://openai.com/api/pricing/',
  anthropic: 'https://www.anthropic.com/pricing#api',
  google: 'https://ai.google.dev/gemini-api/docs/pricing',
};
const usd = (n: number | null) => (n === null ? '—' : `$${n.toFixed(n < 1 ? 3 : 2)}`);

/** 단가표(USD / 1M 토큰) — 고친 값은 이 워크스페이스에만, 바꾼 뒤 「비용 다시 계산」 */
export function PricesEditor({ prices, today }: { prices: PriceView[]; today: string }) {
  const router = useRouter();
  const [edit, setEdit] = useState<Record<string, string> | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const open = (p?: PriceView) =>
    setEdit({
      provider: p?.provider ?? 'openai',
      model: p?.model ?? '',
      label: p?.label ?? '',
      effectiveFrom: today,
      input: p ? String(p.input) : '',
      output: p ? String(p.output) : '',
      cachedInput: p?.cachedInput === null || !p ? '' : String(p.cachedInput),
      cacheWrite: p?.cacheWrite === null || !p ? '' : String(p.cacheWrite),
    });
  const save = async () => {
    if (!edit) return;
    const n = (v: string) => (v.trim() === '' ? null : Number(v));
    const r = await call('/api/v1/workspace/prices', 'PUT', {
      provider: edit.provider,
      model: edit.model,
      label: edit.label || undefined,
      effectiveFrom: edit.effectiveFrom,
      input: Number(edit.input),
      output: Number(edit.output),
      cachedInput: n(edit.cachedInput ?? ''),
      cacheWrite: n(edit.cacheWrite ?? ''),
    });
    setMsg({
      ok: r.ok,
      text: r.ok
        ? `저장했습니다: ${edit.model}. 이미 저장된 호출에 반영하려면 「비용 다시 계산」을 누르세요.`
        : (r.error ?? ''),
    });
    if (r.ok) {
      setEdit(null);
      router.refresh();
    }
  };
  const reset = async (model: string) => {
    const r = await call(`/api/v1/workspace/prices?model=${encodeURIComponent(model)}`, 'DELETE');
    setMsg({
      ok: r.ok,
      text: r.ok ? `${model}을 기본 단가로 되돌렸습니다. 「비용 다시 계산」을 누르세요.` : (r.error ?? ''),
    });
    router.refresh();
  };
  const recalc = async () => {
    setBusy(true);
    const r = await call<{ calls: number; changed: number; unpriced: number }>(
      '/api/v1/workspace/prices/recalc',
      'POST',
    );
    setBusy(false);
    setMsg({
      ok: r.ok,
      text: r.ok
        ? `호출 ${r.data.calls.toLocaleString('ko-KR')}건 중 ${r.data.changed.toLocaleString('ko-KR')}건의 금액을 다시 계산했습니다${r.data.unpriced ? ` · 단가 미등록 ${r.data.unpriced.toLocaleString('ko-KR')}건(모델을 추가하세요)` : ''}.`
        : (r.error ?? ''),
    });
    router.refresh();
  };
  const set = (k: string) => (e: { target: { value: string } }) =>
    setEdit((x) => (x ? { ...x, [k]: e.target.value } : x));
  return (
    <div className="space-y-3">
      <p className="text-[13px] leading-relaxed text-slate-700">
        모델사 가격이 바뀌면 여기서 고치세요. 공식 가격표:{' '}
        {Object.entries(OFFICIAL).map(([k, u], i) => (
          <span key={k}>
            {i > 0 && ' · '}
            <a href={u} target="_blank" rel="noreferrer" className="text-accent hover:underline">
              {k === 'openai' ? 'OpenAI' : k === 'anthropic' ? 'Anthropic' : 'Google'}
            </a>
          </span>
        ))}
        . 「적용 시작일」 이후 호출부터 새 단가가 쓰이고, 고친 값은 이 워크스페이스에만 적용됩니다(데모는
        그대로).
      </p>
      <div className="flex gap-2">
        <button type="button" onClick={() => open()} className={btn2Cls}>
          + 모델 추가
        </button>
        <button type="button" onClick={recalc} disabled={busy} className={btnCls}>
          {busy ? '계산 중…' : '비용 다시 계산'}
        </button>
      </div>
      {edit && (
        <div className="flex flex-wrap items-end gap-3 rounded-lg border border-line bg-canvas p-4">
          <label className="flex flex-col gap-1 text-[12px] text-muted">
            제공사
            <select value={edit.provider} onChange={set('provider')} className={`${inputCls} w-32`}>
              <option value="openai">OpenAI</option>
              <option value="anthropic">Anthropic</option>
              <option value="google">Google</option>
              <option value="other">기타</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[12px] text-muted">
            모델 id
            <input
              value={edit.model}
              onChange={set('model')}
              placeholder="gpt-4o-mini"
              className={`${inputCls} w-44 font-mono`}
            />
          </label>
          <label className="flex flex-col gap-1 text-[12px] text-muted">
            적용 시작일
            <input
              type="date"
              value={edit.effectiveFrom}
              onChange={set('effectiveFrom')}
              className={`${inputCls} w-40`}
            />
          </label>
          {(
            [
              ['input', '입력 $/1M'],
              ['output', '출력 $/1M'],
              ['cachedInput', '캐시 읽기 $/1M'],
              ['cacheWrite', '캐시 쓰기 $/1M'],
            ] as const
          ).map(([k, l]) => (
            <label key={k} className="flex flex-col gap-1 text-[12px] text-muted">
              {l}
              <input
                value={edit[k] ?? ''}
                onChange={set(k)}
                inputMode="decimal"
                className={`${inputCls} w-28 text-right tabular-nums`}
              />
            </label>
          ))}
          <button
            type="button"
            onClick={save}
            disabled={!edit.model || edit.input === '' || edit.output === ''}
            className={btnCls}
          >
            저장
          </button>
          <button type="button" onClick={() => setEdit(null)} className={btn2Cls}>
            취소
          </button>
        </div>
      )}
      <Table>
        <thead>
          <tr>
            <Th>모델</Th>
            <Th align="right">입력</Th>
            <Th align="right">출력</Th>
            <Th align="right">캐시 읽기</Th>
            <Th align="right">캐시 쓰기</Th>
            <Th>적용 시작</Th>
            <Th />
          </tr>
        </thead>
        <tbody>
          {prices.map((p) => (
            <tr key={p.model}>
              <Td>
                <span className="font-medium">{p.label}</span>{' '}
                <span className="font-mono text-[11px] text-muted">{p.model}</span>{' '}
                {p.source === 'custom' && <Badge tone="info">내 단가</Badge>}
              </Td>
              <Td align="right">{usd(p.input)}</Td>
              <Td align="right">{usd(p.output)}</Td>
              <Td align="right">{usd(p.cachedInput)}</Td>
              <Td align="right">{usd(p.cacheWrite)}</Td>
              <Td className="text-slate-600">{p.effectiveFrom}</Td>
              <Td align="right" className="space-x-3 whitespace-nowrap">
                <button
                  type="button"
                  onClick={() => open(p)}
                  className="text-[12px] text-accent hover:underline"
                >
                  고치기
                </button>
                {p.source === 'custom' && (
                  <button
                    type="button"
                    onClick={() => reset(p.model)}
                    className="text-[12px] text-slate-500 hover:underline"
                  >
                    기본값으로
                  </button>
                )}
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>
      {msg && <Msg ok={msg.ok} text={msg.text} />}
    </div>
  );
}
