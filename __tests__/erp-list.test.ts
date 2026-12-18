import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import * as XLSX from 'xlsx';
import { importPlan, orderNumberOf, parseErpOrderList, productNameOf, toIsoDate, toNumber } from '@/lib/work-order/erp-list';

/**
 * 지난 작업의뢰서 한꺼번에 가져오기 — ERP 작업의뢰서 목록 엑셀(한 줄 = 품목 하나).
 * 실물: 엑셀 자료/20260911 AX 업로드.xlsx (회사 파일, 저장소에 안 올림)
 */

describe('칸 값 읽기', () => {
  it('쉼표 · 빈칸 숫자, 여러 꼴의 날짜, 두께 붙인 품명', () => {
    expect(toNumber('1,326 ')).toBe(1326);
    expect(toNumber('')).toBeNull();
    expect(toIsoDate(new Date(2026, 0, 2))).toBe('2026-01-02');
    expect(toIsoDate('1/8/26')).toBe('2026-01-08');
    expect(toIsoDate('2026.1.9')).toBe('2026-01-09');
    expect(toIsoDate(46024)).toBe('2026-01-02');
    expect(productNameOf('5CL+12A+5로이', 22)).toBe('22T 5CL+12A+5로이');
    expect(productNameOf('24T 5CL+14Ar.+5로이', 24)).toBe('24T 5CL+14Ar.+5로이');
    expect(productNameOf('투명강화', 8)).toBe('8T 투명강화');
  });
});

