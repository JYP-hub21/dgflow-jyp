import { describe, expect, it } from 'vitest';
import { linkWorkOrderToPo } from '@/app/(authenticated)/work-orders/receive/po-link';

/**
 * 작업의뢰서 등록 — 고른 발주서에 붙이기 (2026-12-22).
 * 사고: 같은 의뢰번호가 이미 있으면(계획 파일로 먼저 들어온 경우가 지금 전부) 수정으로 넘어가고, 화면에서 고른 발주서 연결은 경고만 뜨고 버려졌다.
 * 이제 새로 등록할 때와 수정으로 넘어갔을 때 모두 이 함수로 그 의뢰서 id 를 발주서에 붙인다.
 */
type Call = { url: string; body: unknown };
const fake = (status: number, json: unknown) => {
  const calls: Call[] = [];
  const fetcher = async (url: string, init?: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init?.body ?? 'null')) });
    return { ok: status >= 200 && status < 300, status, json: async () => json };
  };
  return { calls, fetcher };
};

describe('고른 발주서에 붙이기', () => {
  it('이미 있던 의뢰서도 그 id 로 발주서에 붙인다 (direct-link)', async () => {
    const { calls, fetcher } = fake(200, { success: true, mode: 'manual' });
    const n = await linkWorkOrderToPo({ poId: 'po-1', workOrderId: 'wo-old', workOrderNumber: '26-3432' }, fetcher);
    expect(calls).toEqual([{ url: '/api/purchase-orders/po-1/direct-link', body: { work_order_id: 'wo-old' } }]);
    expect(n).toEqual({ kind: 'success', text: '선택한 발주서에 연결했습니다.' });
  });

  it('규격이 맞는 포장에 붙었으면 그 포장 이름과 대조 결과, 가장 가까운 포장이면 경고', async () => {
    const ok = await linkWorkOrderToPo({ poId: 'po-1', workOrderId: 'w', workOrderNumber: '26-1' },
      fake(200, { success: true, mode: 'package', label: '1차', summary: '규격 · 수량 일치', ok: true }).fetcher);
    expect(ok).toEqual({ kind: 'success', text: '발주서 1차에 연결했습니다 — 규격 · 수량 일치' });
    const near = await linkWorkOrderToPo({ poId: 'po-1', workOrderId: 'w', workOrderNumber: '26-1' },
      fake(200, { success: true, mode: 'package', label: '2차', summary: '2개 규격 다름', ok: false }).fetcher);
    expect(near.kind).toBe('warning');
    expect(near.text).toContain('ERP 엑셀과 다릅니다');
  });

  it('이미 다른 발주서에 붙은 의뢰서(409)는 쉬운 말로 — 연결하지 않았다고', async () => {
    const n = await linkWorkOrderToPo({ poId: 'po-1', workOrderId: 'w', workOrderNumber: '26-3432' },
      fake(409, { error: '작업의뢰서 26-3432 는 이미 다른 발주 건(작업의뢰서 26-3432)에 연결되어 있습니다.', same_po: false }).fetcher);
    expect(n.kind).toBe('error');
    expect(n.text).toContain('이미 다른 발주서에 연결되어 있어');
    expect(n.text).toContain('26-3432');
  });

  it('이미 이 발주서에 붙어 있으면(409, same_po) 할 일이 없다고만', async () => {
    const n = await linkWorkOrderToPo({ poId: 'po-1', workOrderId: 'w', workOrderNumber: '26-3432' },
      fake(409, { error: '…', same_po: true }).fetcher);
    expect(n).toEqual({ kind: 'info', text: '작업의뢰서 26-3432는 이미 이 발주서에 연결되어 있습니다.' });
  });

  it('발주 건의 포장에서 왔으면 그 포장에 (link)', async () => {
    const { calls, fetcher } = fake(200, { data: { check: { ok: true }, summary: '일치' } });
    const n = await linkWorkOrderToPo({
      poId: 'po-1', workOrderId: 'w', workOrderNumber: '26-1', pkg: { id: 'pkg-9', label: '101동', intakeNumber: 'P261222-01' },
    }, fetcher);
    expect(calls).toEqual([{ url: '/api/purchase-orders/link', body: { package_id: 'pkg-9', work_order_id: 'w' } }]);
    expect(n).toEqual({ kind: 'success', text: 'P261222-01 · 101동 에 연결 — 일치' });
  });

  it('서버 오류 · 네트워크 오류는 오류로 알린다', async () => {
    const e = await linkWorkOrderToPo({ poId: 'po-1', workOrderId: 'w', workOrderNumber: '26-1' }, fake(400, { error: '취소된 발주 건입니다.' }).fetcher);
    expect(e).toEqual({ kind: 'error', text: '취소된 발주 건입니다.' });
    const down = await linkWorkOrderToPo({ poId: 'po-1', workOrderId: 'w', workOrderNumber: '26-1' }, async () => { throw new Error('offline'); });
    expect(down).toEqual({ kind: 'error', text: '발주서에 연결하지 못했습니다.' });
  });
});
