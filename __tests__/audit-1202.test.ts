// @vitest-environment node
/**
 * 2026-12-02 — 11/16 점검에서 남은 항목(P7 · P8 · P10 · P14 · P17)과 11/27 시연에서 나온 날짜 문제를 고친 것의 시험.
 */
import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import fs from 'fs';
import path from 'path';
import { scanOrderSheet } from '@/lib/parser/order-scan';
import { compareSizes } from '@/lib/purchase-order/match';
import { awaitingMore, deriveStage } from '@/lib/purchase-order/stage';
import { dayDiff, isFutureDate, isTooFarAhead, relativeDayLabel } from '@/lib/production/work-date';
import { invalidItems } from '@/lib/work-order/revise';
import { isImportedOrder } from '@/lib/production/produced-quantity';

const sheet = (rows: unknown[][]) => XLSX.utils.aoa_to_sheet(rows);
const HEAD = ['NO', '품명', '가로', '세로', '수량', '비고'];

describe('발주서 읽기 — 조용히 틀리던 곳 (점검 P8)', () => {
  it('글자로 적힌 숫자(1,200 · 1500mm · 2조)를 읽는다', () => {
    const s = scanOrderSheet(sheet([HEAD, [1, '5CL+12Ar+5CL', '1,200', '1500mm', '2조', '거실']]));
    const items = s.rows.filter(r => r.kind === 'item');
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ width_mm: 1200, height_mm: 1500, quantity: 2 });
    expect(s.notes.join(' ')).not.toContain('1조로');
  });

  it('위치 글자(84A · 5~15층)는 숫자로 읽지 않는다', () => {
    const s = scanOrderSheet(sheet([HEAD, [1, '5CL+12Ar+5CL', '84A', '5~15층', 3, '거실']]));
    expect(s.rows.filter(r => r.kind === 'item')).toHaveLength(0);
  });

  it('수량을 못 읽어 1조로 둔 행을 맨 위 확인 사항으로 알린다', () => {
    const s = scanOrderSheet(sheet([HEAD, [1, '5CL+12Ar+5CL', 1200, 1500, '', '거실'], [2, '', 900, 800, '확인중', '방']]));
    expect(s.rows.filter(r => r.kind === 'item').map(r => r.quantity)).toEqual([1, 1]);
    expect(s.notes.some(n => n.includes('2행을 1조로') && n.includes('엑셀 2행, 3행'))).toBe(true);
  });

  it('가로 · 세로 중 하나를 못 읽어 빠지는 행을 알린다', () => {
    const s = scanOrderSheet(sheet([HEAD, [1, '5CL+12Ar+5CL', 1200, 1500, 2, '거실'], [2, '', 900, '미정', 3, '방']]));
    expect(s.rows.filter(r => r.kind === 'item')).toHaveLength(1);
    expect(s.notes.some(n => n.includes('1행을 제외') && n.includes('3행'))).toBe(true);
  });

  it("'계' 행 없이 유리 구성이 바뀌면 다른 품목으로 읽고, 사양 줄은 앞 품목에 붙인다", () => {
    const s = scanOrderSheet(sheet([
      HEAD,
      [1, '5CL+12Ar+5CL', 1200, 1500, 2, '거실'],
      [2, '단열간봉/알곤', 900, 800, 1, '방'],
      [3, '6CL+14Ar+6LE', 700, 600, 4, '욕실'],
    ]));
    const items = s.rows.filter(r => r.kind === 'item');
    expect(items.map(r => r.product_name)).toEqual(['5CL+12Ar+5CL', '5CL+12Ar+5CL', '6CL+14Ar+6LE']);
    expect(s.blocks).toHaveLength(2);
    expect(s.blocks[0].spec_note).toContain('단열간봉');
    expect(s.notes.some(n => n.includes('4행에서 품명이'))).toBe(true);
  });

  it("'개소' 대신 '세대수' 로 적힌 양식도 합계 열을 수량으로 읽는다", () => {
    const s = scanOrderSheet(sheet([
      ['NO', '품명', '가로', '세로', '수량', '세대수', '합계', '비고'],
      [1, '5CL+12Ar+5CL', 1200, 1500, 2, 4, 8, '거실'],
    ]));
    expect(s.rows.filter(r => r.kind === 'item')[0].quantity).toBe(8);
  });
});

