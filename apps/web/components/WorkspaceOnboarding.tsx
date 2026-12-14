'use client';

import { Database, FileSpreadsheet, KeyRound, Layers } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

/** 「내 데이터」를 처음 눌렀을 때 — 워크스페이스 만들기 */
export function WorkspaceOnboarding({ unavailable }: { unavailable: string | null }) {
  const router = useRouter();
  const [name, setName] = useState('내 워크스페이스');
  const [fx, setFx] = useState('1380');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const create = async () => {
    setBusy(true);
    setErr(null);
    const r = await fetch('/api/v1/workspace', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, usdKrw: Number(fx) }),
    });
    setBusy(false);
    if (!r.ok) {
      setErr(((await r.json().catch(() => ({}))) as { error?: string }).error ?? '만들지 못했습니다');
      return;
    }
    router.push('/settings');
    router.refresh();
  };
  const steps = [
    {
      icon: Layers,
      title: '서비스·요금제 등록',
      body: 'AI 기능(서비스)과 월 예산, 구독 매출(CSV)을 넣으면 유저별 마진이 계산됩니다.',
    },
    {
      icon: FileSpreadsheet,
      title: '사용량 CSV 올리기',
      body: 'OpenAI·Anthropic 사용량 내보내기를 올려 지난 기록을 바로 채웁니다.',
    },
    {
      icon: KeyRound,
      title: 'SDK·API로 실시간 수집',
      body: 'API 키를 발급해 앱에서 track() 한 줄로 보내면 화면에 바로 반영됩니다.',
    },
  ];
  return (
    <div className="mx-auto max-w-3xl px-4 py-10 sm:px-8 sm:py-16">
      <div className="flex items-center gap-2 text-[13px] font-medium text-accent">
        <Database className="size-4" aria-hidden />내 데이터
      </div>
      <h1 className="mt-2 text-[26px] font-bold tracking-tight text-ink">내 회사 데이터로 시작하기</h1>
      <p className="mt-2 text-[14px] leading-relaxed text-muted">
        데모(가상 회사 하루마켓)는 그대로 두고, 내 데이터는 별도 공간에 저장합니다. 화면은{' '}
        <b>오늘 기준 이번 달</b>을 보여 주고, 왼쪽 위 「데모 | 내 데이터」로 언제든 오갈 수 있습니다. 데이터는
        이 컴퓨터(또는 설정한 DB)에만 저장되고, 프롬프트·응답 원문은 받지 않습니다.
      </p>
      <ol className="mt-8 grid gap-3 sm:grid-cols-3">
        {steps.map((s, i) => (
          <li key={s.title} className="rounded-lg border border-line bg-white p-4">
            <s.icon className="size-5 text-slate-500" aria-hidden />
            <div className="mt-2 text-[13px] font-semibold text-ink">
              {i + 1}. {s.title}
            </div>
            <p className="mt-1 text-[12px] leading-relaxed text-muted">{s.body}</p>
          </li>
        ))}
      </ol>
      {unavailable ? (
        <p className="mt-8 rounded-md bg-amber-50 px-4 py-3 text-[13px] text-amber-800">{unavailable}</p>
      ) : (
        <div className="mt-8 flex flex-wrap items-end gap-3 rounded-lg border border-line bg-canvas p-5">
          <label className="flex flex-col gap-1 text-[12px] text-muted">
            워크스페이스 이름
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={60}
              className="h-9 w-56 rounded-md border border-line bg-white px-3 text-[14px] text-ink"
            />
          </label>
          <label className="flex flex-col gap-1 text-[12px] text-muted">
            환율(원/USD)
            <input
              value={fx}
              onChange={(e) => setFx(e.target.value.replace(/[^0-9.]/g, ''))}
              inputMode="decimal"
              className="h-9 w-28 rounded-md border border-line bg-white px-3 text-right text-[14px] text-ink tabular-nums"
            />
          </label>
          <button
            type="button"
            onClick={create}
            disabled={busy || !name.trim() || !(Number(fx) >= 100)}
            className="h-9 rounded-lg bg-ink px-4 text-[13px] font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {busy ? '만드는 중…' : '내 데이터로 시작'}
          </button>
          {err && <p className="w-full text-[12px] text-loss">{err}</p>}
        </div>
      )}
    </div>
  );
}
