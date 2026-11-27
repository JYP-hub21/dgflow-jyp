import type ExcelJS from 'exceljs';
import * as XLSX from 'xlsx';

/**
 * 엑셀 시트를 원본과 같은 모양으로 화면에 그리기 위한 모델 (2026-11-27 사용자 "엑셀이랑 사진이랑 다 원본이랑 똑같은 형태로 —
 * 네 맘대로 다르게 하면 어떡해"). 글자만 뽑은 맨 표가 아니라 칸 너비 · 행 높이 · 병합 · 테두리 · 채우기 색 · 글꼴 · 정렬 ·
 * 숫자 표시 형식(1,963 등) · 숨긴 행 · 열 · 안에 붙은 그림까지 원본대로 옮긴다.
 *
 * 단위: 열 너비는 엑셀 글자 수 → 픽셀(맑은 고딕 · 칼리브리 11pt 기준 한 글자 7px + 여백 5px), 행 높이는 pt → px(×4/3).
 */

export interface CellView {
  text: string;
  /** 한 칸 안에서 글자 모양이 섞였으면(서식 있는 글자) 조각마다 */
  runs?: { text: string; style: Record<string, string> }[];
  style: Record<string, string>;
  colSpan: number;
  rowSpan: number;
  /** 병합된 칸의 나머지 — 그리지 않는다 */
  covered: boolean;
}
export interface RowView { height: number; hidden: boolean; cells: CellView[] }
export interface ImageView { src: string; left: number; top: number; width: number; height: number }
export interface SheetView {
  name: string;
  colWidths: number[];
  colHidden: boolean[];
  rows: RowView[];
  images: ImageView[];
  gridlines: boolean;
  truncated: { rows: number; cols: number } | null;
  /** 브라우저가 못 그리는 그림(EMF · WMF) 수 — 화면에 알린다 */
  skippedImages: number;
}

export const MAX_VIEW_ROWS = 800;
export const MAX_VIEW_COLS = 60;
const EMU_PER_PX = 9525;

/**
 * 열 너비(파일에 적힌 값) → 픽셀. 엑셀 공식: 기본 글꼴의 숫자 한 자 너비(MDW)를 곱한다.
 * 맑은 고딕 11pt = 8px, 칼리브리 11pt = 7px (2026-11-27 엑셀에서 직접 잰 값: 맑은 고딕 파일 8.1자 → 70.4px).
 */
export const colPx = (width: number, mdw = 7) => Math.max(0, Math.trunc(((256 * width + Math.trunc(128 / mdw)) / 256) * mdw));

/** 기본 글꼴 → 숫자 한 자 너비(px) */
export function maxDigitWidth(fontName: string | undefined, sizePt: number | undefined): number {
  const size = sizePt ?? 11;
  const korean = /맑은|malgun|굴림|gulim|돋움|dotum|바탕|batang|궁서|gungsuh|나눔|nanum/i.test(fontName ?? '');
  return Math.max(5, Math.round(size * (korean ? 8 / 11 : 7 / 11)));
}

/**
 * 한국어 엑셀의 기본 표시 형식(번호만 저장되고 형식 글자는 파일에 없다). 서식 읽기 도구들이 이 번호를 모르거나 미국식으로 바꿔
 * 발주일 "2025년 09월 17일"(31번)이 45917 로, "2026-09-14"(14번)가 9/14/26 으로 나왔다(2026-11-27 극동 · 제일 발주서).
 * 그래서 파일 안의 칸별 형식 번호를 직접 읽어(`builtinFormatIds`) 이 표로 바꾼다.
 */
export const KO_BUILTIN_FORMATS: Record<number, string> = {
  14: 'yyyy-mm-dd', 22: 'yyyy-mm-dd h:mm',
  27: 'yyyy"년" mm"월"', 28: 'mm-dd', 29: 'mm-dd', 30: 'mm-dd-yy', 31: 'yyyy"년" mm"월" dd"일"',
  32: 'h"시" mm"분"', 33: 'h"시" mm"분" ss"초"', 34: 'yyyy-mm-dd', 35: 'yyyy-mm-dd', 36: 'yyyy"년" mm"월"',
  50: 'yyyy"년" mm"월"', 51: 'mm-dd', 52: 'yyyy-mm-dd', 53: 'yyyy-mm-dd', 54: 'mm-dd', 55: 'yyyy-mm-dd',
  56: 'yyyy-mm-dd', 57: 'yyyy"년" mm"월"', 58: 'mm-dd',
};

