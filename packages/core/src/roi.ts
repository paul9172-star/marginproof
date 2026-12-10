/**
 * 행동 기반 ROI(§3.6) — 설문이 아니라 행동(그대로/고쳐서/버림)을 센다.
 *   수락률       = (accept + edit) / 전체
 *   good-as-is율 = accept / 전체
 *   재작업 강도  = edit 건의 평균 edit_ratio
 * 금액 환산은 보조 지표: 고객이 넣은 표준 처리시간·시간당 단가를 쓴 "추정"이고, 화면에 가정을 함께 보인다.
 *   절감 시간 = (accept × 1 + edit × (1 − 평균 edit_ratio)) × 표준 처리시간
 */
export interface RoiInput {
  accept: number;
  edit: number;
  reject: number;
  /** edit 건의 edit_ratio 합 */
  editRatioSum: number;
  /** 사람이 처리할 때 1건 표준 시간(분) — 고객 입력 */
  stdMinutes: number | null;
  /** 시간당 인건비(원) — 고객 입력 */
  hourlyKrw: number | null;
  /** 같은 기간 AI 원가(원) */
  aiCostKrw: number;
}

export interface RoiResult {
  total: number;
  acceptancePct: number | null;
  goodAsIsPct: number | null;
  rejectPct: number | null;
  reworkIntensity: number | null;
  savedHours: number | null;
  valueKrw: number | null;
  roiPct: number | null;
  costPerAcceptedKrw: number | null;
}

export function computeRoi(i: RoiInput): RoiResult {
  const total = i.accept + i.edit + i.reject;
  const pctOf = (n: number) => (total === 0 ? null : (n / total) * 100);
  const rework = i.edit === 0 ? null : i.editRatioSum / i.edit;
  const effective = i.accept + i.edit * (1 - (rework ?? 0));
  const savedHours = i.stdMinutes === null ? null : (effective * i.stdMinutes) / 60;
  const valueKrw = savedHours === null || i.hourlyKrw === null ? null : Math.round(savedHours * i.hourlyKrw);
  const accepted = i.accept + i.edit;
  return {
    total,
    acceptancePct: pctOf(accepted),
    goodAsIsPct: pctOf(i.accept),
    rejectPct: pctOf(i.reject),
    reworkIntensity: rework,
    savedHours,
    valueKrw,
    roiPct: valueKrw === null || i.aiCostKrw === 0 ? null : ((valueKrw - i.aiCostKrw) / i.aiCostKrw) * 100,
    costPerAcceptedKrw: accepted === 0 ? null : i.aiCostKrw / accepted,
  };
}
