'use client';

/** 설정 화면 공용: JSON 요청 → {ok, data, error} */
export async function call<T = unknown>(
  path: string,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  body?: unknown,
): Promise<{ ok: boolean; data: T; error: string | null }> {
  const r = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await r.json().catch(() => ({}))) as T & { error?: string; errors?: string[] };
  const error = r.ok ? null : (data.errors?.join(' · ') ?? data.error ?? `요청 실패(${r.status})`);
  return { ok: r.ok, data, error };
}

export const inputCls = 'h-9 rounded-md border border-line bg-white px-3 text-[13px] text-ink';
export const btnCls =
  'inline-flex h-9 items-center justify-center rounded-lg bg-ink px-4 text-[13px] font-semibold text-white hover:bg-slate-800 disabled:opacity-50';
export const btn2Cls =
  'inline-flex h-9 items-center justify-center rounded-lg border border-line px-3 text-[13px] text-ink hover:bg-slate-50 disabled:opacity-50';

export function Msg({ ok, text }: { ok: boolean; text: string | null }) {
  if (!text) return null;
  return <p className={ok ? 'text-[12px] text-positive' : 'text-[12px] text-loss'}>{text}</p>;
}
