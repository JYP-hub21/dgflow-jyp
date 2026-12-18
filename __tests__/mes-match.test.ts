import { describe, expect, it } from 'vitest';
import { fullerRemark, matchMesItems, type PlanItemRef } from '@/lib/production/mes-orders';

/**
 * MES 품목 → 작업의뢰서 품목 짝짓기 (2026-12-14 김태윤 이사님 "계획과 실적이 2중으로 잡힌다").
 * 운영에서 MES 번호와 ERP 번호가 다른 의뢰서 25건에서 번호로 붙여 생산 1,547장이 다른 유리에 붙었다.
 */
const plan = (id: string, item_no: number, product_name: string, width_mm: number, height_mm: number, remark: string | null = null): PlanItemRef =>
  ({ id, item_no, product_name, width_mm, height_mm, remark });
const mes = (no: number, product_name: string, width_mm: number, height_mm: number, remark: string | null = null) =>
  ({ no, product_name, width_mm, height_mm, remark });

describe('MES 품목은 번호가 아니라 가로 · 세로로 붙인다 (matchMesItems)', () => {
  it('MES 번호와 ERP 번호가 달라도 같은 규격 품목에 붙는다', () => {
    const p = [plan('a', 1, '5CL+12A+5로이', 1434, 1895), plan('b', 2, '5CL+12A+5로이', 778, 1895), plan('c', 3, '5CL+12A+5로이', 621, 1395)];
    // MES 는 순서가 다르다 — NO 1 이 ERP 3번 유리
    const r = matchMesItems(p, [mes(1, '22T 5CL+12A+5로이', 621, 1395), mes(2, '22T 5CL+12A+5로이', 1434, 1895), mes(3, '22T 5CL+12A+5로이', 778, 1895)]);
    expect(r.match.get(1)?.id).toBe('c');
    expect(r.match.get(2)?.id).toBe('a');
    expect(r.match.get(3)?.id).toBe('b');
    expect(r.unmatched).toEqual([]);
  });

  it('규격이 맞는 품목이 없으면 번호가 같아도 붙이지 않는다', () => {
    const r = matchMesItems([plan('a', 1, '5CL+12A+5CL', 1000, 2000)], [mes(1, '5CL+12A+5CL', 900, 2000)]);
    expect(r.match.size).toBe(0);
    expect(r.unmatched).toEqual([1]);
  });

  it('같은 규격이 여럿이면 비고(동 · 호)가 같은 품목으로', () => {
    const p = [
      plan('n4', 1, '5newGN+12A+5로이', 1434, 1895, '75B 4동'),
      plan('c4', 8, '5CL+12A+5로이', 1434, 1895, '75B 4동'),
      plan('n5', 14, '5newGN+12A+5로이', 1434, 1895, '75A,C 5동'),
      plan('c5', 23, '5CL+12A+5로이', 1434, 1895, '75A,C 5동'),
    ];
    const r = matchMesItems(p, [
      mes(3, '22T 5CL+12A+5로이', 1434, 1895, '75A,C 5동'),
      mes(5, '22T 5newGN+12A+5로이', 1434, 1895, '75B 4동'),
      mes(9, '22T 5CL+12A+5로이', 1434, 1895, '75B 4동'),
      mes(11, '22T 5newGN+12A+5로이', 1434, 1895, '75A,C 5동'),
    ]);
    expect(r.match.get(3)?.id).toBe('c5');
    expect(r.match.get(5)?.id).toBe('n4');
    expect(r.match.get(9)?.id).toBe('c4');
    expect(r.match.get(11)?.id).toBe('n5');
  });

  it('비고가 없으면 품명으로 가린다 — 앞 두께 · 띄어쓰기 · 대소문자는 보지 않는다', () => {
    const p = [plan('gn', 1, '5newGN+12Ar.+5DURA MAX', 893, 1927), plan('cl', 2, '5CL+12Ar.+5dura max', 893, 1927)];
    const r = matchMesItems(p, [mes(7, '22T 5CL+12Ar.+5DURAMAX', 893, 1927), mes(8, '22T 5newGN+12Ar.+5dura max', 893, 1927)]);
    expect(r.match.get(7)?.id).toBe('cl');
    expect(r.match.get(8)?.id).toBe('gn');
  });

  it('모든 것이 같으면 번호가 같은 품목, 그다음 한 품목에 하나씩', () => {
    const p = [plan('x', 1, 'A', 500, 500), plan('y', 2, 'A', 500, 500)];
    const r = matchMesItems(p, [mes(2, 'A', 500, 500), mes(1, 'A', 500, 500)]);
    expect(r.match.get(1)?.id).toBe('x');
    expect(r.match.get(2)?.id).toBe('y');
  });

  it('같은 규격 품목보다 MES 품목이 많으면 가장 가까운 품목에 같이 붙인다(수량은 붙일 때 의뢰 수량까지)', () => {
    const r = matchMesItems([plan('x', 1, 'A', 500, 500)], [mes(1, 'A', 500, 500), mes(2, 'A', 500, 500)]);
    expect(r.match.get(1)?.id).toBe('x');
    expect(r.match.get(2)?.id).toBe('x');
    expect(r.unmatched).toEqual([]);
  });

  it('가로 · 세로가 바뀐 것은 맞는 것이 없을 때만', () => {
    const p = [plan('turned', 1, 'A', 1200, 800), plan('same', 2, 'A', 800, 1200)];
    expect(matchMesItems(p, [mes(1, 'A', 800, 1200)]).match.get(1)?.id).toBe('same');
    expect(matchMesItems([plan('turned', 1, 'A', 1200, 800)], [mes(1, 'A', 800, 1200)]).match.get(1)?.id).toBe('turned');
  });
});

