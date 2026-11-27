import * as XLSX from 'xlsx';

/**
 * 사진 · PDF 발주서를 DG 프리즘이 읽은 결과 (2026-11-27 회의 "엑셀 말고도 다양한 양식으로 올리고, 다운로드 없이 시스템에서").
 *
 * AI 는 **표를 옮겨 적기만** 한다 — 계산 · 추측은 하지 않는다. 옮겨 적은 표는 회사 발주서와 같은 머리글
 * (`위치 | 제품명 | 두께 | 가로 | 세로 | 수량 | 비고`)의 엑셀로 만들어 기존 변환기에 그대로 넣는다. 그래서 검산 · 포장 · 규격정리 ·
 * DG 프리즘 포장이 엑셀 발주서와 똑같이 돈다. 숫자 하나만 틀려도 유리를 잘못 자르므로, 문서에 적힌 소계 · 총계와
 * 옮겨 적은 수량을 대조하고 사람이 확인한 뒤에만 변환한다.
 */

export type VisualRowKind = 'item' | 'subtotal';

export interface VisualRow {
  kind: VisualRowKind;
  location: string;
  product: string;
  /** 두께 칸 (예: 22T) — 엑셀 발주서처럼 따로 둔다 */
  thickness: string;
  width: number | null;
  height: number | null;
  quantity: number | null;
  remark: string;
  /** 읽기 애매했던 점 — 확실하면 빈 글자 */
  unsure: string;
}

export interface VisualRead {
  /** 발주서 표가 맞고 읽을 수 있었나 */
  readable: boolean;
  /** 문서 머리 — 제목 · 거래처 · 현장 · 날짜를 한 줄로 */
  title: string;
  /** 표 밖 지시문(포장 · 납기 · 동 순서 등) 그대로 */
  notes: string[];
  rows: VisualRow[];
  /** 문서에 적힌 총수량 (없으면 null) */
  printed_total: number | null;
  cautions: string[];
}

export interface ReadCheck {
  items: number;
  quantity: number;
  /** 총계가 적혀 있고 옮겨 적은 수량 합과 같으면 true, 다르면 false, 적혀 있지 않으면 null */
  totalOk: boolean | null;
  /** 소계 행마다 — 앞 소계 다음부터 이 소계까지 품목 수량 합과 다른 것 */
  subtotalMismatches: { index: number; printed: number; sum: number }[];
  /** 가로 · 세로 · 수량이 빈 품목 행, 애매하다고 한 행 */
  incomplete: number[];
  unsure: number[];
}

const isNum = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n);

/** 옮겨 적은 표가 문서 스스로 적은 합계와 맞는지 */
export function checkRead(read: Pick<VisualRead, 'rows' | 'printed_total'>): ReadCheck {
  let quantity = 0;
  let items = 0;
  let since = 0;
  const subtotalMismatches: ReadCheck['subtotalMismatches'] = [];
  const incomplete: number[] = [];
  const unsure: number[] = [];
  read.rows.forEach((r, i) => {
    if (r.unsure.trim()) unsure.push(i);
    if (r.kind === 'subtotal') {
      if (isNum(r.quantity) && r.quantity !== since) subtotalMismatches.push({ index: i, printed: r.quantity, sum: since });
      since = 0;
      return;
    }
    items++;
    if (!isNum(r.width) || !isNum(r.height) || !isNum(r.quantity)) incomplete.push(i);
    const q = isNum(r.quantity) ? r.quantity : 0;
    quantity += q;
    since += q;
  });
  const totalOk = isNum(read.printed_total) ? read.printed_total === quantity : null;
  return { items, quantity, totalOk, subtotalMismatches, incomplete, unsure };
}

/** 다시 물을 때 AI 에게 줄 문장 — 대조가 틀린 곳만 */
export function checkProblems(check: ReadCheck, read: Pick<VisualRead, 'printed_total'>): string[] {
  const out: string[] = [];
  if (check.totalOk === false) out.push(`문서 총계는 ${read.printed_total} 인데 옮겨 적은 품목 수량 합은 ${check.quantity} 입니다.`);
  for (const m of check.subtotalMismatches) out.push(`rows[${m.index}] 소계는 ${m.printed} 인데 그 앞 품목 수량 합은 ${m.sum} 입니다.`);
  if (check.incomplete.length > 0) out.push(`가로 · 세로 · 수량 중 빈 칸이 있는 품목 행: rows[${check.incomplete.join(', ')}]`);
  return out;
}

/**
 * 옮겨 적은 표 → 회사 발주서 모양 엑셀 (기존 변환기가 그대로 읽는다).
 * 맨 위에 머리 · 지시문(포장 지시문을 변환기가 읽는다), 그 아래 머리글 한 줄, 품목, 소계, 맨 아래 총계(적혀 있을 때만 — 검산 기준).
 * 소계: 글자에 '합계' 가 있으면 품명 칸에 적어 '포장 끝' 으로, 아니면 가로 칸에 '계' 로 적어 덩어리 소계로 읽게 한다.
 */
export function visualReadToMatrix(read: VisualRead): (string | number)[][] {
  const m: (string | number)[][] = [];
  if (read.title.trim()) m.push([read.title.trim()]);
  for (const n of read.notes) if (n.trim()) m.push([n.trim()]);
  m.push([]);
  m.push(['위치', '제품명', '두께', '가로', '세로', '수량', '비고']);
  for (const r of read.rows) {
    if (r.kind === 'subtotal') {
      const label = r.product.trim() || r.location.trim();
      m.push(/합계/.test(label)
        ? ['', label, '', '', '', isNum(r.quantity) ? r.quantity : '', '']
        : ['', '', '', '계', '', isNum(r.quantity) ? r.quantity : '', '']);
      continue;
    }
    m.push([
      r.location.trim(), r.product.trim(), (r.thickness ?? '').trim(),
      isNum(r.width) ? r.width : '', isNum(r.height) ? r.height : '', isNum(r.quantity) ? r.quantity : '',
      r.remark.trim(),
    ]);
  }
  if (isNum(read.printed_total)) m.push(['', '총계', '', '', '', read.printed_total, '']);
  return m;
}

export function visualReadToXlsx(read: VisualRead, sheetName = '발주서'): ArrayBuffer {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(visualReadToMatrix(read)), sheetName.slice(0, 31));
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
}

/** 변환기에 넣을 파일 이름 — 원본 이름 + (DG 프리즘 판독) */
export function visualFileName(original: string): string {
  return `${original.replace(/\.[^.]+$/, '')} (DG 프리즘 판독).xlsx`;
}
