/**
 * ERP 작업의뢰서 목록 엑셀 읽기 — 지난 작업의뢰서를 한꺼번에 가져올 때.
 *
 * 회사가 ERP 에서 뽑아 준 "20260911 AX 업로드.xlsx" 꼴: 한 줄 = 작업의뢰서 품목 하나.
 *   주문번호 · 주문일자 · 납품일자 · 거래처 · 현장명 · 구분 · 품명 · 두께 · 가로규격 · 세로규격 ·
 *   주문수량 · 출고수량 · 잔여수량 · 면적 · 미출고액 · 비고 · ID · 의뢰번호 · NO
 * 의뢰서 한 장씩 올리는 길(엑셀 + PDF)과 달리 이 파일 하나에 머리글(거래처 · 현장 · 날짜)까지 다 있어 PDF 가 필요 없다.
 *
 * 칸은 순서가 아니라 머리 이름으로 찾는다 (ERP 가 칸 순서를 바꿔도 읽히게).
 * 확실하지 않은 줄(의뢰번호 · 품명 · 규격 · 수량이 비거나 숫자가 아님)은 넣지 않고 따로 알린다 — 추측으로 채우지 않는다.
 *
 * MES 생산계획 엑셀(2026-12-18 김태윤 이사님 "계획 엑셀로 계획을 시스템에 올릴 수 있는지")도 같은 길로 읽는다.
 *   작업시작일 · 의뢰번호 · 거래처 · 현장 · 순서 · 품목명 · 가로 · 세로 · 동 · 합계 : 수량 · 합계 : 평수 · 분류 · YY · MM
 *  - 품목명 = 품명, 순서 = NO, 합계 : 수량 = 수량, 작업시작일 = 의뢰일, 동 = 비고(비고 칸이 없을 때만 — MES 가 비고를 잘라 둔 칸이다).
 *  - MES 는 빈칸을 0 으로 내보낸다 — 거래처 · 현장 · 비고 · 품명이 0 이면 빈칸으로 본다.
 *  - 피벗이라 같은 품목이 거래처 이름 · 작업시작일만 다르게 두 줄 나온다 — 한 번만 넣는다(duplicates). 두 번 넣으면 수량이 두 배가 된다.
 *    같은 의뢰번호 · 순서인데 품명 · 규격 · 수량이 다른 줄은 다른 유리일 수 있어 둘 다 넣고 알린다(conflicts).
 *  - 의뢰번호는 적힌 그대로 쓴다(띄어쓰기 · ★ 만 뗀다). '26-0388' · '2026-0388' · '026-0388' 은 MES 에 따로 등록된 것이다 —
 *    같은 거래처 · 현장이 대부분이지만 등록일 · 규격 · 수량이 다르고, 실적 파일도 그 꼴 그대로 붙어 있다(2026 파일 대조, lib/production/mes.ts mesOrderKey).
 *    '26-' 꼴로 합치면 같은 순서에 다른 유리가 겹친다.
 */
import { expectedArea } from './verify';

export interface ErpListItem {
  /** 의뢰서 안 순번 (NO) */
  no: number;
  /** 시스템 품명 — 두께를 앞에 붙인 ERP 꼴 "24T 5SKN154IIh/s+14단열(Ar.)+5CL" */
  product_name: string;
  width_mm: number;
  height_mm: number;
  quantity: number;
  /** 출고수량 */
  shipped: number;
  /** 잔여수량 (칸이 없으면 수량 - 출고) */
  remaining: number;
  remark: string;
  /** ㎡ — ERP 규칙(장당 최소 0.28㎡)으로 계산. 파일의 면적 칸은 재(才) 정수라 쓰지 않는다 */
  area_m2: number;
}

export interface ErpListOrder {
  work_order_number: string;
  /** ERP 주문번호 (260102-01 꼴) — 메모로 남긴다 */
  erp_order_number: string;
  customer: string;
  site: string;
  request_date: string | null;
  delivery_date: string | null;
  items: ErpListItem[];
  quantity: number;
  shipped: number;
  remaining: number;
}

export interface ErpListParse {
  orders: ErpListOrder[];
  /** 읽은 품목 줄 수 (넣을 수 있는 것) */
  itemCount: number;
  /** 넣지 않은 줄 — 엑셀 줄 번호(1부터)와 까닭 */
  skipped: { row: number; reason: string }[];
  /** 앞 줄과 같은 품목이라 한 번만 넣은 줄 — 피벗에서 거래처 이름 · 작업시작일만 다르게 겹친 것 */
  duplicates: { row: number; sameAs: number; work_order_number: string; no: number }[];
  /** 같은 의뢰번호 · 순서인데 품명 · 규격 · 수량 · 비고가 다른 줄 — 다른 유리일 수 있어 둘 다 넣었다 (엑셀 줄 번호들) */
  conflicts: { work_order_number: string; no: number; rows: number[] }[];
  /** "26-0001" 꼴이 아닌 의뢰번호 — 2026-0388 · 026-1955 · 26-2808~2821 처럼 적힌 그대로 따로 넣는다 */
  unusualNumbers: string[];
  /** 머리 줄 번호(1부터). 못 찾으면 0 */
  headerRow: number;
  /** 못 찾은 필수 칸 */
  missingColumns: string[];
}

