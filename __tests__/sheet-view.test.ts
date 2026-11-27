import { describe, expect, it } from 'vitest';
import { applyTint, colPx, cssColor, displayText, koreanSpecialFormat, maxDigitWidth, themePalette } from '@/lib/excel/sheet-view';

describe('엑셀 원본 모양 보기', () => {
  it('열 너비는 기본 글꼴의 숫자 한 자 너비로 — 엑셀에서 직접 잰 값과 같다', () => {
    const mdw = maxDigitWidth('맑은 고딕', 11);
    expect(mdw).toBe(8);
    // 엑셀에서 잰 값: 맑은 고딕 파일 8.1자 → 70.4px, 23.7자 → 195.2px (파일에는 여백 포함 너비가 적힌다)
    expect(Math.abs(colPx(8.7109375, mdw) - 70)).toBeLessThanOrEqual(1);
    expect(Math.abs(colPx(24.4, mdw) - 195)).toBeLessThanOrEqual(1);
    expect(maxDigitWidth('Calibri', 11)).toBe(7);
  });

  it('색 — ARGB · 테마 · 옛 색 번호 · 밝게/어둡게', () => {
    const theme = themePalette(undefined);
    expect(cssColor({ argb: 'FFFFFF00' }, theme)).toBe('#FFFF00');
    expect(cssColor({ theme: 1 }, theme)).toBe('#000000');
    expect(cssColor({ indexed: 10 }, theme)).toBe('#FF0000');
    expect(applyTint('000000', 0.5)).toBe('808080');
    expect(applyTint('FFFFFF', -0.25)).toBe('BFBFBF');
  });

  it('보이는 글자 — 표시 형식 · 수식 결과 · 서식 글자', () => {
    expect(displayText(1963, '_-* #,##0_-;-* #,##0_-;_-* "-"_-;_-@_-').trim()).toBe('1,963');
    expect(displayText({ formula: 'A1*2', result: 327.5622 }, '#,##0.00')).toBe('327.56');
    expect(displayText({ richText: [{ text: '※ ' }, { text: '포장' }] })).toBe('※ 포장');
    expect(displayText(null)).toBe('');
  });

  it('한국어 엑셀 형식 — 시스템 긴 날짜 · 요일 · General 뒤 글자 (부산 장안 발주서)', () => {
    const d = new Date(Date.UTC(2026, 8, 7));
    expect(koreanSpecialFormat('[$-F800]dddd, mmmm dd, yyyy', d)).toBe('2026년 9월 7일 월요일');
    expect(koreanSpecialFormat('yyyy"년" m"월" d"일" aaaa', d)).toBe('2026년 9월 7일 월요일');
    expect(koreanSpecialFormat('m/d(aaa)', d)).toBe('9/7(월)');
    expect(koreanSpecialFormat('General" Page"', 1)).toBe('1 Page');
    expect(koreanSpecialFormat('#,##0', 1963)).toBeNull();
  });
});
