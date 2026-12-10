'use client';

import { cx } from '@marginproof/ui';
import {
  ChartNoAxesColumn,
  ChevronsLeft,
  ChevronsRight,
  Code,
  Layers,
  LayoutGrid,
  ShieldCheck,
  TrendingUp,
  Users,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';

const MENU: { href: string; label: string; icon: typeof LayoutGrid; tag?: string }[] = [
  { href: '/overview', label: '전사 종합', icon: LayoutGrid },
  { href: '/services', label: '서비스별 원가', icon: Layers },
  { href: '/users', label: '적자 유저 관리', icon: Users },
  { href: '/simulator', label: '절감 시뮬레이터', icon: TrendingUp },
  { href: '/pr', label: 'PR 원가 감시', icon: Code },
  { href: '/budget', label: '예산·가드레일', icon: ShieldCheck },
];

/**
 * 접힘 상태: null = 자동(1024px 미만이면 접힘, CSS만으로 처리 → 깜빡임·하이드레이션 차이 없음),
 * true/false = 사용자가 버튼으로 고른 값.
 */
export function Sidebar() {
  const path = usePathname();
  const [collapsed, setCollapsed] = useState<boolean | null>(null);
  // 펼쳤을 때만 보이는 요소: 자동이면 lg 이상에서만
  const wide = collapsed === null ? 'hidden lg:block' : collapsed ? 'hidden' : 'block';
  const wideInline = collapsed === null ? 'hidden lg:inline' : collapsed ? 'hidden' : 'inline';
  const toggle = () => setCollapsed((v) => !(v ?? !window.matchMedia('(min-width: 1024px)').matches));
  return (
    <aside
      className={cx(
        'sticky top-0 flex h-screen shrink-0 flex-col border-r border-line bg-side transition-[width] duration-150',
        collapsed === null ? 'w-[68px] lg:w-[232px]' : collapsed ? 'w-[68px]' : 'w-[232px]',
      )}
    >
      <Link href="/overview" className="flex h-16 items-center gap-2.5 px-5">
        <ChartNoAxesColumn className="size-5 shrink-0 text-ink" strokeWidth={2} aria-hidden />
        <span className={cx('text-[17px] font-bold tracking-tight text-ink', wideInline)}>Marginproof</span>
      </Link>
      <nav className="mt-2 flex flex-1 flex-col gap-1 px-3" aria-label="주 메뉴">
        {MENU.map((m) => {
          const active = path === m.href || path.startsWith(`${m.href}/`);
          const Icon = m.icon;
          return (
            <Link
              key={m.href}
              href={m.href}
              title={m.label}
              aria-current={active ? 'page' : undefined}
              className={cx(
                'flex h-10 items-center gap-3 rounded-lg px-3 text-[14px] transition-colors',
                active
                  ? 'bg-slate-200/70 font-semibold text-ink'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-ink',
              )}
            >
              <Icon className="size-[18px] shrink-0" strokeWidth={1.75} aria-hidden />
              <span className={cx('truncate', wideInline)}>{m.label}</span>
              {m.tag && (
                <span className={cx('ml-auto text-[10px] font-medium text-slate-500', wideInline)}>
                  {m.tag}
                </span>
              )}
            </Link>
          );
        })}
      </nav>
      <div className="px-3 pb-4">
        <div
          className={cx(
            'mb-3 rounded-lg border border-line bg-white px-3 py-2.5 text-[11px] leading-relaxed text-muted',
            wide,
          )}
        >
          <div className="font-semibold text-ink">데모 · 하루마켓(가상)</div>
          seed 42 · 2026년 12월 10일 기준
        </div>
        <button
          type="button"
          onClick={toggle}
          className="flex h-9 w-full items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
          aria-label="사이드바 접기/펼치기"
          aria-expanded={collapsed === null ? undefined : !collapsed}
        >
          <ChevronsLeft
            className={cx('size-4', collapsed === null ? 'hidden lg:block' : collapsed ? 'hidden' : 'block')}
          />
          <ChevronsRight
            className={cx('size-4', collapsed === null ? 'lg:hidden' : collapsed ? 'block' : 'hidden')}
          />
        </button>
      </div>
    </aside>
  );
}