/**
 * xlsx 안의 styles.xml · 시트 XML 을 직접 읽어 서식 도구가 놓치는 것을 얻는다:
 *  - 시트 이름 → 칸 주소 → 한국어 기본 형식 번호 (그 번호를 쓰는 칸만)
 *  - 기본 글꼴의 숫자 한 자 너비(열 너비 픽셀 계산용)
 */
export async function workbookMeta(buffer: ArrayBuffer): Promise<{ ids: Map<string, Map<string, number>>; mdw: number }> {
  const meta = { ids: new Map<string, Map<string, number>>(), mdw: 7 };
  meta.ids = await builtinFormatIdsInner(buffer, meta);
  return meta;
}

async function builtinFormatIdsInner(buffer: ArrayBuffer, meta: { mdw: number }): Promise<Map<string, Map<string, number>>> {
  const out = new Map<string, Map<string, number>>();
  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(buffer);
  const styles = await zip.file('xl/styles.xml')?.async('string');
  const wbXml = await zip.file('xl/workbook.xml')?.async('string');
  const rels = await zip.file('xl/_rels/workbook.xml.rels')?.async('string');
  if (!styles || !wbXml || !rels) return out;
  const font0 = styles.match(/<fonts[^>]*>\s*<font\b[^>]*>([\s\S]*?)<\/font>/)?.[1] ?? '';
  meta.mdw = maxDigitWidth(font0.match(/<name val="([^"]+)"/)?.[1], Number(font0.match(/<sz val="([\d.]+)"/)?.[1] ?? 11));
  const xfBlock = styles.match(/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] ?? '';
  const xfIds = [...xfBlock.matchAll(/<xf\b([^>]*)>/g)].map(m => Number(m[1].match(/numFmtId="(\d+)"/)?.[1] ?? 0));
  const target = new Map([...rels.matchAll(/<Relationship\b([^>]*)>/g)].map(m => [m[1].match(/Id="([^"]+)"/)?.[1] ?? '', m[1].match(/Target="([^"]+)"/)?.[1] ?? '']));
  for (const m of wbXml.matchAll(/<sheet\b([^>]*)>/g)) {
    const name = (m[1].match(/name="([^"]*)"/)?.[1] ?? '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
    const rid = m[1].match(/r:id="([^"]+)"/)?.[1] ?? '';
    const path = (target.get(rid) ?? '').replace(/^\/?xl\//, '').replace(/^\//, '');
    const xml = path ? await zip.file(`xl/${path}`)?.async('string') : undefined;
    if (!xml) continue;
    const ids = new Map<string, number>();
    for (const c of xml.matchAll(/<c\b([^>]*)>/g)) {
      const sIdx = c[1].match(/\bs="(\d+)"/)?.[1];
      if (sIdx === undefined) continue;
      const id = xfIds[Number(sIdx)];
      if (KO_BUILTIN_FORMATS[id]) ids.set(c[1].match(/\br="([A-Z]+\d+)"/)?.[1] ?? '', id);
    }
    out.set(name, ids);
  }
  return out;
}

/**
 * 시트마다 칸 주소 → 엑셀이 보여 주는 글자. SheetJS 가 표시 형식(한국어 기본 형식 포함)을 적용해 만든 글자(w)를 쓴다.
 * 서식 · 병합 · 그림은 exceljs 로, 보이는 글자는 이것으로 — 두 도구의 빈 곳을 서로 메운다.
 */
export function displayTexts(buffer: ArrayBuffer): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  const wb = XLSX.read(buffer, { type: 'array', cellNF: true, cellText: true });
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    const m = new Map<string, string>();
    for (const addr of Object.keys(ws)) {
      if (addr[0] === '!') continue;
      const c = ws[addr] as XLSX.CellObject;
      if (c && typeof c.w === 'string') m.set(addr, c.w);
    }
    out.set(name, m);
  }
  return out;
}
export const rowPx = (pt: number) => Math.round(pt * 4 / 3);

