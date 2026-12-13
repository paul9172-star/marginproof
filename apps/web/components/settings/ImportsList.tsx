'use client';

import { Badge, Table, Td, Th } from '@marginproof/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Msg } from './api';

export interface ImportView {
  id: number;
  fileName: string;
  requests: number;
  tasks: number;
  calls: number;
  perCallTasks: number;
  costKrw: number;
  periodFrom: string | null;
  periodTo: string | null;
  createdAt: string;
}

/** CSV 가져오기 기록 — 잘못 올렸으면 되돌리기 */
export function ImportsList({ imports }: { imports: ImportView[] }) {
  const router = useRouter();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const undo = async (i: ImportView) => {
    if (
      !window.confirm(
        `"${i.fileName}"로 들어온 업무 ${i.tasks.toLocaleString('ko-KR')}건(호출 ${i.calls.toLocaleString('ko-KR')}건)을 지울까요?`,
      )
    )
      return;
    const r = await fetch(`/api/v1/workspace/imports/${i.id}`, { method: 'DELETE' });
    setMsg({ ok: r.ok, text: r.ok ? '되돌렸습니다.' : '되돌리지 못했습니다.' });
    router.refresh();
  };
  if (imports.length === 0)
    return (
      <p className="text-[13px] text-muted">
        아직 없습니다.{' '}
        <Link href="/import" className="text-accent hover:underline">
          CSV 업로드
        </Link>
        에서 분석한 뒤 「내 워크스페이스에 저장」을 누르면 여기에 남습니다.
      </p>
    );
  return (
    <div className="space-y-2">
      <Table>
        <thead>
          <tr>
            <Th>파일</Th>
            <Th>기간</Th>
            <Th align="right">업무</Th>
            <Th align="right">호출</Th>
            <Th align="right">원가</Th>
            <Th>저장</Th>
            <Th />
          </tr>
        </thead>
        <tbody>
          {imports.map((i) => (
            <tr key={i.id}>
              <Td>{i.fileName}</Td>
              <Td className="text-slate-600">
                {i.periodFrom} ~ {i.periodTo}
              </Td>
              <Td align="right">
                {i.tasks.toLocaleString('ko-KR')}
                {i.perCallTasks > 0 && (
                  <Badge
                    tone="warn"
                    className="ml-2"
                    title="파일에 trace_id가 없어 호출 1건을 업무 1건으로 셌습니다. 업무 1건 원가가 실제보다 낮게 보일 수 있습니다."
                  >
                    호출 기준
                  </Badge>
                )}
              </Td>
              <Td align="right">{i.calls.toLocaleString('ko-KR')}</Td>
              <Td align="right">₩{i.costKrw.toLocaleString('ko-KR')}</Td>
              <Td className="text-slate-600">{i.createdAt.slice(0, 16).replace('T', ' ')}</Td>
              <Td align="right">
                <button
                  type="button"
                  onClick={() => undo(i)}
                  className="text-[12px] text-loss hover:underline"
                >
                  되돌리기
                </button>
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>
      {imports.some((i) => i.perCallTasks > 0) && (
        <p className="text-[12px] leading-relaxed text-muted">
          <b className="font-medium text-amber-700">호출 기준</b> — 파일에 trace_id 컬럼이 없어서 호출 1건을
          업무 1건으로 셌습니다. 한 업무에 AI를 여러 번 부르는 기능이면 업무 수는 많게, 업무 1건 원가는 낮게
          보입니다.
        </p>
      )}
      {msg && <Msg ok={msg.ok} text={msg.text} />}
    </div>
  );
}
