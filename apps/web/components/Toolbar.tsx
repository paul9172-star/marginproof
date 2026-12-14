import { dotDate } from '@marginproof/ui';
import { Calendar, ChevronDown, Upload } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { currentMode } from '@/lib/data';
import { ZeroPayloadBadge } from './ZeroPayloadBadge';

/** 상단 툴바 — 브레드크럼 + 전역 필터(기간·환경) + Zero-Payload 배지 + CSV 업로드 */
export async function Toolbar({
  section,
  page,
  from,
  to,
  extra,
  showGlobal = true,
  showActions = true,
}: {
  section: string;
  page: string;
  from?: string;
  to?: string;
  extra?: ReactNode;
  showGlobal?: boolean;
  /** Zero-Payload 배지 + CSV 업로드 버튼 */
  showActions?: boolean;
}) {
  const mode = await currentMode();
  return (
    <div className="sticky top-0 z-20 flex h-16 items-center justify-between gap-2 border-b border-line bg-white/95 px-4 max-md:pl-14 backdrop-blur sm:gap-4 sm:px-8">
      <nav aria-label="브레드크럼" className="flex min-w-0 items-center gap-2 text-[17px]">
        <span className="hidden shrink-0 text-slate-500 sm:inline">{section}</span>
        <span className="hidden text-slate-300 sm:inline">/</span>
        <span className="truncate font-semibold text-ink">{page}</span>
      </nav>
      <div className="flex min-w-0 shrink items-center gap-2">
        {extra}
        {showGlobal && from && to && (
          <>
            {mode === 'workspace' ? (
              <Link
                href="/settings#workspace"
                className="hidden h-9 items-center gap-2 rounded-lg border border-line px-3 text-[13px] text-ink hover:bg-slate-50 xl:inline-flex"
                title="기준 월 바꾸기(설정 → 워크스페이스)"
              >
                <Calendar className="size-4 text-slate-500" aria-hidden />
                {dotDate(from)} - {to.slice(5).replace('-', '.')}
                <ChevronDown className="size-3.5 text-slate-400" aria-hidden />
              </Link>
            ) : (
              <span
                className="hidden h-9 items-center gap-2 rounded-lg border border-line px-3 text-[13px] text-ink xl:inline-flex"
                title="이번 달(결제월) — 데모는 기간 고정"
              >
                <Calendar className="size-4 text-slate-500" aria-hidden />
                {dotDate(from)} - {to.slice(5).replace('-', '.')}
                <ChevronDown className="size-3.5 text-slate-400" aria-hidden />
              </span>
            )}
            <span
              className="hidden h-9 items-center gap-2 rounded-lg border border-line px-3 text-[13px] text-ink lg:inline-flex"
              title="환경 — 데모는 Production만"
            >
              환경: Production
              <ChevronDown className="size-3.5 text-slate-400" aria-hidden />
            </span>
          </>
        )}
        {showActions && (
          <>
            <ZeroPayloadBadge />
            <Link
              href="/import"
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-ink px-3.5 text-[13px] font-semibold text-white hover:bg-slate-800"
            >
              <Upload className="size-3.5" aria-hidden />
              CSV<span className="hidden sm:inline"> 업로드</span>
            </Link>
          </>
        )}
      </div>
    </div>
  );
}