/** 엑셀 기본 색표(옛 xls 색 번호) — 0–63, 64 = 글자 기본, 65 = 바탕 기본 */
const INDEXED = [
  '000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF',
  '000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF',
  '800000', '008000', '000080', '808000', '800080', '008080', 'C0C0C0', '808080',
  '9999FF', '993366', 'FFFFCC', 'CCFFFF', '660066', 'FF8080', '0066CC', 'CCCCFF',
  '000080', 'FF00FF', 'FFFF00', '00FFFF', '800080', '800000', '008080', '0000FF',
  '00CCFF', 'CCFFFF', 'CCFFCC', 'FFFF99', '99CCFF', 'FF99CC', 'CC99FF', 'FFCC99',
  '3366FF', '33CCCC', '99CC00', 'FFCC00', 'FF9900', 'FF6600', '666699', '969696',
  '003366', '339966', '003300', '333300', '993300', '993366', '333399', '333333',
  '000000', 'FFFFFF',
];

/** 오피스 기본 테마 (파일에 테마가 없을 때) — 엑셀 테마 번호 순서: lt1 dk1 lt2 dk2 accent1–6 hlink folHlink */
const DEFAULT_THEME = ['FFFFFF', '000000', 'E7E6E6', '44546A', '4472C4', 'ED7D31', 'A5A5A5', 'FFC000', '5B9BD5', '70AD47', '0563C1', '954F72'];

/** 테마 XML 의 색표 → 엑셀 테마 번호 순서의 색 */
export function themePalette(themeXml: string | undefined): string[] {
  if (!themeXml) return DEFAULT_THEME;
  const pick = (tag: string): string | null => {
    const m = themeXml.match(new RegExp(`<a:${tag}>([\\s\\S]*?)</a:${tag}>`));
    if (!m) return null;
    const srgb = m[1].match(/srgbClr val="([0-9A-Fa-f]{6})"/);
    if (srgb) return srgb[1].toUpperCase();
    const sys = m[1].match(/lastClr="([0-9A-Fa-f]{6})"/);
    return sys ? sys[1].toUpperCase() : null;
  };
  // 엑셀 테마 번호는 0 = lt1, 1 = dk1, 2 = lt2, 3 = dk2 로 앞 둘씩 자리가 바뀐다
  const order = ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'];
  return order.map((t, i) => pick(t) ?? DEFAULT_THEME[i]);
}

/** 엑셀의 tint (밝게 · 어둡게) — HSL 밝기로 적용한다 (엑셀과 같은 방식) */
export function applyTint(hex: string, tint: number): string {
  if (!tint) return hex;
  const r = parseInt(hex.slice(0, 2), 16) / 255, g = parseInt(hex.slice(2, 4), 16) / 255, b = parseInt(hex.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0;
  let l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h /= 6;
  }
  l = tint < 0 ? l * (1 + tint) : l * (1 - tint) + tint;
  const hue = (p: number, q: number, t: number) => {
    if (t < 0) t += 1; if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  let rr = l, gg = l, bb = l;
  if (s !== 0) {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    rr = hue(p, q, h + 1 / 3); gg = hue(p, q, h); bb = hue(p, q, h - 1 / 3);
  }
  const to = (x: number) => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).padStart(2, '0');
  return (to(rr) + to(gg) + to(bb)).toUpperCase();
}

type ColorLike = { argb?: string; theme?: number; tint?: number; indexed?: number } | undefined;

export function cssColor(c: ColorLike, theme: string[]): string | null {
  if (!c) return null;
  let hex: string | null = null;
  if (c.argb && /^[0-9A-Fa-f]{8}$/.test(c.argb)) hex = c.argb.slice(2).toUpperCase();
  else if (c.argb && /^[0-9A-Fa-f]{6}$/.test(c.argb)) hex = c.argb.toUpperCase();
  else if (typeof c.theme === 'number') hex = theme[c.theme] ?? null;
  else if (typeof c.indexed === 'number') hex = INDEXED[c.indexed] ?? null;
  if (!hex) return null;
  if (typeof c.tint === 'number') hex = applyTint(hex, c.tint);
  return `#${hex}`;
}

