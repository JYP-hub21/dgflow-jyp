import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { checkRead, checkProblems, visualReadToMatrix, visualReadToXlsx, type VisualRead } from '@/lib/erp/visual-order';
import { scanOrderSheet } from '@/lib/parser/order-scan';
import { previewKind } from '@/lib/purchase-order/preview';

const item = (location: string, product: string, width: number, height: number, quantity: number, remark = '', unsure = '') =>
  ({ kind: 'item' as const, location, product, thickness: '22T', width, height, quantity, remark, unsure });
const sub = (product: string, quantity: number) =>
  ({ kind: 'subtotal' as const, location: '', product, thickness: '', width: null, height: null, quantity, remark: '', unsure: '' });

const read: VisualRead = {
  readable: true, title: '성남금토 긴급 유리 발주서', notes: ['※ 발주서 별 포장 요망'],
  rows: [
    item('9동 3호', '22T 5CL+12Ar+5로이', 1423, 1776, 2, '거실'),
    item('', '', 774, 1776, 4, '거실 小'),
    sub('계', 6),
    item('6동 1호', '22T 5CL+12Ar+5로이', 763, 955, 4, '침1', '수량 4 인지 9 인지 번짐'),
    sub('계', 4),
  ],
  printed_total: 10, cautions: [],
};

describe('사진 · PDF 발주서 판독 (DG 프리즘)', () => {
  it('문서가 적은 소계 · 총계와 옮겨 적은 수량을 대조한다', () => {
    const c = checkRead(read);
    expect(c.items).toBe(3);
    expect(c.quantity).toBe(10);
    expect(c.totalOk).toBe(true);
    expect(c.subtotalMismatches).toEqual([]);
    expect(c.unsure).toEqual([3]);
    const wrong = { ...read, rows: read.rows.map((r, i) => (i === 1 ? { ...r, quantity: 3 } : r)) };
    const w = checkRead(wrong);
    expect(w.totalOk).toBe(false);
    expect(w.subtotalMismatches).toEqual([{ index: 2, printed: 6, sum: 5 }]);
    expect(checkProblems(w, wrong).length).toBe(2);
    expect(checkRead({ rows: read.rows, printed_total: null }).totalOk).toBeNull();
  });

  it('옮겨 적은 표를 회사 발주서 모양 엑셀로 만들면 기존 변환기가 그대로 읽고 검산한다', () => {
    const m = visualReadToMatrix(read);
    expect(m.some(r => r[0] === '※ 발주서 별 포장 요망')).toBe(true);
    const wb = XLSX.read(visualReadToXlsx(read), { type: 'array' });
    const scan = scanOrderSheet(wb.Sheets[wb.SheetNames[0]]);
    const items = scan.rows.filter(r => r.kind === 'item');
    expect(items.length).toBe(3);
    expect(items.reduce((n, r) => n + (r.quantity ?? 0), 0)).toBe(10);
    // 병합돼 빈 품명은 위 행을 이어받는다
    expect(items[1].product_name).toContain('5CL+12Ar+5로이');
    // 두께 칸을 엑셀 발주서처럼 읽는다
    expect(scan.columns.thickness).not.toBeNull();
    expect(scan.declared_total).toBe(10);
    expect(scan.actual_total).toBe(10);
  });

  it('파일 이름 · 형식으로 바로 보기 방식을 고른다', () => {
    expect(previewKind('발주서.xlsx')).toBe('excel');
    expect(previewKind('사진.JPG')).toBe('image');
    expect(previewKind('스캔', 'application/pdf')).toBe('pdf');
    expect(previewKind('IMG_0001.HEIC', 'image/heic')).toBe('other');
  });
});
