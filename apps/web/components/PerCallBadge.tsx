import { Badge } from '@marginproof/ui';

/** trace_id 없는 CSV에서 와서 '호출 1건 = 업무 1건'으로 센 업무가 섞여 있을 때 */
export function PerCallBadge({ share, className }: { share: number; className?: string }) {
  const all = share >= 0.999;
  return (
    <Badge
      tone="warn"
      className={`px-1.5 py-0 text-[11px] ${className ?? ''}`}
      title={`업무의 ${Math.round(share * 100)}%가 trace_id 없는 CSV에서 와서 호출 1건을 업무 1건으로 셌습니다. 한 업무에 AI를 여러 번 부른다면 실제 업무 1건 원가는 더 높습니다.`}
    >
      {all ? '호출 기준' : '일부 호출 기준'}
    </Badge>
  );
}
