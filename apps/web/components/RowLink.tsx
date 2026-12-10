'use client';

import { useRouter } from 'next/navigation';
import type { ReactNode } from 'react';

/** 행 전체 클릭 드릴다운(키보드 Enter 지원) */
export function RowLink({ href, children, label }: { href: string; children: ReactNode; label: string }) {
  const router = useRouter();
  return (
    <tr
      tabIndex={0}
      aria-label={label}
      onClick={() => router.push(href)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') router.push(href);
      }}
      className="cursor-pointer transition-colors hover:bg-slate-50 focus:bg-slate-50"
    >
      {children}
    </tr>
  );
}
