/**
 * 생산일자 · 납품일 검사 (2026-11-27 회의 시연 — 생산 63조가 내일 날짜로 들어갔다).
 *
 * 생산은 이미 만든 것을 적는 기록이라 오늘보다 뒤일 수 없다 → 막는다.
 * 납품은 내일 현장에 들어갈 것을 오늘 적을 수 있어 막지 않고 화면이 한 번 묻는다. 다만 연도를 잘못 친 것 같은
 * 먼 날짜(한 달 넘게 뒤)는 서버가 막는다.
 */

/** 'YYYY-MM-DD' 두 날짜의 차이(일) — to 가 뒤면 양수 */
export function dayDiff(from: string, to: string): number {
  return Math.round((new Date(`${to}T12:00:00Z`).getTime() - new Date(`${from}T12:00:00Z`).getTime()) / 86_400_000);
}

/** 생산일자가 오늘보다 뒤인가 */
export function isFutureDate(date: string, today: string): boolean {
  return dayDiff(today, date) > 0;
}

/** 납품일로 받아 주는 가장 먼 날 — 오늘부터 31일 */
export const DELIVERY_MAX_AHEAD_DAYS = 31;

export function isTooFarAhead(date: string, today: string): boolean {
  return dayDiff(today, date) > DELIVERY_MAX_AHEAD_DAYS;
}

/** "오늘" · "어제" · "3일 전" · "내일" · "2일 뒤" */
export function relativeDayLabel(date: string, today: string): string {
  const d = dayDiff(today, date);
  if (d === 0) return '오늘';
  if (d === -1) return '어제';
  if (d === 1) return '내일';
  return d < 0 ? `${-d}일 전` : `${d}일 뒤`;
}
