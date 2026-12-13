'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { btnCls, call, inputCls, Msg } from './api';

/** 워크스페이스: 이름·환율·기준 월·전사 월 예산 */
export function WorkspaceForm(p: {
  name: string;
  usdKrw: number;
  month: string;
  months: string[];
  thisMonth: string;
  budgetKrw: number | null;
}) {
  const router = useRouter();
  const [name, setName] = useState(p.name);
  const [fx, setFx] = useState(String(p.usdKrw));
  const [month, setMonth] = useState(p.month);
  const [budget, setBudget] = useState(p.budgetKrw === null ? '' : String(p.budgetKrw));
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // 기준 월 후보: 이번 달 + 데이터가 있는 달 + 최근 12개월
  const recent = Array.from({ length: 12 }, (_, i) => {
    const [y, m] = p.thisMonth.split('-').map(Number) as [number, number];
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  });
  const months = [...new Set([...p.months, ...recent])]
    .filter((m) => m <= p.thisMonth)
    .sort()
    .reverse();
  const save = async () => {
    setBusy(true);
    const r = await call('/api/v1/workspace', 'PATCH', {
      name,
      usdKrw: Number(fx),
      month,
      budgetKrw: budget.trim() === '' ? null : Number(budget.replace(/,/g, '')),
    });
    setBusy(false);
    setMsg({ ok: r.ok, text: r.ok ? '저장했습니다.' : (r.error ?? '') });
    if (r.ok) router.refresh();
  };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-[12px] text-muted">
          이름
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={60}
            className={`${inputCls} w-56`}
          />
        </label>
        <label className="flex flex-col gap-1 text-[12px] text-muted">
          환율(원/USD)
          <input
            value={fx}
            onChange={(e) => setFx(e.target.value.replace(/[^0-9.]/g, ''))}
            inputMode="decimal"
            className={`${inputCls} w-28 text-right tabular-nums`}
          />
        </label>
        <label className="flex flex-col gap-1 text-[12px] text-muted">
          기준 월
          <select value={month} onChange={(e) => setMonth(e.target.value)} className={`${inputCls} w-44`}>
            <option value="auto">이번 달(자동, {p.thisMonth})</option>
            {months
              .filter((m) => m !== p.thisMonth)
              .map((m) => (
                <option key={m} value={m}>
                  {m}
                  {p.months.includes(m) ? ' · 데이터 있음' : ''}
                </option>
              ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[12px] text-muted">
          전사 월 예산(원)
          <input
            value={budget}
            onChange={(e) => setBudget(e.target.value.replace(/[^0-9]/g, ''))}
            inputMode="numeric"
            placeholder="없음"
            className={`${inputCls} w-40 text-right tabular-nums`}
          />
        </label>
        <button type="button" onClick={save} disabled={busy} className={btnCls}>
          저장
        </button>
      </div>
      <p className="text-[12px] text-muted">
        기준 월을 지난달로 두면 그달 전체를 확정값으로 보여 줍니다(예측 없음). 지난 사용량 CSV를 넣었을 때
        쓰세요. 환율은 원화 환산에만 쓰이고, 저장된 금액(USD)은 바뀌지 않습니다.
      </p>
      {msg && <Msg ok={msg.ok} text={msg.text} />}
    </div>
  );
}