const BORDER_CSS: Record<string, string> = {
  thin: '1px solid', hair: '1px dotted', dotted: '1px dotted', dashed: '1px dashed', dashDot: '1px dashed', dashDotDot: '1px dashed',
  medium: '2px solid', mediumDashed: '2px dashed', mediumDashDot: '2px dashed', mediumDashDotDot: '2px dashed', slantDashDot: '2px dashed',
  thick: '3px solid', double: '3px double',
};

function borderCss(b: { style?: string; color?: ColorLike } | undefined, theme: string[]): string | null {
  if (!b?.style) return null;
  return `${BORDER_CSS[b.style] ?? '1px solid'} ${cssColor(b.color, theme) ?? '#000000'}`;
}

/** 엑셀 날짜 → 일련번호 (표시 형식에 넣으려고) */
const toSerial = (d: Date) => (d.getTime() - Date.UTC(1899, 11, 30)) / 86400000;
const fromSerial = (n: number) => new Date(Date.UTC(1899, 11, 30) + Math.round(n * 86400000));
const KO_DAYS = ['일', '월', '화', '수', '목', '금', '토'];

/**
 * 한국어 엑셀이 보여 주는 대로 직접 바꿔야 하는 형식 — 형식 도구가 영어로 바꾸거나 글자를 빠뜨린다 (2026-11-27 부산 장안 발주서).
 *  - [$-F800] 시스템 긴 날짜 → "2026년 9월 7일 월요일"   - [$-F400] 시스템 시간 → "오후 3:05:00"
 *  - aaaa / aaa 요일 → "월요일" / "월"                  - General" Page" 처럼 General 앞뒤 글자 → "1 Page"
 * 해당 없으면 null.
 */
export function koreanSpecialFormat(fmt: string | undefined, value: unknown): string | null {
  if (!fmt) return null;
  const serial = value instanceof Date ? toSerial(value) : typeof value === 'number' ? value : null;
  if (serial === null) return null;
  if (/\[\$-F800\]/i.test(fmt)) {
    const d = fromSerial(serial);
    return `${d.getUTCFullYear()}년 ${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일 ${KO_DAYS[d.getUTCDay()]}요일`;
  }
  if (/\[\$-F400\]/i.test(fmt)) {
    const d = fromSerial(serial);
    const h = d.getUTCHours();
    return `${h < 12 ? '오전' : '오후'} ${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, '0')}:${String(d.getUTCSeconds()).padStart(2, '0')}`;
  }
  if (/aaa/.test(fmt.replace(/"[^"]*"/g, ''))) {
    const day = KO_DAYS[fromSerial(serial).getUTCDay()];
    const f = fmt.replace(/\[\$-[0-9A-F]+\]/gi, '').replace(/aaaa/g, `"${day}요일"`).replace(/aaa/g, `"${day}"`);
    try { return XLSX.SSF.format(f, serial); } catch { return null; }
  }
  const section = fmt.split(';')[0];
  if (/General/i.test(section) && /"/.test(section) && typeof value === 'number') {
    const num = XLSX.SSF.format('General', value);
    return section.replace(/General/i, '\u0000').replace(/"([^"]*)"/g, '$1').replace(/\\(.)/g, '$1').replace('\u0000', num);
  }
  return null;
}