describe('발주서 ↔ 작업의뢰서 대조 — 배수는 품명 블록 수까지만 (점검 P10)', () => {
  const pkg = [{ width_mm: 1000, height_mm: 2000, quantity: 10 }];
  it('품명이 하나인데 10배면 일치가 아니다', () => {
    const r = compareSizes(pkg, [{ width_mm: 1000, height_mm: 2000, quantity: 100, product_name: '24T 복층' }]);
    expect(r.ok).toBe(false);
    expect(r.diffs[0]).toMatchObject({ expected: 10, actual: 100 });
  });
  it('외 · 내 두 품명 블록에 같은 규격이 되풀이되면 2배 일치', () => {
    const r = compareSizes(pkg, [
      { width_mm: 1000, height_mm: 2000, quantity: 10, product_name: '5CL(外)' },
      { width_mm: 1000, height_mm: 2000, quantity: 10, product_name: '5LE(內)' },
    ]);
    expect(r).toMatchObject({ ok: true, multiple: 2 });
  });
  it('품명 없이 부르면 예전처럼 배수만 본다', () => {
    expect(compareSizes(pkg, [{ width_mm: 1000, height_mm: 2000, quantity: 20 }])).toMatchObject({ ok: true, multiple: 2 });
  });
});

describe('생산일자 · 납품일 (2026-11-27 시연 · 점검 P14)', () => {
  it('오늘보다 뒤인지', () => {
    expect(isFutureDate('2026-11-28', '2026-11-27')).toBe(true);
    expect(isFutureDate('2026-11-27', '2026-11-27')).toBe(false);
    expect(isFutureDate('2026-12-31', '2027-01-01')).toBe(false);
  });
  it('납품일은 한 달 넘게 뒤면 받지 않는다', () => {
    expect(isTooFarAhead('2026-12-28', '2026-11-27')).toBe(false);
    expect(isTooFarAhead('2027-11-27', '2026-11-27')).toBe(true);
  });
  it('날짜 차이와 이름표', () => {
    expect(dayDiff('2026-02-28', '2026-03-01')).toBe(1);
    expect(relativeDayLabel('2026-11-27', '2026-11-27')).toBe('오늘');
    expect(relativeDayLabel('2026-11-26', '2026-11-27')).toBe('어제');
    expect(relativeDayLabel('2026-11-20', '2026-11-27')).toBe('7일 전');
    expect(relativeDayLabel('2026-11-28', '2026-11-27')).toBe('내일');
  });
});

describe('작업의뢰서 품목 검사 (점검 P17 · P7)', () => {
  const row = { no: 1, product_name: '24T 복층', width_mm: 1000, height_mm: 2000, quantity: 3, area_m2: 6, remark: null };
  it('음수 · 소수 수량, 0 이하 규격은 받지 않는다', () => {
    expect(invalidItems([row])).toBeNull();
    expect(invalidItems([{ ...row, quantity: -2 }])).toContain('1 이상의 정수');
    expect(invalidItems([{ ...row, quantity: 1.5 }])).toContain('1 이상의 정수');
    expect(invalidItems([{ ...row, width_mm: -5 }])).toContain('0보다 큰');
  });
  it("'지난 작업의뢰서 가져오기' 로 넣은 의뢰서를 메모로 안다", () => {
    expect(isImportedOrder('ERP 주문번호 123 · 지난 작업의뢰서 가져오기 2026-11-16')).toBe(true);
    expect(isImportedOrder('MES 생산실적으로 등록')).toBe(false);
    expect(isImportedOrder(null)).toBe(false);
  });
});