/** 칸 머리 이름 후보 — 띄어쓰기는 무시하고 비교한다. 앞의 이름이 먼저(둘 다 있으면 앞의 칸) */
const HEADERS = {
  work_order_number: ['의뢰번호'],
  erp_order_number: ['주문번호'],
  request_date: ['주문일자', '의뢰일자', '작업시작일'],
  delivery_date: ['납품일자', '납기일자', '납기'],
  customer: ['거래처', '업체명'],
  site: ['현장명', '현장'],
  product: ['품명', '품목명'],
  thickness: ['두께'],
  width: ['가로규격', '가로'],
  height: ['세로규격', '세로'],
  quantity: ['주문수량', '수량', '합계 : 수량'],
  shipped: ['출고수량'],
  remaining: ['잔여수량'],
  remark: ['비고'],
  /** MES 생산계획의 '동' — 잘린 비고. 비고 칸이 없을 때만 쓴다 */
  remark_cut: ['동'],
  no: ['NO', 'No', '순번', '순서'],
} as const;
type Col = keyof typeof HEADERS;
const REQUIRED: Col[] = ['work_order_number', 'product', 'width', 'height', 'quantity'];
const LABEL: Record<Col, string> = {
  work_order_number: '의뢰번호', erp_order_number: '주문번호', request_date: '주문일자', delivery_date: '납품일자',
  customer: '거래처', site: '현장명', product: '품명', thickness: '두께', width: '가로규격', height: '세로규격',
  quantity: '주문수량', shipped: '출고수량', remaining: '잔여수량', remark: '비고', remark_cut: '동', no: 'NO',
};

const norm = (v: unknown) => String(v ?? '').replace(/\s/g, '');
const text = (v: unknown) => String(v ?? '').trim();
/** 글자 칸 — MES 엑셀은 빈칸을 0 으로 내보낸다(거래처 · 현장 · 동 · 품목명). 0 이면 빈칸 */
const cell = (v: unknown) => (v === 0 || text(v) === '0' ? '' : text(v));

/**
 * 의뢰번호 칸 → 시스템 의뢰번호. 적힌 그대로 쓰되 띄어쓰기 · ★ 만 뗀다. 비었거나 0 이면 빈 글자.
 * '2026-0388' 을 '26-0388' 로 바꾸지 않는다 — MES 에 따로 등록된 번호다(파일 머리 설명).
 */
export function orderNumberOf(v: unknown): string {
  const s = String(v ?? '').replace(/[\s★☆]/g, '');
  return s === '0' ? '' : s;
}

/** 늘 쓰는 의뢰번호 꼴 "26-0001" */
const USUAL_NUMBER = /^\d{2}-\d{4}$/;

/** 같은 품목인지 볼 때 쓰는 내용 — 거래처 · 현장 · 날짜는 보지 않는다(피벗에서 그것만 다르게 겹친다) */
const itemKey = (it: Pick<ErpListItem, 'product_name' | 'width_mm' | 'height_mm' | 'quantity' | 'remark'>) =>
  [it.product_name, it.width_mm, it.height_mm, it.quantity, it.remark.replace(/\s/g, '')].join('|');

