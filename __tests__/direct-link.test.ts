import { describe, expect, it } from 'vitest';
import { autoPickPo, isManualPackage, MANUAL_SHEET, siteScore } from '@/lib/purchase-order/manual';
import { deriveStage } from '@/lib/purchase-order/stage';

describe('작업의뢰서 바로 잇기 — 우리 ERP 변환기를 안 써도', () => {
  it('바로 이은 포장도 단계 계산에 똑같이 센다 (변환기 없이 생산 · 완료까지)', () => {
    expect(deriveStage('checked', [])).toBe('checked');
    expect(deriveStage('checked', [{ work_order_id: 'w1', total: 10, produced: 3 }])).toBe('producing');
    expect(deriveStage('checked', [{ work_order_id: 'w1', total: 10, produced: 10 }])).toBe('done');
    expect(isManualPackage({ sheet_name: MANUAL_SHEET })).toBe(true);
    expect(isManualPackage({ sheet_name: '1차' })).toBe(false);
  });

  it('후보 순서용 닮은 정도 — 꼬리말 · 띄어쓰기 · (주) 를 떼고 비교', () => {
    expect(siteScore('성남금토 A-4BL 아파트', '성남금토A-4BL 아파트 신축공사')).toBe(1);
    expect(siteScore('(주)대진글라스', '대진글라스')).toBe(1);
    expect(siteScore('성남금토 A-4BL 아파트', '대우건설_산성역헤리스톤3BL현장')).toBeLessThan(0.5);
    expect(siteScore('', '아무 현장')).toBe(0);
    expect(siteScore(null, null)).toBe(0);
  });
  it('현장명이 같은 발주 건이 딱 하나일 때만 저절로 고른다', () => {
    const po = (id: string, site: string | null, customer: string | null = null) => ({ id, site_name: site, customer_name: customer });
    const list = [po('a', '세종6-3생활권 M3BL 공공지원민간임대주택'), po('b', '용인 FAB 1기 지원시설'), po('c', '성남금토 A-4BL 아파트')];
    // 같은 현장 하나 → 고른다
    expect(autoPickPo(list, '세종6-3생활권 M3BL 공공지원민간임대주택현장')).toBe('a');
    // 닮은 것이 없으면 고르지 않는다
    expect(autoPickPo(list, '부산 메디컬카운티 지역주택조합사업현장')).toBeNull();
    // 같은 현장 발주 건이 둘(차수별)이면 애매하니 고르지 않는다
    expect(autoPickPo([...list, po('d', '세종 6-3생활권 M3BL 공공지원민간임대주택 2차')], '세종6-3생활권 M3BL 공공지원민간임대주택현장')).toBeNull();
    // 입력 중인 짧은 글자로는 고르지 않는다
    expect(autoPickPo(list, '세종')).toBeNull();
    expect(autoPickPo(list, '')).toBeNull();
    // 거래처만 같은 것은 고르지 않는다
    expect(autoPickPo([po('x', '다른 현장 이름입니다', '우미건설'), po('y', null, '우미건설')], '세종 어딘가 현장', '우미건설(주)')).toBeNull();
  });
});