describe('잘린 계획 비고 → 실적의 전체 비고 (fullerRemark, 2026-12-18 이사님 "계획 비고는 일부만 잘려 있다")', () => {
  it('계획 비고가 실적 비고의 앞부분이면 실적 비고', () => {
    expect(fullerRemark('104동', '104동 804호 거실SL-內 (시공후 파손)')).toBe('104동 804호 거실SL-內 (시공후 파손)');
    expect(fullerRemark('303호침실1 (외', '303호침실1 (외부창)')).toBe('303호침실1 (외부창)');
  });
  it("MES 동 칸은 끝에 '동' 을 붙여 둔 것도 있다 — 떼고 앞부분이면 실적 비고", () => {
    expect(fullerRemark('샘플세대 84A타입동', '샘플세대 84A타입 8동 202호,203호안방분합')).toBe('샘플세대 84A타입 8동 202호,203호안방분합');
  });
  it('넓히기만 한다 — 비었거나 · 같거나 · 다르거나 · 실적이 더 짧으면 그대로', () => {
    expect(fullerRemark('', '104동 804호')).toBeNull();
    expect(fullerRemark('104동', '')).toBeNull();
    expect(fullerRemark('104동 804호', '104동 804호')).toBeNull();
    expect(fullerRemark('105동', '104동 804호')).toBeNull();
    expect(fullerRemark('104동 804호 거실', '104동')).toBeNull();
    expect(fullerRemark('동', '동측 창')).toBe('동측 창');
  });
  it('잘린 비고로도 같은 규격 품목 가운데 맞는 것을 고른다', () => {
    const p = [plan('a', 1, '5CL+12A+5로이', 1000, 2000, '101동'), plan('b', 2, '5CL+12A+5로이', 1000, 2000, '102동')];
    const r = matchMesItems(p, [mes(1, '22T 5CL+12A+5로이', 1000, 2000, '102동 1203호 거실'), mes(2, '22T 5CL+12A+5로이', 1000, 2000, '101동 803호 거실')]);
    expect(r.match.get(1)?.id).toBe('b');
    expect(r.match.get(2)?.id).toBe('a');
  });
});
