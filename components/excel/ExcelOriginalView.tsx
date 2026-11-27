'use client';

import { useEffect, useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import * as XLSX from 'xlsx';
import { chipClass } from '@/components/ui/chip';
import { displayTexts, sheetView, themePalette, workbookMeta, type SheetView } from '@/lib/excel/sheet-view';

const HEAD_W = 40;
const HEAD_H = 20;

/**
 * 엑셀 파일을 원본과 같은 모양으로 보여 준다 (2026-11-27 사용자 "원본이랑 똑같은 형태로").
 * xlsx · xlsm 은 exceljs 로 서식 · 병합 · 그림까지 읽어 그린다. xls · csv 는 서식 정보를 못 읽어 글자와 병합 · 너비만 그린다.
 */
export default function ExcelOriginalView({ buffer, fileName, height }: { buffer: ArrayBuffer; fileName: string; height: string }) {
  const [sheets, setSheets] = useState<SheetView[] | null>(null);
  const [active, setActive] = useState(0);
  const [note, setNote] = useState('');

  useEffect(() => {
    let alive = true;
    const urls: string[] = [];
    (async () => {
      const lower = fileName.toLowerCase();
      let views: SheetView[] = [];
      try {
        if (!lower.endsWith('.xlsx') && !lower.endsWith('.xlsm')) throw new Error('xls');
        const ExcelJS = (await import('exceljs')).default;
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(buffer);
        const theme = themePalette((wb as unknown as { _themes?: Record<string, string> })._themes?.theme1);
        const images = new Map<number, string>();
        for (const ws of wb.worksheets) {
          for (const img of ws.getImages()) {
            const id = Number(img.imageId);
            if (images.has(id)) continue;
            const media = wb.getImage(id) as { buffer?: ArrayBuffer; base64?: string; extension?: string };
            if (!media?.buffer) continue;
            // EMF · WMF(윈도우 전용 그림 — 결재란 등)는 브라우저가 못 그린다. 깨진 그림 대신 알린다 ('' 로 표시)
            if (/^(emf|wmf)$/i.test(media.extension ?? '')) { images.set(id, ''); continue; }
            const url = URL.createObjectURL(new Blob([media.buffer], { type: `image/${media.extension === 'jpg' ? 'jpeg' : media.extension ?? 'png'}` }));
            urls.push(url);
            images.set(id, url);
          }
        }
        let texts = new Map<string, Map<string, string>>();
        try { texts = displayTexts(buffer); } catch { /* 글자는 exceljs 값으로 */ }
        let meta = { ids: new Map<string, Map<string, number>>(), mdw: 7 };
        try { meta = await workbookMeta(buffer); } catch { /* 한국어 기본 형식 · 글꼴 너비 없이 */ }
        views = wb.worksheets.filter(ws => ws.state !== 'hidden' && ws.state !== 'veryHidden')
          .map(ws => sheetView(ws, theme, images, texts.get(ws.name), meta.ids.get(ws.name), meta.mdw));
      } catch {
        // xls · csv · 읽기 실패 — SheetJS 를 거쳐 xlsx 로 바꾼 뒤 같은 그림 방식으로 (서식은 없다)
        try {
          const wb0 = lower.endsWith('.csv')
            ? XLSX.read(new TextDecoder('utf-8').decode(buffer), { type: 'string' })
            : XLSX.read(buffer, { type: 'array', cellStyles: true });
          const out = XLSX.write(wb0, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
          const ExcelJS = (await import('exceljs')).default;
          const wb = new ExcelJS.Workbook();
          await wb.xlsx.load(out);
          let texts = new Map<string, Map<string, string>>();
          if (!lower.endsWith('.csv')) { try { texts = displayTexts(buffer); } catch { /* 값 그대로 */ } }
          views = wb.worksheets.map(ws => sheetView(ws, themePalette(undefined), new Map(), texts.get(ws.name)));
          if (alive) setNote('이 형식(xls · csv)은 글꼴 · 색 서식을 읽을 수 없어 글자 · 병합 · 칸 너비만 원본대로 보여 줍니다.');
        } catch {
          views = [];
        }
      }
      if (alive) { setSheets(views); setActive(0); }
    })();
    return () => { alive = false; urls.forEach(u => URL.revokeObjectURL(u)); };
  }, [buffer, fileName]);

  if (!sheets) {
    return <div className="flex items-center justify-center gap-2 rounded-lg border text-sm text-muted-foreground" style={{ height }}><Loader2 className="h-4 w-4 animate-spin" />원본 모양을 그리는 중입니다</div>;
  }
  if (sheets.length === 0) {
    return <p className="rounded-lg border px-4 py-6 text-center text-sm text-muted-foreground">이 엑셀은 화면에 그릴 수 없습니다. 다운로드로 여세요.</p>;
  }
  const sheet = sheets[Math.min(active, sheets.length - 1)];

  return (
    <div className="space-y-2">
      {sheets.length > 1 && (
        <div className="flex flex-wrap gap-1.5">
          {sheets.map((s, i) => <button key={s.name + i} type="button" onClick={() => setActive(i)} className={chipClass(i === active)}>{s.name}</button>)}
        </div>
      )}
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
      {sheet.skippedImages > 0 && (
        <p className="text-xs text-muted-foreground">
          이 시트의 그림 {sheet.skippedImages}개(결재란 등)는 윈도우 전용 그림 형식(EMF)이라 화면에 그리지 못했습니다. 원본 확인은 다운로드로 하세요.
        </p>
      )}
      <SheetGrid sheet={sheet} height={height} />
      {sheet.truncated && (
        <p className="text-xs text-muted-foreground">
          시트가 커서 앞부분만 그렸습니다 (전체 {sheet.truncated.rows.toLocaleString()}행 · {sheet.truncated.cols}열). 전체는 다운로드로 여세요.
        </p>
      )}
    </div>
  );
}

function SheetGrid({ sheet, height }: { sheet: SheetView; height: string }) {
  const { visibleCols, width } = useMemo(() => {
    const cols = sheet.colWidths.map((w, i) => ({ i, w })).filter(c => !sheet.colHidden[c.i]);
    return { visibleCols: cols, width: cols.reduce((n, c) => n + c.w, 0) };
  }, [sheet]);
  const colVisible = (c: number) => !sheet.colHidden[c];
  const rowVisible = (r: number) => !sheet.rows[r]?.hidden;
  const countVisible = (from: number, n: number, vis: (k: number) => boolean) => {
    let k = 0; for (let x = from; x < from + n; x++) if (vis(x)) k++; return k;
  };

  return (
    <div className="overflow-auto rounded-lg border bg-white" style={{ height }}>
      <div className="relative" style={{ width: width + HEAD_W }}>
        <table style={{ tableLayout: 'fixed', borderCollapse: 'separate', borderSpacing: 0, width: width + HEAD_W, color: '#000', fontFamily: '"맑은 고딕", "Malgun Gothic", sans-serif', fontSize: '11pt' }}>
          <colgroup>
            <col style={{ width: HEAD_W }} />
            {visibleCols.map(c => <col key={c.i} style={{ width: c.w }} />)}
          </colgroup>
          <thead>
            <tr style={{ height: HEAD_H }}>
              <th className="sticky left-0 top-0 z-20 border-b border-r bg-[#E6E6E6]" />
              {visibleCols.map(c => (
                <th key={c.i} className="sticky top-0 z-10 border-b border-r bg-[#F2F2F2] text-center text-[11px] font-normal text-[#555]">{XLSX.utils.encode_col(c.i)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sheet.rows.map((row, r) => (row.hidden ? null : (
              <tr key={r} style={{ height: row.height }}>
                <th className="sticky left-0 z-10 border-b border-r bg-[#F2F2F2] px-1 text-right text-[11px] font-normal text-[#555]">{r + 1}</th>
                {row.cells.map((cell, c) => {
                  if (cell.covered || !colVisible(c)) return null;
                  const cs = countVisible(c, cell.colSpan, colVisible);
                  const rs = countVisible(r, cell.rowSpan, rowVisible);
                  if (cs === 0 || rs === 0) return null;
                  return (
                    <td key={c} colSpan={cs} rowSpan={rs}
                      style={{ ...cell.style, padding: '0 3px', lineHeight: 1.25, maxWidth: 0 }}>
                      {cell.runs ? cell.runs.map((run, k) => <span key={k} style={run.style}>{run.text}</span>) : cell.text}
                    </td>
                  );
                })}
              </tr>
            )))}
          </tbody>
        </table>
        {sheet.images.map((img, i) => (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={i} src={img.src} alt="" className="pointer-events-none absolute"
            style={{ left: img.left + HEAD_W, top: img.top + HEAD_H, width: img.width, height: img.height }} />
        ))}
      </div>
    </div>
  );
}