/** "1,326 " · 1326 · "" → 숫자 (없거나 숫자가 아니면 null) */
export function toNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = String(v ?? '').replace(/[,\s]/g, '');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** 날짜 칸 → 'YYYY-MM-DD'. Date · 엑셀 일련번호 · "2026-01-02" · "2026.1.2" · "1/2/26"(월/일/연) */
export function toIsoDate(v: unknown): string | null {
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    // 시간대에 흔들리지 않게 12시간을 더해 날짜만 읽는다
    return new Date(v.getTime() + 12 * 3600_000).toISOString().slice(0, 10);
  }
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    return new Date(Date.UTC(1899, 11, 30) + v * 86_400_000).toISOString().slice(0, 10);
  }
  const s = text(v);
  let m = s.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (m) {
    const y = m[3].length === 2 ? `20${m[3]}` : m[3];
    return `${y}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  }
  return null;
}

/** 품명 + 두께 → "24T 품명". 품명이 이미 "24T " 로 시작하면 그대로 */
export function productNameOf(product: string, thickness: number | null): string {
  if (/^\d+(\.\d+)?\s*T\s/i.test(product) || thickness == null || thickness <= 0) return product;
  return `${thickness}T ${product}`;
}

export function parseErpOrderList(rows: unknown[][]): ErpListParse {
  const empty = { orders: [], itemCount: 0, skipped: [], duplicates: [], conflicts: [], unusualNumbers: [] };
  // 머리 줄 — 위 20줄 안에서 의뢰번호 · 품명(MES 생산계획은 품목명)이 함께 있는 줄
  const productNames = HEADERS.product.map(norm);
  let headerIndex = -1;
  for (let i = 0; i < Math.min(rows.length, 20); i++) {
    const cells = (rows[i] ?? []).map(norm);
    if (cells.includes('의뢰번호') && cells.some(c => productNames.includes(c))) { headerIndex = i; break; }
  }
  if (headerIndex < 0) {
    return { ...empty, headerRow: 0, missingColumns: REQUIRED.map(c => LABEL[c]) };
  }

  const header = (rows[headerIndex] ?? []).map(norm);
  const col = {} as Record<Col, number>;
  for (const key of Object.keys(HEADERS) as Col[]) {
    // 후보 이름 순서대로 — '주문일자' 와 '작업시작일' 이 다 있으면 주문일자
    col[key] = -1;
    for (const name of HEADERS[key] as readonly string[]) {
      const at = header.indexOf(norm(name));
      if (at >= 0) { col[key] = at; break; }
    }
  }
  const missingColumns = REQUIRED.filter(c => col[c] < 0).map(c => LABEL[c]);
  if (missingColumns.length > 0) {
    return { ...empty, headerRow: headerIndex + 1, missingColumns };
  }
  // 비고 칸이 없으면 '동'(MES 가 잘라 둔 비고)을 비고로
  const remarkCol: Col = col.remark >= 0 ? 'remark' : 'remark_cut';

  const get = (row: unknown[], key: Col) => (col[key] >= 0 ? row[col[key]] : undefined);
  const orders = new Map<string, ErpListOrder & { seq: number[] }>();
  const skipped: ErpListParse['skipped'] = [];
  const duplicates: ErpListParse['duplicates'] = [];
  /** 의뢰번호 | NO → 넣은 품목들 (엑셀 줄 번호 · 내용) */
  const seen = new Map<string, { row: number; key: string }[]>();
  let itemCount = 0;

  for (let i = headerIndex + 1; i < rows.length; i++) {
    const row = rows[i] ?? [];
    if (row.every(c => text(c) === '')) continue;
    const excelRow = i + 1;
    const number = orderNumberOf(get(row, 'work_order_number'));
    const product = cell(get(row, 'product'));
    const width = toNumber(get(row, 'width'));
    const height = toNumber(get(row, 'height'));
    const quantity = toNumber(get(row, 'quantity'));
    if (!number) { skipped.push({ row: excelRow, reason: '의뢰번호가 비어 있거나 0' }); continue; }
    if (!product) { skipped.push({ row: excelRow, reason: `${number} · 품명이 비어 있음` }); continue; }
    if (!width || !height || width <= 0 || height <= 0) { skipped.push({ row: excelRow, reason: `${number} · 가로 · 세로가 숫자가 아님` }); continue; }
    if (!quantity || quantity <= 0 || !Number.isInteger(quantity)) { skipped.push({ row: excelRow, reason: `${number} · 수량이 올바르지 않음` }); continue; }

    const shipped = Math.max(0, Math.min(quantity, toNumber(get(row, 'shipped')) ?? 0));
    const remainingCol = toNumber(get(row, 'remaining'));
    const remaining = remainingCol != null ? Math.max(0, remainingCol) : quantity - shipped;
    const item: ErpListItem = {
      no: toNumber(get(row, 'no')) ?? 0,
      product_name: productNameOf(product, toNumber(get(row, 'thickness'))),
      width_mm: Math.round(width),
      height_mm: Math.round(height),
      quantity,
      shipped,
      remaining,
      remark: cell(get(row, remarkCol)),
      area_m2: expectedArea(Math.round(width), Math.round(height), quantity),
    };

    // 피벗에서 겹친 같은 품목 — 의뢰번호 · NO · 품명 · 규격 · 수량 · 비고가 같으면 한 번만
    if (item.no > 0) {
      const slot = `${number}|${item.no}`;
      const key = itemKey(item);
      const before = seen.get(slot);
      const same = before?.find(b => b.key === key);
      if (same) { duplicates.push({ row: excelRow, sameAs: same.row, work_order_number: number, no: item.no }); continue; }
      if (before) before.push({ row: excelRow, key }); else seen.set(slot, [{ row: excelRow, key }]);
    }

    const requestDate = toIsoDate(get(row, 'request_date'));
    let order = orders.get(number);
    if (!order) {
      order = {
        work_order_number: number,
        erp_order_number: text(get(row, 'erp_order_number')),
        customer: cell(get(row, 'customer')),
        site: cell(get(row, 'site')),
        request_date: requestDate,
        delivery_date: toIsoDate(get(row, 'delivery_date')),
        items: [], quantity: 0, shipped: 0, remaining: 0, seq: [],
      };
      orders.set(number, order);
    } else {
      // 거래처 · 현장이 첫 줄에 비어 있었으면 다음 줄 것으로. 의뢰일은 가장 이른 날(다시 계획한 줄은 날짜가 늦다)
      if (!order.customer) order.customer = cell(get(row, 'customer'));
      if (!order.site) order.site = cell(get(row, 'site'));
      if (requestDate && (!order.request_date || requestDate < order.request_date)) order.request_date = requestDate;
    }
    order.items.push(item);
    order.seq.push(i);
    order.quantity += quantity;
    order.shipped += shipped;
    order.remaining += remaining;
    itemCount++;
  }

  const conflicts: ErpListParse['conflicts'] = [];
  for (const [slot, list] of seen) {
    if (list.length < 2) continue;
    const cut = slot.lastIndexOf('|');
    conflicts.push({ work_order_number: slot.slice(0, cut), no: Number(slot.slice(cut + 1)), rows: list.map(x => x.row) });
  }

  // 의뢰서 안 순서 — NO 가 있으면 NO, 없으면 엑셀 줄 순서. 의뢰서끼리는 의뢰번호 순 (파일은 뒤섞여 있기도 하다)
  const list = [...orders.values()].map(({ seq, ...o }) => {
    const order = o.items.map((it, k) => ({ it, k: seq[k] }));
    order.sort((a, b) => (a.it.no && b.it.no ? a.it.no - b.it.no || a.k - b.k : a.k - b.k));
    return { ...o, items: order.map(x => x.it) };
  }).sort((a, b) => a.work_order_number.localeCompare(b.work_order_number, 'ko', { numeric: true }));

  const unusualNumbers = list.map(o => o.work_order_number).filter(n => !USUAL_NUMBER.test(n));
  return { orders: list, itemCount, skipped, duplicates, conflicts, unusualNumbers, headerRow: headerIndex + 1, missingColumns: [] };
}

export type RemainingStatus = 'active' | 'archive';

/** 가져올 때 정하는 것 */
export interface ImportOptions {
  /** 출고된 수량만큼은 생산 완료로 넣는다 */
  producedFromShipped: boolean;
  /**
   * 출고된 수량을 납품 기록으로도 남긴다 — 생산 완료로 넣을 때만 (2026-11-13 회의: "완료로 보관하면 생산은 다 완료되는데
   * 납품은 다시 남는다" → 납품까지 한 번에 완료할지 고르게). 납품일은 ERP 목록의 납품일자.
   */
  deliveredFromShipped?: boolean;
  /** 잔여가 남은 의뢰서 — 진행 중으로 띄울지(active), 완료로 보관할지(archive). 따로 고르지 않은 의뢰서에 쓴다 */
  remainingStatus: RemainingStatus;
  /** 의뢰서마다 따로 고른 것 (의뢰번호 → 상태) — 2026-11-13 회의 "중간에 몇 개만 진행 중인 걸로 고르는 것" */
  statusByOrder?: Record<string, RemainingStatus>;
}

/** 이 의뢰서의 잔여분 처리 — 따로 고른 게 있으면 그것, 없으면 전체 기본값 */
export function remainingStatusOf(order: Pick<ErpListOrder, 'work_order_number'>, options: ImportOptions): RemainingStatus {
  return options.statusByOrder?.[order.work_order_number] ?? options.remainingStatus;
}

/**
 * 의뢰서 상태와 품목별 생산 · 납품 수량 — 화면 미리보기와 서버 저장이 같은 규칙을 쓴다.
 * 납품은 생산으로 넣은 수량만큼만 (출고 = 생산 = 납품). 납품 기록이 있어도 상태는 이 규칙대로이고,
 * 화면 단계(납품 완료 · 완료)는 저장된 상태와 납품 합으로 다시 계산된다(lib/work-order/stage.ts).
 */
export function importPlan(order: Pick<ErpListOrder, 'items' | 'work_order_number'>, options: ImportOptions) {
  const produced = order.items.map(it => (options.producedFromShipped ? Math.min(it.shipped, it.quantity) : 0));
  const delivered = produced.map(n => (options.producedFromShipped && options.deliveredFromShipped ? n : 0));
  const left = order.items.reduce((s, it, k) => s + (it.quantity - produced[k]), 0);
  const anyProduced = produced.some(n => n > 0);
  const status: 'pending' | 'in_progress' | 'completed' =
    left === 0 || remainingStatusOf(order, options) === 'archive' ? 'completed' : anyProduced ? 'in_progress' : 'pending';
  return { produced, delivered, status };
}