describe('목록 → 의뢰번호별 작업의뢰서', () => {
  // 칸 순서를 섞고, 위에 제목 줄을 둔다 — 머리 이름으로 찾는지
  const rows: unknown[][] = [
    ['ERP 작업의뢰서 목록'],
    ['의뢰번호', 'NO', '품명', '두께', '가로규격', '세로규격', '주문수량', '출고수량', '잔여수량', '거래처', '현장명', '주문일자', '납품일자', '비고', '주문번호'],
    ['26-0101', 2, '5CL+12A+5로이', 22, '1,995 ', 454, 1, 1, '', '가나건설(주)', '가나 현장', '1/5/26', '1/13/26', '2층', '260105-05'],
    ['26-0101', 1, '5CL+12A+5로이', 22, 450, 1994, 2, 0, 2, '가나건설(주)', '가나 현장', '1/5/26', '1/13/26', '1층', '260105-05'],
    ['26-0102', 1, '투명강화', 8, 460, 454, 3, 3, '', '다라창호', '', '1/6/26', '', '', '260106-01'],
    ['26-0103', 1, '', 22, 300, 300, 1, 0, 1, '마바', '', '', '', '', ''],      // 품명 없음 — 건너뜀
    ['26-0104', 1, '5CL+12A+5로이', 22, 'abc', 300, 1, 0, 1, '마바', '', '', '', '', ''], // 규격이 숫자 아님
    ['', '', '', '', '', '', '', '', '', '', '', '', '', '', ''],
  ];
  const p = parseErpOrderList(rows);

  it('머리 줄을 찾고 의뢰번호별로 묶는다 — 의뢰서 안은 NO 순서', () => {
    expect(p.headerRow).toBe(2);
    expect(p.orders.map(o => [o.work_order_number, o.items.length])).toEqual([['26-0101', 2], ['26-0102', 1]]);
    const o = p.orders[0];
    expect(o.items.map(i => i.no)).toEqual([1, 2]);
    expect(o).toMatchObject({ customer: '가나건설(주)', site: '가나 현장', request_date: '2026-01-05', delivery_date: '2026-01-13', erp_order_number: '260105-05' });
    expect(o.items[0]).toMatchObject({ product_name: '22T 5CL+12A+5로이', width_mm: 450, height_mm: 1994, quantity: 2, shipped: 0, remaining: 2, remark: '1층' });
    // 잔여 칸이 비면 수량 - 출고
    expect(o.items[1].remaining).toBe(0);
    expect([o.quantity, o.shipped, o.remaining]).toEqual([3, 1, 2]);
  });

  it('면적은 ERP 규칙(장당 최소 0.28㎡)으로 계산한다', () => {
    // 460×454 는 장당 0.21㎡ 지만 최소 0.28㎡ 가 걸린다 → 3장 0.84㎡
    expect(p.orders[1].items[0].area_m2).toBe(0.84);
  });

  it('비었거나 숫자가 아닌 줄은 넣지 않고 알린다', () => {
    expect(p.skipped.map(s => s.row)).toEqual([6, 7]);
    expect(p.itemCount).toBe(3);
  });

  it('ERP 목록 꼴은 겹친 줄 · 다른 꼴 번호가 없다 (MES 생산계획용 규칙이 기존 꼴을 바꾸지 않는다)', () => {
    expect(p.duplicates).toEqual([]);
    expect(p.conflicts).toEqual([]);
    expect(p.unusualNumbers).toEqual([]);
  });

  it('필수 칸이 없으면 무엇이 없는지 알린다', () => {
    const q = parseErpOrderList([['의뢰번호', '품명', '수량']]);
    // '수량' 은 주문수량 칸으로 알아본다 — 없는 것은 가로 · 세로뿐
    expect(q.missingColumns).toEqual(['가로규격', '세로규격']);
  });

  it('넣을 상태 — 다 나갔으면 완료, 잔여는 고른 대로', () => {
    const o = p.orders[0];
    expect(importPlan(o, { producedFromShipped: true, remainingStatus: 'active' })).toEqual({ produced: [0, 1], delivered: [0, 0], status: 'in_progress' });
    expect(importPlan(o, { producedFromShipped: true, remainingStatus: 'archive' }).status).toBe('completed');
    expect(importPlan(o, { producedFromShipped: false, remainingStatus: 'active' })).toEqual({ produced: [0, 0], delivered: [0, 0], status: 'pending' });
    expect(importPlan(p.orders[1], { producedFromShipped: true, remainingStatus: 'active' }).status).toBe('completed');
  });

  it('의뢰서마다 따로 고른 상태가 전체 기본값보다 먼저다 (2026-11-13 회의)', () => {
    const o = p.orders[0];
    const n = o.work_order_number;
    expect(importPlan(o, { producedFromShipped: true, remainingStatus: 'archive', statusByOrder: { [n]: 'active' } }).status).toBe('in_progress');
    expect(importPlan(o, { producedFromShipped: true, remainingStatus: 'active', statusByOrder: { [n]: 'archive' } }).status).toBe('completed');
    // 다른 의뢰서를 고른 것은 영향이 없다
    expect(importPlan(o, { producedFromShipped: true, remainingStatus: 'archive', statusByOrder: { '99-9999': 'active' } }).status).toBe('completed');
  });

  it('납품 기록 — 출고 수량을 생산으로 넣을 때만, 생산과 같은 수량', () => {
    const o = p.orders[0];
    expect(importPlan(o, { producedFromShipped: true, deliveredFromShipped: true, remainingStatus: 'active' }).delivered).toEqual([0, 1]);
    expect(importPlan(o, { producedFromShipped: false, deliveredFromShipped: true, remainingStatus: 'active' }).delivered).toEqual([0, 0]);
  });
});

const FIXTURE = path.join(process.cwd(), '엑셀 자료', '20260911 AX 업로드.xlsx');
describe.skipIf(!fs.existsSync(FIXTURE))('실물 — 20260911 AX 업로드.xlsx', () => {
  const wb = XLSX.readFile(FIXTURE, { cellDates: true });
  const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '', raw: true });
  const p = parseErpOrderList(rows);

  it('작업의뢰서 399건 · 품목 5,180줄을 빠짐없이 읽는다', () => {
    expect(p.missingColumns).toEqual([]);
    expect(p.skipped).toEqual([]);
    expect(p.duplicates).toEqual([]);
    expect(p.conflicts).toEqual([]);
    expect(p.unusualNumbers).toEqual([]);
    expect(p.orders).toHaveLength(399);
    expect(p.itemCount).toBe(5180);
  });

  it('첫 의뢰서 26-0002 — 머리글 · 품명 · 날짜', () => {
    const o = p.orders.find(x => x.work_order_number === '26-0002')!;
    expect(o).toMatchObject({ customer: '(주)한일기업', request_date: '2026-01-02', delivery_date: '2026-01-08', erp_order_number: '260102-01' });
    expect(o.items).toHaveLength(14);
    expect(o.items[0]).toMatchObject({ no: 1, product_name: '24T 5SKN154IIh/s+14단열(Ar.)+5CL', width_mm: 476, height_mm: 768, quantity: 4, shipped: 4 });
  });
});