/** 칸의 값을 엑셀이 보여 주는 글자로 (표시 형식 · 수식 결과 · 서식 있는 글자) */
export function displayText(value: unknown, numFmt?: string): string {
  let v: unknown = value;
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    const o = v as Record<string, unknown>;
    if (Array.isArray(o.richText)) return (o.richText as { text: string }[]).map(r => r.text).join('');
    if ('result' in o) v = o.result;
    else if ('text' in o) return String(o.text ?? '');
    else if ('error' in o) return String(o.error ?? '');
    else return '';
    if (v && typeof v === 'object' && !(v instanceof Date)) return 'error' in (v as object) ? String((v as { error: string }).error) : '';
  }
  if (v === null || v === undefined) return '';
  if (v instanceof Date) {
    try { return XLSX.SSF.format(numFmt && numFmt !== 'General' ? numFmt : 'yyyy-mm-dd', toSerial(v)); } catch { return v.toISOString().slice(0, 10); }
  }
  if (typeof v === 'number') {
    try { return XLSX.SSF.format(numFmt || 'General', v); } catch { return String(v); }
  }
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  return String(v);
}

function isNumberish(value: unknown): boolean {
  const v = value && typeof value === 'object' && !(value instanceof Date) && 'result' in (value as object) ? (value as { result: unknown }).result : value;
  return typeof v === 'number' || v instanceof Date;
}