describe('위치 열 — 층을 한글로 적은 타입 · 층 칸 (2026-11-27 회의, 업무지원부)', () => {
  const HEAD2 = ['위치', '품명', '두께', '가로', '세로', '수량', '평수', '', '비고'];
  it('"84A 36~최상층" 에서 타입과 층을 읽는다', () => {
    const s = scanOrderSheet(sheet([
      HEAD2,
      ['1동 1호', '5GN+12Ar+5DURA MAX', 22, 305, 950, 28, null, null, '드레스룸'],
      ['84A 36~최상층', null, 22, 705, 1820, 14, null, null, '발코니1'],
    ]));
    const items = s.rows.filter(r => r.kind === 'item');
    expect(items).toHaveLength(2);
    for (const r of items) expect(r).toMatchObject({ location_dong: '1동', location_line: '1호', location_type: '84A', location_floor: '36~최상층' });
  });
  it('예전 표기 "84A 31~35F" 는 그대로 읽는다', () => {
    const s = scanOrderSheet(sheet([
      HEAD2,
      ['3동 1호', '5GN+12Ar+5DURA MAX', 22, 305, 950, 28, null, null, '드레스룸'],
      ['84A 31~35F', null, 22, 705, 1820, 14, null, null, '발코니1'],
    ]));
    expect(s.rows.filter(r => r.kind === 'item')[0]).toMatchObject({ location_type: '84A', location_floor: '31~35F' });
  });
  const REAL = path.join(process.cwd(), '..', '엑셀참고자료', '발주서(우미건설-남원주 역세권1차).xlsx');
  it.skipIf(!fs.existsSync(REAL))('실물 남원주 8차 — 313행 모두 타입 · 층이 채워진다', () => {
    const s = scanOrderSheet(XLSX.readFile(REAL).Sheets['8차']);
    const items = s.rows.filter(r => r.kind === 'item');
    expect(items).toHaveLength(313);
    expect(items.filter(r => !r.location_type || !r.location_floor)).toHaveLength(0);
  }, 30000);
});

describe("발주서 '완료' — 작업의뢰서 등록 마감 (2026-12-02 사용자 \"여러 작업의뢰서 나올 건데\")", () => {
  const now = new Date('2026-12-02T03:00:00Z');
  const made = (linked_at: string) => ({ work_order_id: 'w1', total: 10, produced: 10, manual: true, linked_at });
  it('변환기를 안 쓴 건은 다 만들어도 마감 전에는 생산 중 — 추가 작업의뢰서 대기', () => {
    const pk = [made('2026-12-01T00:00:00Z')];
    expect(deriveStage('checked', pk, { now })).toBe('producing');
    expect(awaitingMore(pk, { now })).toBe(true);
  });
  it('마감하면 완료', () => {
    const pk = [made('2026-12-01T00:00:00Z')];
    expect(deriveStage('checked', pk, { closed: true, now })).toBe('done');
    expect(awaitingMore(pk, { closed: true, now })).toBe(false);
  });
  it('마감하지 않아도 마지막 연결 뒤 14일이 지나면 완료', () => {
    expect(deriveStage('checked', [made('2026-11-10T00:00:00Z')], { now })).toBe('done');
  });
  it('마감한 뒤 새 작업의뢰서를 붙이면 다시 생산 중', () => {
    const pk = [made('2026-11-20T00:00:00Z'), { work_order_id: 'w2', total: 5, produced: 0, manual: true, linked_at: '2026-12-02T00:00:00Z' }];
    expect(deriveStage('checked', pk, { closed: true, now })).toBe('producing');
    expect(awaitingMore(pk, { closed: true, now })).toBe(false);
  });
  it('변환기로 만든 포장(몇 장인지 아는 건)은 예전처럼 다 붙고 다 만들면 완료', () => {
    const pk = [{ work_order_id: 'w1', total: 10, produced: 10, manual: false, linked_at: '2026-12-01T00:00:00Z' }];
    expect(deriveStage('erp_ready', pk, { now })).toBe('done');
    expect(deriveStage('erp_ready', [...pk, { work_order_id: null, manual: false }], { now })).toBe('linking');
  });
});
