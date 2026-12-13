'use client';

import { Badge, Table, Td, Th, won } from '@marginproof/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { btn2Cls, btnCls, call, inputCls, Msg } from './api';

export interface ServiceRowView {
  slug: string;
  name: string;
  kind: 'customer' | 'internal';
  primaryModel: string;
  downgradeModel: string | null;
  steps: string[];
  budgetKrw: number | null;
  autoCreated: boolean;
}

const blank: {
  slug: string;
  name: string;
  kind: 'customer' | 'internal';
  primaryModel: string;
  downgradeModel: string;
  steps: string;
  budget: string;
} = {
  slug: '',
  name: '',
  kind: 'customer',
  primaryModel: '',
  downgradeModel: '',
  steps: '',
  budget: '',
};

/** 서비스(= AI 기능) 등록·수정. slug는 SDK의 service 값과 같아야 한다 */
export function ServicesEditor({ services, models }: { services: ServiceRowView[]; models: string[] }) {
  const router = useRouter();
  const [form, setForm] = useState<typeof blank | null>(services.length === 0 ? { ...blank } : null);
  const [editing, setEditing] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const edit = (s: ServiceRowView) => {
    setEditing(true);
    setForm({
      slug: s.slug,
      name: s.name,
      kind: s.kind,
      primaryModel: s.primaryModel,
      downgradeModel: s.downgradeModel ?? '',
      steps: s.steps.join(', '),
      budget: s.budgetKrw === null ? '' : String(s.budgetKrw),
    });
    setMsg(null);
  };
  const save = async () => {
    if (!form) return;
    const r = await call('/api/v1/workspace/services', 'POST', {
      slug: form.slug.trim(),
      name: form.name.trim(),
      kind: form.kind,
      primaryModel: form.primaryModel.trim(),
      downgradeModel: form.downgradeModel.trim() || null,
      steps: form.steps
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean),
      budgetKrw: form.budget.trim() === '' ? null : Number(form.budget),
    });
    setMsg({ ok: r.ok, text: r.ok ? `저장했습니다: ${form.name}` : (r.error ?? '') });
    if (r.ok) {
      setForm(null);
      setEditing(false);
      router.refresh();
    }
  };
  const set = (k: keyof typeof blank) => (e: { target: { value: string } }) =>
    setForm((f) => (f ? { ...f, [k]: e.target.value } : f));
  return (
    <div className="space-y-4">
      {services.length > 0 && (
        <Table>
          <thead>
            <tr>
              <Th>서비스</Th>
              <Th>slug(SDK service)</Th>
              <Th>구분</Th>
              <Th>주력 모델 → 경량 모델</Th>
              <Th align="right">월 예산</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {services.map((s) => (
              <tr key={s.slug}>
                <Td>
                  {s.name}{' '}
                  {s.autoCreated && (
                    <Badge
                      tone="warn"
                      title="수집·CSV에서 처음 보여 자동으로 만든 서비스 — 이름과 예산을 정해 주세요"
                    >
                      자동 생성
                    </Badge>
                  )}
                </Td>
                <Td className="font-mono text-[12px] text-slate-600">{s.slug}</Td>
                <Td>{s.kind === 'customer' ? '대고객' : '사내'}</Td>
                <Td className="text-slate-600">
                  {s.primaryModel} {s.downgradeModel ? `→ ${s.downgradeModel}` : ''}
                </Td>
                <Td align="right">{s.budgetKrw === null ? '—' : won(s.budgetKrw)}</Td>
                <Td align="right">
                  <button
                    type="button"
                    onClick={() => edit(s)}
                    className="text-[12px] text-accent hover:underline"
                  >
                    수정
                  </button>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {form ? (
        <div className="space-y-3 rounded-lg border border-line bg-canvas p-4">
          <datalist id="mp-models">
            {models.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-[12px] text-muted">
              이름
              <input
                value={form.name}
                onChange={set('name')}
                placeholder="예: 고객상담 챗봇"
                className={`${inputCls} w-48`}
              />
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-muted">
              slug(영문 소문자·숫자·-)
              <input
                value={form.slug}
                onChange={set('slug')}
                disabled={editing}
                placeholder="support-bot"
                className={`${inputCls} w-40 font-mono disabled:bg-slate-50`}
              />
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-muted">
              구분
              <select value={form.kind} onChange={set('kind')} className={`${inputCls} w-28`}>
                <option value="customer">대고객</option>
                <option value="internal">사내 도구</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-muted">
              주력 모델
              <input
                list="mp-models"
                value={form.primaryModel}
                onChange={set('primaryModel')}
                placeholder="gpt-4o"
                className={`${inputCls} w-44`}
              />
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-muted">
              경량(강등) 모델 — 선택
              <input
                list="mp-models"
                value={form.downgradeModel}
                onChange={set('downgradeModel')}
                placeholder="gpt-4o-mini"
                className={`${inputCls} w-44`}
              />
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-muted">
              월 예산(원) — 선택
              <input
                value={form.budget}
                onChange={(e) =>
                  setForm((f) => (f ? { ...f, budget: e.target.value.replace(/[^0-9]/g, '') } : f))
                }
                inputMode="numeric"
                className={`${inputCls} w-36 text-right tabular-nums`}
              />
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-muted">
              단계(쉼표로, 선택)
              <input
                value={form.steps}
                onChange={set('steps')}
                placeholder="analyze, write, review"
                className={`${inputCls} w-56`}
              />
            </label>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={save}
              disabled={!form.slug || !form.name || !form.primaryModel}
              className={btnCls}
            >
              저장
            </button>
            {services.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setForm(null);
                  setEditing(false);
                }}
                className={btn2Cls}
              >
                취소
              </button>
            )}
          </div>
          <p className="text-[12px] text-muted">
            slug는 SDK의 <code>service</code> 값과 같아야 합니다. 경량 모델을 정하면 절감 시뮬레이터와
            가드레일 설정 내보내기에 쓰입니다.
          </p>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => {
            setForm({ ...blank });
            setEditing(false);
            setMsg(null);
          }}
          className={btn2Cls}
        >
          + 서비스 추가
        </button>
      )}
      {msg && <Msg ok={msg.ok} text={msg.text} />}
    </div>
  );
}