/**
 * MES 생산계획 엑셀 (2026-12-18 김태윤 이사님 "계획 엑셀로 계획을 시스템에 올릴 수 있는지").
 * 실물: 생산실적/1218_이사님파일/MES 생산계획.xlsx (시트 Back, 35,582줄 — 회사 파일, 저장소에 안 올림)
 */
describe('MES 생산계획 꼴 → 의뢰번호별 작업의뢰서', () => {
  const HEAD = ['작업시작일', '의뢰번호', '거래처', '현장', '순서', '품목명', '가로', '세로', '동', '합계 : 수량', '합계 : 평수', '분류', 'YY', 'MM'];
  const r = (date: string, wo: unknown, customer: unknown, site: unknown, no: number, product: unknown, w: number, h: number, dong: unknown, qty: number) =>
    [date, wo, customer, site, no, product, w, h, dong, qty, 10.5, '계획', '2026', date.slice(5, 7)];
  const rows: unknown[][] = [
    HEAD,                                                                                                   // 1
    r('2026-01-02', '26-0001', '동양유리.샤시', 0, 1, '5newGN+14단열(Ar.)+5DURA MAX', 812, 1602, 0, 2),        // 2 현장 · 동이 0
    r('2026-01-02', '26-0001', '동양유리.샤시', 0, 2, '5ML+14단열(Ar.)+5CL', 812, 1602, 0, 2),                 // 3
    r('2026-01-05', '26-0063', '㈜엘엑스글라스', '현장B', 1, '5CL+12A+5로이', 700, 1200, '101동', 4),           // 4
    r('2026-01-05', '26-0063', '정석개발a', '현장B', 1, '5CL+12A+5로이', 700, 1200, '101동', 4),                // 5 거래처 이름만 다름 → 한 번만
    r('2026-01-09', '26-0063', '㈜엘엑스글라스', '현장B', 1, '5CL+12A+5로이', 700, 1200, '101동', 4),           // 6 작업시작일만 다름 → 한 번만
    r('2026-01-05', '26-0063', '㈜엘엑스글라스', '현장B', 2, '5CL+12A+5로이', 600, 1200, '102동', 2),           // 7
    r('2026-04-21', '26-0705', '동부건설(주)b', '현장C', 2, '5MZT128h/s+14단열(Ar.)+5CL', 985, 3085, '구조마감/1구간', 13), // 8
    r('2026-04-30', '26-0705', '동부건설(주)b', '현장C', 2, '5MZT128h/s+14단열(Ar.)+5CL', 980, 3080, '구조마감/1구간', 21), // 9 같은 순서 · 다른 규격 → 둘 다, 알림
    r('2026-03-04', '26-0388', '(주)태영건설c', '메디컬', 1, '5CL+12A+5로이', 304, 967, '103동', 24),          // 10
    r('2026-03-18', '2026-0388', '(주)태영건설c', '메디컬', 1, '5CL+12A+5로이', 304, 967, '103동', 16),        // 11 따로 등록된 번호 — 합치지 않음
    r('2026-08-31', ' 026-1955 ', '우미건설(주)e', '남원주', 1, '5CL+12A+5로이', 760, 1820, '3동', 20),          // 12
    r('2026-09-14', '2026-2452★', '(주)유광건설d', '오창', 1, '5CL+12A+5로이', 500, 600, '체육관', 1),          // 13 ★ 만 뗀다
    r('2026-11-06', 0, '제일건설(주)g', '검단', 1, '5CL+12A+5로이', 500, 600, '1동', 4),                        // 14 의뢰번호 0 → 넣지 않음
    r('2026-01-09', '26-0057', '미도사', 0, 1, 0, 620, 772, 0, 1),                                            // 15 품목명 0 → 넣지 않음
  ];
  const p = parseErpOrderList(rows);
  const order = (n: string) => p.orders.find(o => o.work_order_number === n)!;

  it('머리를 찾는다 — 품목명 · 순서 · 합계 : 수량 · 작업시작일 · 동', () => {
    expect(p.headerRow).toBe(1);
    expect(p.missingColumns).toEqual([]);
    expect(order('26-0001')).toMatchObject({ customer: '동양유리.샤시', site: '', request_date: '2026-01-02', delivery_date: null, erp_order_number: '' });
    expect(order('26-0001').items.map(i => [i.no, i.product_name, i.width_mm, i.height_mm, i.quantity, i.remark, i.shipped, i.remaining])).toEqual([
      [1, '5newGN+14단열(Ar.)+5DURA MAX', 812, 1602, 2, '', 0, 2],
      [2, '5ML+14단열(Ar.)+5CL', 812, 1602, 2, '', 0, 2],
    ]);
    // 비고 칸이 없으면 '동' 이 비고
    expect(order('26-0063').items.map(i => i.remark)).toEqual(['101동', '102동']);
  });

  it('피벗에서 겹친 같은 품목(거래처 이름 · 작업시작일만 다름)은 한 번만 — 수량이 두 배가 되지 않게', () => {
    expect(order('26-0063').items.map(i => [i.no, i.quantity])).toEqual([[1, 4], [2, 2]]);
    expect(order('26-0063')).toMatchObject({ quantity: 6, customer: '㈜엘엑스글라스', request_date: '2026-01-05' });
    expect(p.duplicates).toEqual([
      { row: 5, sameAs: 4, work_order_number: '26-0063', no: 1 },
      { row: 6, sameAs: 4, work_order_number: '26-0063', no: 1 },
    ]);
  });

  it('같은 의뢰번호 · 순서인데 규격 · 수량이 다르면 둘 다 넣고 알린다 — 다른 유리일 수 있다', () => {
    expect(order('26-0705').items.map(i => [i.no, i.width_mm, i.height_mm, i.quantity])).toEqual([[2, 985, 3085, 13], [2, 980, 3080, 21]]);
    // 의뢰일은 가장 이른 날
    expect(order('26-0705').request_date).toBe('2026-04-21');
    expect(p.conflicts).toEqual([{ work_order_number: '26-0705', no: 2, rows: [8, 9] }]);
  });

  it('의뢰번호는 적힌 그대로 — 2026-0388 · 026-1955 는 26- 과 따로 (띄어쓰기 · ★ 만 뗀다)', () => {
    expect(order('26-0388').quantity).toBe(24);
    expect(order('2026-0388')).toMatchObject({ quantity: 16, request_date: '2026-03-18' });
    expect(order('026-1955').items).toHaveLength(1);
    expect(order('2026-2452').items).toHaveLength(1);
    expect(p.unusualNumbers.sort()).toEqual(['026-1955', '2026-0388', '2026-2452']);
    expect(orderNumberOf(' 2026-2463★')).toBe('2026-2463');
    expect(orderNumberOf('.26-0570')).toBe('.26-0570');
    expect(orderNumberOf(0)).toBe('');
  });

  it('의뢰번호 · 품목명이 0 인 줄은 넣지 않는다 (MES 는 빈칸을 0 으로 내보낸다)', () => {
    expect(p.skipped).toEqual([{ row: 14, reason: '의뢰번호가 비어 있거나 0' }, { row: 15, reason: '26-0057 · 품명이 비어 있음' }]);
    expect(p.orders).toHaveLength(7);
    expect(p.itemCount).toBe(10);
  });

  it('비고 칸이 있으면 동이 아니라 비고를 쓴다', () => {
    const q = parseErpOrderList([
      ['의뢰번호', '순서', '품목명', '가로', '세로', '동', '비고', '수량'],
      ['26-0100', 1, '5CL+12A+5CL', 500, 600, '101동', '101동 1203호 거실', 2],
    ]);
    expect(q.orders[0].items[0].remark).toBe('101동 1203호 거실');
  });
});