/** exceljs 워크시트 → 화면 모델 */
export function sheetView(ws: ExcelJS.Worksheet, theme: string[], images: Map<number, string>, texts?: Map<string, string>, koIds?: Map<string, number>, mdw = 7): SheetView {
  const lastRow = Math.min(ws.rowCount, MAX_VIEW_ROWS);
  const lastCol = Math.min(ws.columnCount, MAX_VIEW_COLS);
  // 파일에 기본 열 너비가 없으면 엑셀처럼 8자 + 여백
  const defW = ws.properties.defaultColWidth ?? (8 + Math.trunc(5 / mdw * 256) / 256);
  const defH = ws.properties.defaultRowHeight ?? 15;

  const colWidths: number[] = [];
  const colHidden: boolean[] = [];
  for (let c = 1; c <= lastCol; c++) {
    const col = ws.getColumn(c);
    colWidths.push(colPx(col.width ?? defW, mdw));
    colHidden.push(!!col.hidden);
  }

  // 병합 — 왼쪽 위 칸에 범위를, 나머지는 덮인 칸으로
  const span = new Map<string, { rs: number; cs: number; r2: number; c2: number }>();
  const covered = new Set<string>();
  const merges: string[] = ((ws as unknown as { model: { merges?: string[] } }).model.merges) ?? [];
  for (const m of merges) {
    const r = XLSX.utils.decode_range(m);
    span.set(`${r.s.r + 1}:${r.s.c + 1}`, { rs: r.e.r - r.s.r + 1, cs: r.e.c - r.s.c + 1, r2: r.e.r + 1, c2: r.e.c + 1 });
    for (let rr = r.s.r + 1; rr <= r.e.r + 1; rr++) for (let cc = r.s.c + 1; cc <= r.e.c + 1; cc++) {
      if (rr !== r.s.r + 1 || cc !== r.s.c + 1) covered.add(`${rr}:${cc}`);
    }
  }

  const textAt = (r: number, c: number) => {
    if (r > lastRow || c > lastCol) return '';
    const addr = XLSX.utils.encode_cell({ r: r - 1, c: c - 1 });
    const cell = ws.getRow(r).getCell(c);
    const ko = koIds?.get(addr);
    if (ko !== undefined) {
      const raw = cell.value && typeof cell.value === 'object' && !(cell.value instanceof Date) && 'result' in cell.value
        ? (cell.value as { result: unknown }).result : cell.value;
      const serial = raw instanceof Date ? toSerial(raw) : typeof raw === 'number' ? raw : null;
      if (serial !== null) { try { return XLSX.SSF.format(KO_BUILTIN_FORMATS[ko], serial); } catch { /* 아래로 */ } }
    }
    const rawValue = cell.value && typeof cell.value === 'object' && !(cell.value instanceof Date) && 'result' in cell.value
      ? (cell.value as { result: unknown }).result : cell.value;
    const special = koreanSpecialFormat(cell.numFmt, rawValue);
    if (special !== null) return special;
    const known = texts?.get(addr);
    if (known !== undefined) return known;
    return displayText(cell.value, cell.numFmt);
  };

  const view0 = ws.views?.[0] as { showGridLines?: boolean } | undefined;
  const gridlines = view0?.showGridLines !== false;
  const grid = gridlines ? '1px solid #D9D9D9' : '1px solid transparent';

  const rows: RowView[] = [];
  for (let r = 1; r <= lastRow; r++) {
    const row = ws.getRow(r);
    const cells: CellView[] = [];
    for (let c = 1; c <= lastCol; c++) {
      const key = `${r}:${c}`;
      if (covered.has(key)) { cells.push({ text: '', style: {}, colSpan: 1, rowSpan: 1, covered: true }); continue; }
      const cell = row.getCell(c);
      const sp = span.get(key);
      const style: Record<string, string> = {};
      const font = cell.font ?? {};
      if (font.bold) style.fontWeight = '700';
      if (font.italic) style.fontStyle = 'italic';
      if (font.underline) style.textDecoration = 'underline';
      if (font.strike) style.textDecoration = `${style.textDecoration ?? ''} line-through`.trim();
      if (font.size) style.fontSize = `${font.size}pt`;
      if (font.name) style.fontFamily = `"${font.name}", "맑은 고딕", "Malgun Gothic", sans-serif`;
      const fc = cssColor(font.color as ColorLike, theme);
      if (fc) style.color = fc;
      const fill = cell.fill as { type?: string; pattern?: string; fgColor?: ColorLike; bgColor?: ColorLike } | undefined;
      if (fill?.type === 'pattern' && fill.pattern && fill.pattern !== 'none') {
        const bg = cssColor(fill.fgColor, theme) ?? cssColor(fill.bgColor, theme);
        if (bg) style.backgroundColor = bg;
      }
      // 테두리 — 칸마다 오른쪽 · 아래 선만 그린다(엑셀처럼 이웃 칸의 왼쪽 · 위 선도 같은 선). 병합이면 마지막 칸 기준.
      // 첫 행 · 첫 열만 위 · 왼쪽 선을 그린다. 선이 없으면 눈금선(채우기 색이 있으면 그 색 — 엑셀은 칠한 칸에 눈금선을 안 보인다).
      const b = cell.border ?? {};
      const c2 = sp?.c2 ?? c, r2 = sp?.r2 ?? r;
      const right = ws.getRow(r).getCell(c2).border?.right ?? (c2 < lastCol ? ws.getRow(r).getCell(c2 + 1).border?.left : undefined);
      const bottom = ws.getRow(r2).getCell(c).border?.bottom ?? (r2 < lastRow ? ws.getRow(r2 + 1).getCell(c).border?.top : undefined);
      const plain = style.backgroundColor ? `1px solid ${style.backgroundColor}` : grid;
      style.borderRight = borderCss(right, theme) ?? plain;
      style.borderBottom = borderCss(bottom, theme) ?? plain;
      if (r === 1) style.borderTop = borderCss(b.top, theme) ?? plain;
      if (c === 1) style.borderLeft = borderCss(b.left, theme) ?? plain;
      const al = cell.alignment ?? {};
      const hz = String(al.horizontal ?? 'general');
      const h = hz === 'centerContinuous' || hz === 'center' ? 'center' : hz === 'distributed' || hz === 'justify' ? 'justify'
        : hz === 'left' || hz === 'right' ? hz : isNumberish(cell.value) ? 'right' : 'left';
      style.textAlign = h;
      style.verticalAlign = al.vertical === 'middle' ? 'middle' : al.vertical === 'top' ? 'top' : 'bottom';
      if (al.indent) style.paddingLeft = `${al.indent * 9 + 2}px`;
      const text = textAt(r, c);
      if (al.wrapText) {
        style.whiteSpace = 'pre-wrap';
        style.overflow = 'hidden';
      } else if (al.shrinkToFit && text) {
        // 칸에 맞춰 줄이기 — 글자 너비를 어림해 칸(병합이면 합친 너비)에 들어가도록 글자를 줄인다
        style.whiteSpace = 'pre';
        style.overflow = 'hidden';
        const pt = font.size ?? 11;
        const px = pt * 4 / 3;
        const est = [...text].reduce((n, ch) => n + (/[\u1100-\u11FF\u3000-\u9FFF\uAC00-\uD7AF\uFF00-\uFFEF]/.test(ch) ? px : px * 0.56), 0);
        let avail = -6;
        for (let k = c; k <= (sp?.c2 ?? c); k++) avail += colHidden[k - 1] ? 0 : colWidths[k - 1] ?? 0;
        if (est > avail && avail > 0) style.fontSize = `${Math.max(5, pt * avail / est).toFixed(2)}pt`;
      } else {
        style.whiteSpace = 'pre';
        // 엑셀처럼 오른쪽(가운데 정렬이면 양옆) 빈 칸으로 글자가 넘쳐 보이게
        const nextEmpty = !sp && h !== 'right' && c < lastCol && !textAt(r, c + 1) && !covered.has(`${r}:${c + 1}`);
        style.overflow = nextEmpty ? 'visible' : 'hidden';
      }
      const rich = cell.value && typeof cell.value === 'object' && 'richText' in (cell.value as object)
        ? (cell.value as { richText: { text: string; font?: ExcelJS.Font }[] }).richText : null;
      const runs = rich && rich.some(r => r.font)
        ? rich.map(r => {
          const st: Record<string, string> = {};
          const f = r.font;
          if (f?.bold) st.fontWeight = '700';
          if (f?.italic) st.fontStyle = 'italic';
          if (f?.underline) st.textDecoration = 'underline';
          if (f?.size) st.fontSize = `${f.size}pt`;
          const col = cssColor(f?.color as ColorLike, theme);
          if (col) st.color = col;
          return { text: r.text, style: st };
        })
        : undefined;
      cells.push({ text, runs, style, colSpan: sp?.cs ?? 1, rowSpan: sp?.rs ?? 1, covered: false });
    }
    rows.push({ height: rowPx(row.height ?? defH), hidden: !!row.hidden, cells });
  }

  // 그림 — 칸 기준 위치(EMU 오프셋)를 픽셀로
  const colLeft: number[] = [0];
  for (let c = 0; c < lastCol; c++) colLeft.push(colLeft[c] + (colHidden[c] ? 0 : colWidths[c]));
  const rowTop: number[] = [0];
  for (let r = 0; r < lastRow; r++) rowTop.push(rowTop[r] + (rows[r].hidden ? 0 : rows[r].height));
  const at = (arr: number[], i: number, step: number) => (i < arr.length ? arr[i] : arr[arr.length - 1] + (i - arr.length + 1) * step);
  const imageViews: ImageView[] = [];
  let skippedImages = 0;
  for (const img of ws.getImages()) {
    const src = images.get(Number(img.imageId));
    if (src === '') { skippedImages++; continue; }
    const tl = img.range?.tl as { nativeCol: number; nativeColOff: number; nativeRow: number; nativeRowOff: number } | undefined;
    if (!src || !tl) continue;
    const left = at(colLeft, tl.nativeCol, colPx(defW, mdw)) + tl.nativeColOff / EMU_PER_PX;
    const top = at(rowTop, tl.nativeRow, rowPx(defH)) + tl.nativeRowOff / EMU_PER_PX;
    let width = 0, height = 0;
    const br = img.range?.br as { nativeCol: number; nativeColOff: number; nativeRow: number; nativeRowOff: number } | undefined;
    const ext = (img.range as { ext?: { width: number; height: number } })?.ext;
    if (br) {
      width = at(colLeft, br.nativeCol, colPx(defW, mdw)) + br.nativeColOff / EMU_PER_PX - left;
      height = at(rowTop, br.nativeRow, rowPx(defH)) + br.nativeRowOff / EMU_PER_PX - top;
    } else if (ext) {
      width = ext.width; height = ext.height;
    }
    if (width > 0 && height > 0) imageViews.push({ src, left, top, width, height });
  }

  return {
    name: ws.name, colWidths, colHidden, rows, images: imageViews, skippedImages,
    gridlines,
    truncated: ws.rowCount > MAX_VIEW_ROWS || ws.columnCount > MAX_VIEW_COLS ? { rows: ws.rowCount, cols: ws.columnCount } : null,
  };
}
