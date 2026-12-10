/**
 * 금액·반올림 유틸.
 * - USD는 마이크로(1e-6) 정수, KRW는 원 정수로만 다룬다(부동소수 누적 금지).
 * - 반올림은 모두 half-up(0.5는 올림). 음수는 절댓값 기준 half-up.
 */

/** 정수 나눗셈 half-up 반올림: round(n / d). d > 0 */
export function divRoundHalfUp(n: number, d: number): number {
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(d) || d <= 0) {
    throw new RangeError(`divRoundHalfUp: 정수만 허용 (n=${n}, d=${d})`);
  }
  if (n < 0) return -divRoundHalfUp(-n, d);
  const q = Math.floor(n / d);
  const r = n - q * d;
  return r * 2 >= d ? q + 1 : q;
}

/** 환율은 소수 2자리까지 허용 → 'centi-KRW per USD' 정수로 보관 (1380.00 → 138000) */
export function fxToCenti(usdKrw: number): number {
  return Math.round(usdKrw * 100);
}

/** 마이크로 USD → 원(정수, half-up) */
export function microsToKrw(micros: number, usdKrw: number): number {
  const centi = fxToCenti(usdKrw);
  // micros × centi / (1e6 × 100)
  return divRoundHalfUp(micros * centi, 100_000_000);
}

/**
 * 마이크로 USD → 원(소수 포함, 표시·검산 전용). 집계·저장에는 쓰지 않는다.
 * 예) 27,500 micros × 1380 = 37.95원
 */
export function microsToKrwExact(micros: number, usdKrw: number): number {
  return (micros * fxToCenti(usdKrw)) / 100_000_000;
}

/**
 * 건당 원가 표시 반올림 규칙(§4.9.1 수정판):
 *  - ₩100 미만: 1원 단위 (37.95 → 38, 14.904 → 15)
 *  - ₩100 이상: 10원 단위 (538.2 → 540)
 */
export function roundUnitCostKrw(krw: number): number {
  if (!Number.isFinite(krw)) return krw;
  const sign = krw < 0 ? -1 : 1;
  const a = Math.abs(krw);
  const step = a < 100 ? 1 : 10;
  return sign * Math.floor(a / step + 0.5 + 1e-9) * step;
}
