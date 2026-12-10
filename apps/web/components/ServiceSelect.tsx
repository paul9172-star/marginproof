'use client';

import { ChevronDown } from 'lucide-react';
import { useRouter } from 'next/navigation';

/** 툴바용 서비스 선택(쿼리스트링 이동) */
export function ServiceSelect({
  value,
  options,
  basePath,
  label = '대상',
}: {
  value: string;
  options: readonly { slug: string; name: string }[];
  basePath: string;
  label?: string;
}) {
  const router = useRouter();
  return (
    <label className="relative inline-flex h-9 items-center rounded-lg border border-line pr-8 pl-3 text-[13px] text-ink hover:bg-slate-50">
      <span className="text-slate-500">{label}:&nbsp;</span>
      <select
        value={value}
        onChange={(e) => router.push(`${basePath}?service=${e.target.value}`)}
        className="cursor-pointer appearance-none bg-transparent pr-1 font-medium outline-none"
        aria-label={`${label} 서비스 선택`}
      >
        {options.map((o) => (
          <option key={o.slug} value={o.slug}>
            {o.name}
          </option>
        ))}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2.5 size-3.5 text-slate-400" aria-hidden />
    </label>
  );
}
