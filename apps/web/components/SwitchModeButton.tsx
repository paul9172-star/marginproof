'use client';

import { useRouter } from 'next/navigation';
import { useTransition } from 'react';

/** 데모 ↔ 내 데이터 전환 버튼(사이드바 밖에서 쓸 때) */
export function SwitchModeButton({ to, children }: { to: 'demo' | 'workspace'; children: React.ReactNode }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() =>
        start(async () => {
          await fetch('/api/v1/workspace/mode', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ mode: to }),
          });
          router.refresh();
        })
      }
      className="inline-flex h-9 items-center rounded-lg bg-ink px-4 text-[13px] font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
    >
      {children}
    </button>
  );
}
