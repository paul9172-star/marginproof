'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';

export function AdminLoginForm({ next }: { next: string }) {
  const router = useRouter();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    start(async () => {
      const r = await fetch('/api/v1/admin/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      if (!r.ok) {
        const data = (await r.json().catch(() => ({}))) as { error?: string };
        setError(data.error ?? '로그인하지 못했습니다');
        return;
      }
      router.replace(next);
      router.refresh();
    });
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-side px-4 py-10">
      <form
        onSubmit={submit}
        className="w-full max-w-sm rounded-2xl border border-line bg-white p-6 shadow-sm sm:p-8"
      >
        <p className="text-[12px] font-semibold tracking-wide text-muted">Marginproof</p>
        <h1 className="mt-2 text-[22px] font-bold tracking-tight text-ink">관리자 로그인</h1>
        <p className="mt-2 text-[13px] leading-relaxed text-slate-600">
          설정 변경과 내 데이터 열람에는 관리자 비밀번호가 필요합니다. 공개 데모는 로그인 없이 볼 수 있습니다.
        </p>
        <label className="mt-6 block text-[13px] font-semibold text-ink" htmlFor="admin-password">
          비밀번호
        </label>
        <input
          id="admin-password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="mt-2 h-11 w-full rounded-lg border border-line px-3 text-[14px] text-ink outline-none focus:border-slate-400"
        />
        {error && (
          <p role="alert" className="mt-3 text-[13px] text-loss">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={pending || !password}
          className="mt-5 inline-flex h-11 w-full items-center justify-center rounded-lg bg-ink px-4 text-[14px] font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {pending ? '확인 중…' : '로그인'}
        </button>
        <Link
          href="/overview"
          className="mt-4 block text-center text-[13px] font-medium text-slate-600 underline-offset-4 hover:underline"
        >
          공개 데모로 돌아가기
        </Link>
      </form>
    </main>
  );
}
