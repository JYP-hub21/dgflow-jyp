import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { toIsoDate } from '@/lib/work-order/erp-list';

/**
 * 엑셀 읽기 패키지(SheetJS)는 npm 이 아니라 공식 배포처(cdn.sheetjs.com)에서 받는다.
 * npm audit 은 이렇게 받은 패키지를 검사하지 않으므로, 취약점이 고쳐진 판인지 여기서 지킨다.
 *  - CVE-2023-30533 은 0.19.3, CVE-2024-22363 은 0.20.2 에서 고쳐졌다.
 */
describe('엑셀 읽기 패키지 판', () => {
  it('취약점이 고쳐진 0.20.2 이상이다', () => {
    const [major, minor, patch] = XLSX.version.split('.').map(Number);
    expect(major * 1_000_000 + minor * 1_000 + patch).toBeGreaterThanOrEqual(20_002);
  });

  it('날짜 칸을 하루 앞뒤로 밀지 않고 읽는다', () => {
    const ws: XLSX.WorkSheet = { '!ref': 'A1:A2' };
    // 46024 = 2026-01-02. 0시 · 오전 9시 36분
    [46024, 46024.4].forEach((v, i) => { ws[`A${i + 1}`] = { t: 'n', v, z: 'yyyy-mm-dd hh:mm' }; });
    const file = XLSX.write({ SheetNames: ['S'], Sheets: { S: ws } }, { type: 'array', bookType: 'xlsx' });
    const read = XLSX.read(file, { type: 'array', cellDates: true }).Sheets.S;
    const rows = XLSX.utils.sheet_to_json<unknown[]>(read, { header: 1, raw: true });
    expect(rows.map(r => toIsoDate(r[0]))).toEqual(['2026-01-02', '2026-01-02']);
  });
});
