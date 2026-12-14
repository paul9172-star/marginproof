'use client';

import { Lock, X } from 'lucide-react';
import { useEffect, useState } from 'react';

/** 배지 클릭 → 보안 설명 드로어(§6.5 FAQ 요약). "100% 안전" 같은 문구는 쓰지 않는다 */
export function ZeroPayloadBadge() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="원문 미수집 (Zero-Payload)"
        className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-line px-2.5 text-[13px] text-ink hover:bg-slate-50 sm:px-3"
      >
        <Lock className="size-3.5 text-slate-500" aria-hidden />
        <span className="hidden sm:inline">원문 미수집 (Zero-Payload)</span>
      </button>
      {open && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <button
            type="button"
            aria-label="닫기"
            tabIndex={-1}
            className="absolute inset-0 bg-slate-900/20"
            onClick={() => setOpen(false)}
          />
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="Zero-Payload 보안 원칙"
            className="relative h-full w-[420px] max-w-full overflow-y-auto border-l border-line bg-white p-6 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-[16px] font-semibold">원문 미수집 (Zero-Payload)</h2>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded p-1 hover:bg-slate-100"
                aria-label="닫기"
              >
                <X className="size-4" />
              </button>
            </div>
            <p className="mt-3 text-[13px] leading-relaxed text-muted">
              프롬프트·응답 원문과 개인정보는 수집하지 않습니다. 모델명·토큰 수·지연·상태·비용 같은 숫자와
              사건만 받습니다.
            </p>
            <dl className="mt-5 space-y-4 text-[13px]">
              {[
                [
                  '저장하는 것',
                  'trace_id, service, model, 토큰 수, 시각, 상태(ok/error/aborted), 재시도 여부, 수락 이벤트(accept/edit/reject)',
                ],
                [
                  '버리는 것',
                  'prompt, messages, completion, response, content, 이메일·이름·전화번호 등. 들어오면 저장하지 않고 카운터만 올립니다(요청은 거부하지 않음).',
                ],
                [
                  '유저 식별자',
                  '고객사 salt로 HMAC 한 64자 hex만 받습니다. 원문 ID·이메일은 형식 검사에서 거부합니다.',
                ],
                [
                  '한계',
                  '고객이 태그 값에 사람 이름을 넣으면 그 값은 저장됩니다. 그래서 "원문 미수집"이라고만 씁니다.',
                ],
                [
                  '코드로 증명',
                  'packages/core/test/zero-payload.test.ts — 주민번호·전화번호가 담긴 이벤트를 넣어도 DB 행에 남지 않는지 CI에서 매번 검사합니다.',
                ],
              ].map(([k, v]) => (
                <div key={k}>
                  <dt className="font-semibold text-ink">{k}</dt>
                  <dd className="mt-1 leading-relaxed text-muted">{v}</dd>
                </div>
              ))}
            </dl>
          </aside>
        </div>
      )}
    </>
  );
}
