'use client';

import { useState, useMemo, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { FileSpreadsheet } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Save, Plus, Trash2, Check, TriangleAlert, Copy, Upload, FileText, CircleCheck } from 'lucide-react';
import PageHeader from '@/components/layout/PageHeader';
import StepTitle from '@/components/ui/step-title';
import { toast } from 'sonner';
import * as XLSX from 'xlsx';
import { verifyScan, expectedArea, mismatchLines } from '@/lib/work-order/verify';
import type { ScanCheck, WorkOrderInput, WorkOrderItemInput } from '@/lib/work-order/verify';
import { parseWorkOrderSheet, type ParsedWorkOrder } from '@/lib/work-order/excel';
import type { ParsedPdf } from '@/lib/work-order/pdf';
import {
  EMPTY_ORIGIN, isOtherNumber, markEdited, needsHandConfirm, pickBatch, replacedLabel, sameItems, type RowsOrigin,
} from './file-load';
import { hasPermission } from '@/lib/auth/role-guard';
import { useCurrentUser } from '@/components/layout/CurrentUser';
import { readWorkbookFile } from '@/lib/excel/read-file';
import { useFileDrop } from '@/components/ui/file-drop';
import { numberRows } from '@/lib/work-order/numbering';
import ProductionSitePicker, { type SiteValue } from '@/components/work-order/ProductionSitePicker';
import PoPicker from '@/components/work-order/PoPicker';
import RevisionDialog from '@/components/work-order/RevisionDialog';
import type { RevisionPlan } from '@/lib/work-order/revise';
import { cn } from '@/lib/utils';

/**
 * ERP 작업의뢰서를 옮겨 적어 생산현황의 출발점으로 삼는다.
 *
 * 지금까지는 이 종이를 인쇄해 수량 옆에 손으로 적었다. 그 종이를 여기에 옮기면
 * 생산실적 입력 화면으로 이어진다.
 *
 * ERP 출력물 둘이 서로를 메운다 —
 *  · **엑셀** 은 품목표를 준다. 비고가 온전하다.
 *  · **PDF** 는 머리글(의뢰번호 · 업체명 · 현장명 · 날짜)을 준다. 엑셀에는 없는 값이다.
 * 둘 다 올리면 칠 게 없다. 하나만 올려도, 아무것도 없어도 손으로 칠 수 있다.
 *
 * 손으로 칠 때 줄여 주는 것들 —
 *  ① **면적은 안 친다.** 규격·수량에서 계산한다 (`expectedArea`).
 *  ② **블록 복제.** 복층유리라 外피/內피 블록의 규격·수량이 같다.
 *     우미 26-1952 는 1~6행과 7~12행이 완전히 같고 품명과 外/內 만 달랐다.
 *
 * 어느 길로 채웠든 문서의 소계·합계와 대조한다 — 빠뜨린 행이나 오타가 바로 드러난다.
 */

interface Row {
  /** 종이 작업의뢰서의 NO — 엑셀 · PDF 에서 읽은 줄만 있다. 손으로 더한 줄은 앞 번호 + 1 (lib/work-order/numbering.ts) */
  no: number | '';
  product_name: string;
  width_mm: number | '';
  height_mm: number | '';
  quantity: number | '';
  /** 비우면 규격·수량으로 계산한다. 문서와 다를 때만 직접 친다 */
  area_m2: number | '';
  remark: string;
}

const EMPTY: Row = {
  no: '', product_name: '', width_mm: '', height_mm: '', quantity: '', area_m2: '', remark: '',
};

/**
 * 품명은 의뢰서에서 병합 셀이다 — 블록의 첫 행에만 적히고 아래는 비어 있다.
 * 비운 행은 위에서 가장 가까운, 품명이 적힌 행의 것을 물려받는다.
 * 사원이 블록당 한 번만 치면 되게 하려고 화면도 같은 규칙으로 움직인다.
 */
function resolveNames(rows: Row[]): string[] {
  let current = '';
  return rows.map((row) => {
    if (row.product_name.trim()) current = row.product_name.trim();
    return current;
  });
}

/** 파일에서 읽은 품목 → 표의 줄. 품명은 블록 첫 행에만 남긴다 — 아래는 상속으로 따라온다 */
function toRows(items: WorkOrderItemInput[]): Row[] {
  return items.map((item, i) => ({
    no: item.no,
    product_name: i === 0 || item.product_name !== items[i - 1].product_name ? item.product_name : '',
    width_mm: item.width_mm,
    height_mm: item.height_mm,
    quantity: item.quantity,
    area_m2: item.area_m2,
    remark: item.remark ?? '',
  }));
}

/** 무엇이든 적힌 줄인가 (빈 줄은 갈아 끼워도 잃을 게 없다) */
function hasContent(r: Row): boolean {
  return !!(r.width_mm || r.height_mm || r.quantity || r.product_name.trim() || r.remark.trim());
}

/** 계산한 면적. 규격·수량이 덜 채워졌으면 0 */
function areaOf(row: Row): number {
  if (row.area_m2 !== '') return Number(row.area_m2);
  if (!row.width_mm || !row.height_mm || !row.quantity) return 0;
  return expectedArea(Number(row.width_mm), Number(row.height_mm), Number(row.quantity));
}

/** 발주 건 화면의 "작업의뢰서 올리기" 로 들어왔을 때 — 어느 건의 어느 포장인가 */
interface Target {
  po: { id: string; intake_number: string; customer_name: string | null; site_name: string | null };
  pkg: { id: string; label: string; sheet_name: string; total_quantity: number } | null;
}

/**
 * 등록을 마치면 폼을 통째로 새로 만든다(key) — 생산 화면 권한이 없는 업무지원부 담당자는
 * 이 화면에 남아 다음 의뢰서를 올린다. 생산 권한이 있으면 생산 화면으로 넘어간다.
 */
export default function WorkOrderReceivePage() {
  const [formKey, setFormKey] = useState(0);
  return <ReceiveForm key={formKey} onRegistered={() => setFormKey(k => k + 1)} />;
}

function ReceiveForm({ onRegistered }: { onRegistered: () => void }) {
  const router = useRouter();
  const me = useCurrentUser();
  const [target, setTarget] = useState<Target | null>(null);
  const [saving, setSaving] = useState(false);
  const [reading, setReading] = useState(false);
  const [head, setHead] = useState({
    work_order_number: '', customer_label: '', site_label: '',
    request_date: '', delivery_date: '',
  });
  const [rows, setRows] = useState<Row[]>([{ ...EMPTY }]);
  /** 문서 맨 밑 합계 — 엑셀에서 오거나, 종이를 보고 친다 */
  const [printedTotal, setPrintedTotal] = useState<{ quantity: string; area_m2: string }>({
    quantity: '', area_m2: '',
  });
  /** 엑셀에서 온 소계. 손으로 칠 때는 비어 있다 (합계만 대조한다) */
  const [subtotals, setSubtotals] = useState<WorkOrderInput['printed_subtotals']>([]);
  const [fromExcel, setFromExcel] = useState(false);
  /** 생산 공장 — 오창공장(기본) 또는 외주 업체 (2026-11-02 요청) */
  const [site, setSite] = useState<SiteValue>({ site: 'ochang', partnerId: '' });
  /** 어느 발주서에서 나온 건가 (선택) — 저장할 때 그 발주서에 붙인다 */
  const [poId, setPoId] = useState('');
  /** 읽은 파일 — PDF(머리글) · 엑셀(품목) 둘 다 올렸는지 보여 준다 */
  const [loaded, setLoaded] = useState<{ pdf?: string; excel?: string }>({});
  /** ?edit= 로 연 작업의뢰서 — 등록이 아니라 수정이다 (2026-11-06 회의) */
  const [editId, setEditId] = useState<string | null>(null);
  /** 수정 확인 창 — 같은 번호를 다시 올렸거나 화면에서 고쳤을 때 무엇이 바뀌는지 */
  const [revision, setRevision] = useState<{ id: string; plan: RevisionPlan } | null>(null);
  /**
   * 표의 품목이 어디서 왔나 — 빈 표 · 손으로 친 것 · 파일 · 등록된 의뢰서(수정).
   * 새 파일은 파일 · 등록된 품목을 바로 갈아 끼우고, 손으로 친 것만 확인을 받는다 (./file-load.ts, 2026-11-10 점검)
   */
  const [rowsOrigin, setRowsOrigin] = useState<RowsOrigin>(EMPTY_ORIGIN);
  // 파일을 읽는 동안(서버 왕복) 사람이 표를 고쳤을 수 있다 — 적용할 때는 그 순간의 값을 본다
  const live = useRef({ rows, rowsOrigin, head });
  useEffect(() => { live.current = { rows, rowsOrigin, head }; });
  // 파일을 상자에 끌어다 놓아도 고른 것과 똑같이 (2026-11-02 피드백)
  const { dragging, dropProps } = useFileDrop({
    onFiles: (files) => void handleFiles(files), accept: '.xlsx,.xls,.csv,.pdf', disabled: reading,
  });

  // ?po=&pkg= — 발주 건에서 왔으면 그 건을 알아 두고, 업체 · 현장을 미리 채운다
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const po = q.get('po');
    if (!po) return;
    fetch(`/api/purchase-orders/${po}`)
      .then(r => (r.ok ? r.json() : null))
      .then(j => {
        if (!j) return;
        const d = j.data;
        setTarget({ po: d, pkg: d.packages.find((p: { id: string }) => p.id === q.get('pkg')) ?? null });
        setPoId(d.id);
        setHead(h => ({
          ...h,
          customer_label: h.customer_label || d.customer_name || '',
          site_label: h.site_label || d.site_name || '',
        }));
      })
      .catch(() => {});
  }, []);

  // ?edit= — 등록한 의뢰서를 표에 불러온다. 고친 뒤 저장하면 바뀐 줄만 적용한다
  useEffect(() => {
    const edit = new URLSearchParams(window.location.search).get('edit');
    if (!edit) return;
    // 늦게 온 응답이 사람이 고친 표를 덮어쓰지 않게 — 화면이 다시 그려지면 앞선 요청의 결과는 버린다
    let stale = false;
    fetch(`/api/work-orders/${edit}`)
      .then(r => (r.ok ? r.json() : null))
      .then(j => {
        if (stale) return;
        if (!j) { toast.error('작업의뢰서를 불러오지 못했습니다.'); return; }
        setEditId(edit);
        setHead({
          work_order_number: j.head.work_order_number ?? '',
          customer_label: j.head.customer_label ?? '',
          site_label: j.head.site_label ?? '',
          request_date: j.head.request_date ?? '',
          delivery_date: j.head.delivery_date ?? '',
        });
        const items = j.items as { item_no: number | null; product_name: string; width_mm: number; height_mm: number; quantity: number; area_m2: number | null; remark: string | null }[];
        setRows(items.map((item, i) => ({
          no: item.item_no ?? '',
          product_name: i === 0 || item.product_name !== items[i - 1].product_name ? item.product_name : '',
          width_mm: item.width_mm,
          height_mm: item.height_mm,
          quantity: item.quantity,
          area_m2: item.area_m2 ?? '',
          remark: item.remark ?? '',
        })));
        setRowsOrigin({ kind: 'db', name: j.head.work_order_number ?? '', edited: false });
      })
      .catch(() => toast.error('작업의뢰서를 불러오지 못했습니다.'));
    return () => { stale = true; };
  }, []);

  /**
   * 올린 파일을 읽어 표 · 머리글을 **다 읽은 뒤 한 번에** 바꾼다.
   *
   * 기본은 PDF 하나다(머리글 + 품목이 다 있다, 2026-11-09). 엑셀은 안내하지 않지만 올리면 읽는다 —
   * 엑셀과 PDF 를 **한 번에 같이** 놓으면 품목은 엑셀 것(PDF 와 같은 값이다), 머리글은 PDF 것을 쓴다.
   * 예전에는 둘을 동시에 돌리면 늦게 끝난 쪽이 표를 덮어서 '엑셀 먼저, PDF 나중' 순서를 고정했었다 — 지금도 그 순서로 읽고,
   * 표에는 둘 다 읽은 뒤 한 번만 적용한다.
   *
   * 2026-11-10 점검: 예전에는 표에 품목이 이미 있으면 새 PDF 는 머리글만 바꿨다(`fillItems: !itemsFilled`) —
   * 2090 다음에 2573 을 올리면 머리글은 2573, 품목 · 소계 · 합계는 2090 이 남고 검산은 2090 을 2090 과 맞춰 초록이 떴다.
   * 수정 화면에서 고친 ERP 파일을 다시 올려도 품목이 안 바뀌었다. 이제 새 파일의 품목이 이전 파일 · 등록된 품목을 갈아 끼운다.
   */
  async function handleFiles(files: File[]) {
    const batch = pickBatch(files);
    if ('error' in batch) { toast.error(batch.error); return; }
    if (!batch.pdf && !batch.excel) return;

    setReading(true);
    try {
      const excel = batch.excel ? await readExcel(batch.excel) : null;
      const pdf = batch.pdf ? await readPdf(batch.pdf) : null;
      if (!excel && !pdf) return;
      applyFiles({
        excel: excel && batch.excel ? { parsed: excel, name: batch.excel.name } : null,
        pdf: pdf && batch.pdf ? { parsed: pdf, name: batch.pdf.name } : null,
      });
    } finally {
      setReading(false);
    }
  }

  /** ERP 가 뽑은 PDF 를 서버에서 읽는다 — 글자가 박혀 있어 그대로 읽힌다. 못 읽으면 알리고 null */
  async function readPdf(file: File): Promise<ParsedPdf | null> {
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch('/api/work-orders/pdf', { method: 'POST', body: form });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error ?? 'PDF 를 읽지 못했습니다.');
        return null;
      }
      const parsed = json.data as ParsedPdf;
      // 글자는 있는데 작업의뢰서 모양이 아니다 — 다른 PDF 를 올렸을 때
      if (Object.values(parsed.head).filter(Boolean).length === 0 && parsed.items.length === 0) {
        toast.error('작업의뢰서 내용을 찾지 못했습니다. ERP에서 출력한 작업의뢰서 PDF가 맞는지 확인하세요.');
        return null;
      }
      return parsed;
    } catch {
      toast.error('PDF 를 읽지 못했습니다.');
      return null;
    }
  }

  /** ERP 엑셀을 읽는다. 머리글은 엑셀에 없어서 PDF 나 사람이 채운다. 못 읽으면 알리고 null */
  async function readExcel(file: File): Promise<ParsedWorkOrder | null> {
    try {
      // xlsx · xls · csv (csv 는 한글 인코딩을 가려 읽는다)
      const wb = await readWorkbookFile(file);
      const ws = wb.Sheets[wb.SheetNames[0]];
      const sheet = XLSX.utils.sheet_to_json<unknown[]>(ws, {
        header: 1, defval: null, raw: true,
      });
      const parsed = parseWorkOrderSheet(sheet);
      if (parsed.items.length === 0) {
        toast.error(parsed.warnings[0] ?? '작업의뢰서 표를 찾지 못했습니다.');
        return null;
      }
      parsed.warnings.forEach((w) => toast.warning(w));
      return parsed;
    } catch {
      toast.error('엑셀을 읽지 못했습니다. ERP 에서 다운로드한 파일이 맞는지 확인하세요.');
      return null;
    }
  }

  /** 읽은 파일을 표 · 머리글 · 검산 칸에 적용한다. 무엇을 바꿨는지 알린다 */
  function applyFiles({ excel, pdf }: {
    excel: { parsed: ParsedWorkOrder; name: string } | null;
    pdf: { parsed: ParsedPdf; name: string } | null;
  }) {
    const now = live.current;
    const h = pdf?.parsed.head ?? null;
    const fileNumber = h?.work_order_number?.trim() || null;
    const shownNumber = now.head.work_order_number.trim();

    // 수정 중인 의뢰서와 번호가 다른 파일 — 의뢰번호(수정 대상)는 바꾸지 않는다
    if (editId && isOtherNumber(shownNumber, fileNumber)) {
      const ok = window.confirm(
        `업로드한 파일은 의뢰번호 ${fileNumber} 입니다.\n지금 수정 중인 작업의뢰서는 ${shownNumber} 입니다.\n\n`
        + `그래도 이 파일의 품목 · 업체명 · 현장명 · 날짜로 변경하시겠습니까?\n(의뢰번호는 ${shownNumber} 그대로 둡니다)`);
      if (!ok) { toast.info('파일 내용을 적용하지 않았습니다.'); return; }
    }

    // 품목은 엑셀 > PDF. 같이 놓았는데 둘이 다르면 다른 의뢰서를 섞어 놓은 것일 수 있다
    const doc = excel ?? (pdf && pdf.parsed.items.length > 0 ? pdf : null);
    if (excel && pdf && pdf.parsed.items.length > 0 && !sameItems(excel.parsed.items, pdf.parsed.items)) {
      toast.warning(`엑셀(${excel.name})과 PDF(${pdf.name})의 품목이 다릅니다 — 같은 작업의뢰서인지 확인하세요. 품목은 엑셀 기준으로 입력했습니다.`, { duration: 15000 });
    }

    const prevRows = now.rows.filter(hasContent);
    const prevItems = now.rows
      .filter((r) => r.width_mm && r.height_mm && r.quantity)
      .map((r) => ({ width_mm: Number(r.width_mm), height_mm: Number(r.height_mm), quantity: Number(r.quantity) }));
    let itemsApplied = false;
    let replaced: string | null = null;

    if (doc) {
      const p = doc.parsed;
      const keepHand = needsHandConfirm(now.rowsOrigin, prevRows.length) && !window.confirm(
        `표에 직접 ${now.rowsOrigin.kind === 'hand' ? '입력한' : '수정한'} 품목 ${prevRows.length}행이 있습니다.\n${doc.name} 의 품목 ${p.items.length}행으로 변경하시겠습니까?\n\n`
        + `[취소] 를 누르면 표는 그대로 두고 의뢰 정보와 문서의 소계 · 합계만 채웁니다.`);
      if (keepHand) {
        // 사람이 친 품목을 이 문서의 소계 · 합계와 대조한다
        if (p.printed_total) {
          setSubtotals(p.printed_subtotals);
          setPrintedTotal({ quantity: String(p.printed_total.quantity), area_m2: String(p.printed_total.area_m2) });
          setFromExcel(true);
        }
      } else {
        if (!sameItems(prevItems, p.items)) replaced = replacedLabel(now.rowsOrigin, prevRows.length);
        setRows(toRows(p.items));
        setSubtotals(p.printed_subtotals);
        setPrintedTotal({
          quantity: p.printed_total ? String(p.printed_total.quantity) : '',
          area_m2: p.printed_total ? String(p.printed_total.area_m2) : '',
        });
        setFromExcel(true);
        setRowsOrigin({ kind: 'file', name: doc.name, edited: false });
        itemsApplied = true;
      }
    } else if (pdf && now.rowsOrigin.kind !== 'empty' && prevRows.length > 0) {
      // 머리글만 있는 PDF — 품목은 그대로라 다른 의뢰서의 품목이 남았을 수 있다
      toast.warning(`${pdf.name} 에서 품목을 읽지 못했습니다 — 표의 품목은 그대로입니다. 이 의뢰서의 품목이 맞는지 확인하세요.`, { duration: 15000 });
    }

    // 다른 의뢰서로 바뀌면 새 파일에 없는 칸은 비운다 — 앞 의뢰서의 납품일 같은 값이 남지 않게
    const numberChanged = !editId && isOtherNumber(shownNumber, fileNumber);
    if (h) {
      setHead((prev) => {
        const pick = (v: string | null, old: string) => v ?? (numberChanged ? '' : old);
        return {
          work_order_number: editId ? prev.work_order_number : (fileNumber ?? prev.work_order_number),
          customer_label: pick(h.customer_label, prev.customer_label),
          site_label: pick(h.site_label, prev.site_label),
          request_date: pick(h.request_date, prev.request_date),
          delivery_date: pick(h.delivery_date, prev.delivery_date),
        };
      });
    }
    const excelCustomer = excel?.parsed.customer_label;
    if (excelCustomer) setHead((x) => ({ ...x, customer_label: x.customer_label || excelCustomer }));

    setLoaded((l) => ({
      pdf: pdf ? pdf.name : l.pdf,
      excel: itemsApplied ? excel?.name : l.excel,
    }));

    const filled = h ? Object.values(h).filter(Boolean).length : 0;
    const got = [
      ...(h ? [`의뢰 정보 ${filled}칸`] : []),
      ...(itemsApplied && doc ? [`품목 ${doc.parsed.items.length}행`] : []),
    ].join('과 ');
    const notes = [
      ...(numberChanged ? [`의뢰번호가 변경되었습니다 (${shownNumber} → ${fileNumber}).`] : []),
      ...(replaced ? [`${replaced}은 이 파일의 품목으로 변경했습니다.`] : []),
    ];
    if (got) toast.success([`${got}을 읽었습니다.`, ...notes].join(' '), notes.length ? { duration: 10000 } : undefined);
  }

  const names = useMemo(() => resolveNames(rows), [rows]);
  // 품목 번호 — 종이에 찍힌 NO 그대로 (줄을 지우거나 빈칸이 있어도 다른 줄 번호는 안 바뀐다).
  // 수정할 때는 ERP 처럼 줄이 빠지면 뒤 번호가 당겨진다 (2026-11-06 회의 "2 · 3 · 4번이 없어지면 5번이 2번")
  const numbers = useMemo(() => (editId ? rows.map((_, i) => i + 1) : numberRows(rows)), [rows, editId]);
  const countedQty = rows.reduce((s, r) => s + (Number(r.quantity) || 0), 0);
  const countedArea = Math.round(rows.reduce((s, r) => s + areaOf(r), 0) * 100) / 100;

  /** 저장·검산에 쓰는 행 — 규격·수량이 찬 것만, 품명은 상속 적용 */
  const filledItems = rows
    .map((row, idx) => ({ row, name: names[idx], no: numbers[idx] }))
    .filter(({ row }) => row.width_mm && row.height_mm && row.quantity)
    .map(({ row, name, no }) => ({
      no,
      product_name: name,
      width_mm: Number(row.width_mm),
      height_mm: Number(row.height_mm),
      quantity: Number(row.quantity),
      area_m2: areaOf(row),
      remark: row.remark || null,
    }));

  const check: ScanCheck | null = useMemo(() => {
    if (!printedTotal.quantity && !printedTotal.area_m2) return null;
    const input: WorkOrderInput = {
      items: filledItems,
      // 엑셀로 받으면 소계까지 있어 어느 블록이 어긋났는지 짚어 준다
      printed_subtotals: subtotals,
      printed_total: {
        quantity: Number(printedTotal.quantity) || 0,
        area_m2: Number(printedTotal.area_m2) || 0,
      },
    };
    return verifyScan(input);
  }, [filledItems, printedTotal, subtotals]);

  // 면적이 규격 · 수량과 안 맞는 줄 — 계산은 늘 했는데 어디에도 안 보였다. 경고만, 저장은 막지 않는다 (2026-11-10 점검)
  const rowWarnings = useMemo(
    () => verifyScan({ items: filledItems, printed_subtotals: [], printed_total: null }).row_warnings,
    [filledItems],
  );
  const warnByNo = useMemo(() => new Map(rowWarnings.map((w) => [w.no, w])), [rowWarnings]);

  function addRow() {
    setRows((prev) => [...prev, { ...EMPTY }]);
  }

  /**
   * 마지막 행의 비고에서 Enter 를 누르면 다음 행이 생기고 거기로 넘어간다.
   * 14행을 치면서 매번 `행 추가` 를 마우스로 누르게 하면 안 된다.
   */
  function handleKeyDown(e: React.KeyboardEvent, idx: number, isLastCell: boolean) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (isLastCell && idx === rows.length - 1) addRow();
    // 다음 행의 같은 칸으로. 새 행은 렌더 후에 잡힌다.
    const cell = (e.target as HTMLElement).dataset.cell;
    requestAnimationFrame(() => {
      const next = document.querySelector<HTMLInputElement>(
        `[data-row="${idx + 1}"][data-cell="${cell}"]`
      );
      next?.focus();
    });
  }

  function setCell(idx: number, key: keyof Row, value: string) {
    setRowsOrigin(markEdited);
    setRows((prev) =>
      prev.map((row, i) => {
        if (i !== idx) return row;
        if (key === 'product_name' || key === 'remark') return { ...row, [key]: value };
        // 규격 · 수량을 고치면 면적을 다시 계산한다 (회의: 수량이 줄면 면적도 준다)
        return { ...row, [key]: value === '' ? '' : Number(value), area_m2: '' };
      })
    );
  }

  /**
   * 지금까지 친 행을 통째로 한 벌 더 붙인다 (外피 → 內피).
   *
   * 복층유리라 두 블록의 규격·수량이 같다 — 우미 26-1952 는 1~6행과 7~12행이
   * 완전히 같았다. 그래서 한 블록만 치고 복제한 뒤 품명 한 줄만 고치면 된다.
   *
   * 복제한 블록의 첫 행에만 품명을 남기고 나머지는 비운다.
   * 첫 행 품명을 內피 것으로 고치면 아래가 따라 바뀐다.
   */
  function duplicateAll() {
    const picked = rows
      .map((row, idx) => ({ row, name: names[idx] }))
      .filter(({ row }) => row.width_mm && row.height_mm && row.quantity);

    if (picked.length === 0) {
      toast.error('복제할 행이 없습니다. 규격과 수량을 먼저 입력하세요.');
      return;
    }

    setRowsOrigin(markEdited);
    setRows([
      ...rows,
      ...picked.map(({ row, name }, i) => ({
        ...row,
        no: '' as const,
        product_name: i === 0 ? name : '',
        // 外 ↔ 內 는 비고에서도 바뀐다
        remark: row.remark.replace('(外)', '(內)').replace('外', '內'),
      })),
    ]);
    toast.success(`${picked.length}행을 복제했습니다. 새 블록의 품명만 수정하세요.`);
  }

  async function suggestLink(workOrderId: string, number: string) {
    const res = await fetch(`/api/purchase-orders/suggest?work_order_id=${workOrderId}`).catch(() => null);
    if (!res?.ok) return;
    type Cand = { package_id: string; package_label: string; intake_number: string; site_name: string | null; ok: boolean; summary: string };
    const cands = ((await res.json()).data ?? []) as Cand[];
    const best = cands[0];
    if (!best) return;
    // 우리 ERP 엑셀과 규격 · 수량이 완전히 같은 포장이 딱 하나면 묻지 않고 잇는다 (2026-11-27 사용자 "판단할 수 있는 건 네가 해 줘야지").
    // 둘 이상이거나 비슷하기만 하면 지금처럼 권하기만 한다. 잘못 붙었으면 발주서 화면에서 해제한다.
    const exact = cands.filter(c => c.ok);
    if (exact.length === 1) {
      const only = exact[0];
      const r = await fetch('/api/purchase-orders/link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ package_id: only.package_id, work_order_id: workOrderId }),
      }).catch(() => null);
      const j = await r?.json().catch(() => ({}));
      if (r?.ok) {
        toast.success(`${number} 를 규격 · 수량이 같은 발주 ${only.intake_number}${only.site_name ? ` (${only.site_name})` : ''} · ${only.package_label} 에 자동으로 연결했습니다. 다른 발주서이면 발주서 화면에서 해제하십시오.`, { duration: 15000 });
        return;
      }
      toast.error(j?.error ?? '발주서에 자동으로 연결하지 못했습니다.');
    }
    toast.info(`${number} 는 발주 ${best.intake_number}${best.site_name ? ` (${best.site_name})` : ''} · ${best.package_label} 에서 발행된 것으로 보입니다 — ${best.summary}`, {
      duration: 30000,
      action: {
        label: '연결',
        onClick: async () => {
          const r = await fetch('/api/purchase-orders/link', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ package_id: best.package_id, work_order_id: workOrderId }),
          });
          const j = await r.json().catch(() => ({}));
          if (r.ok) toast.success(`발주 ${best.intake_number} 에 연결했습니다 — ${j.data.summary}`);
          else toast.error(j.error ?? '연결하지 못했습니다.');
        },
      },
    });
  }

  /** 수정 내용을 받아 확인 창을 연다 */
  async function previewRevision(id: string) {
    const res = await fetch(`/api/work-orders/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      // 수정 화면(editId)이 아니라 등록 화면에서 문서를 올려 넘어온 경우 — MES 의뢰서면 문서 내용으로 채운다 (점검 P4)
      body: JSON.stringify({ items: filledItems, from_document: !editId }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) { toast.error(json.error ?? '수정 내용을 확인하지 못했습니다.'); return; }
    setRevision({ id, plan: json.plan as RevisionPlan });
  }

  async function applyRevision() {
    if (!revision) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/work-orders/${revision.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          apply: true,
          from_document: !editId,
          head: { ...head, request_date: head.request_date || null, delivery_date: head.delivery_date || null },
          items: filledItems,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(json.error ?? '수정하지 못했습니다.'); return; }
      toast.success(`작업의뢰서 ${head.work_order_number} 를 수정했습니다.`);
      // 등록 화면에서 이미 있는 번호를 올려 수정으로 넘어온 경우 — 수정(PUT)은 품목 · 의뢰 정보만 바꾼다.
      // 이 화면에서 고른 외주 · 발주서 연결이 조용히 버려지던 것을 알린다 (2026-11-10 점검)
      if (!editId) {
        const skipped = [
          ...(site.site === 'outsource' ? ['생산 공장(외주)'] : []),
          ...(poId ? ['발주서 연결'] : []),
        ];
        if (skipped.length > 0) {
          toast.warning(`${skipped.join(' · ')}은 이번 수정에 반영되지 않았습니다 — 이미 등록된 작업의뢰서라 원래 설정을 그대로 둡니다. `
            + `생산 공장은 작업의뢰서 화면에서, 발주서 연결은 발주서 화면의 '등록된 작업의뢰서에서 선택' 으로 하세요.`, { duration: 20000 });
        }
      }
      setRevision(null);
      if (me && hasPermission(me, 'production:view')) router.push(`/work-orders/${revision.id}`);
      else if (editId) router.push('/work-orders/receive');
      else onRegistered();
    } finally {
      setSaving(false);
    }
  }

  async function handleSave() {
    // 규격 · 수량 가운데 하나라도 빈 행은 말없이 빠져 14행을 넣고 13행이 저장됐고, 음수 수량도 그대로 들어갔다 (2026-11-16 점검 P17).
    // 저장하기 전에 그 행을 짚어 알린다 — 채우거나 행을 지워야 저장된다
    const at = (list: number[]) => list.slice(0, 8).map(i => `${i + 1}번째`).join(' · ') + (list.length > 8 ? ` 외 ${list.length - 8}행` : '');
    const focusRow = (i: number) => document.querySelector<HTMLInputElement>(`[data-row="${i}"][data-cell="q"]`)?.focus();
    const incomplete = rows.flatMap((r, i) => (hasContent(r) && !(r.width_mm && r.height_mm && r.quantity) ? [i] : []));
    if (incomplete.length > 0) {
      toast.error(`${at(incomplete)} 행의 규격 또는 수량이 비어 있습니다. 채우거나 그 행을 삭제한 뒤 저장하세요.`, { duration: 12000 });
      focusRow(incomplete[0]);
      return;
    }
    const wrong = rows.flatMap((r, i) => (r.width_mm && r.height_mm && r.quantity
      && (!(Number(r.width_mm) > 0) || !(Number(r.height_mm) > 0) || !Number.isInteger(Number(r.quantity)) || Number(r.quantity) <= 0) ? [i] : []));
    if (wrong.length > 0) {
      toast.error(`${at(wrong)} 행의 값이 올바르지 않습니다. 규격은 0보다 큰 수, 수량은 1 이상의 정수로 입력하세요.`, { duration: 12000 });
      focusRow(wrong[0]);
      return;
    }
    // 검산이 빨간데도 그냥 저장되던 것 — 어긋난 곳을 보여 주고 확인을 받는다 (2026-11-10 점검, lib/work-order/verify.ts)
    const mismatch = check ? mismatchLines(check) : [];
    if (mismatch.length > 0 && !window.confirm(
      `검산이 맞지 않습니다 — 표의 품목이 의뢰서의 소계 · 합계와 다릅니다.\n\n${mismatch.join('\n')}\n\n`
      + `누락된 행이나 오타가 없는지 확인하세요. 그래도 저장하시겠습니까?`)) return;

    if (editId) {
      setSaving(true);
      try { await previewRevision(editId); } finally { setSaving(false); }
      return;
    }
    if (site.site === 'outsource' && !site.partnerId) {
      toast.error('외주 업체를 선택하세요. 목록에 없으면 "업체 추가" 로 등록하세요.');
      return;
    }
    setSaving(true);
    try {
      const res = await fetch('/api/work-orders/from-scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...head,
          request_date: head.request_date || null,
          delivery_date: head.delivery_date || null,
          notes: null,
          production_site: site.site,
          outsource_partner_id: site.site === 'outsource' ? site.partnerId : null,
          items: filledItems,
        }),
      });
      const json = await res.json();
      // 같은 번호가 이미 있으면 수정본이다 — 바뀐 줄을 보여 주고 확인받는다 (새로 쌓이면 안 된다)
      if (res.status === 409 && json.id) {
        await previewRevision(json.id);
        return;
      }
      if (!res.ok) {
        toast.error(json.error ?? '저장하지 못했습니다.');
        return;
      }
      toast.success(`작업의뢰서 ${head.work_order_number} 를 등록했습니다.`);
      const workOrderId: string = json.data.id;

      // 발주 건의 포장에서 왔으면 바로 잇고 대조 결과를 보여 준 뒤 그 건으로 돌아간다
      if (target?.pkg && poId === target.po.id) {
        const linked = await fetch('/api/purchase-orders/link', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ package_id: target.pkg.id, work_order_id: workOrderId }),
        });
        const lj = await linked.json().catch(() => ({}));
        if (!linked.ok) toast.error(lj.error ?? '발주 건에 연결하지 못했습니다.');
        else if (lj.data.check.ok) toast.success(`${target.po.intake_number} · ${target.pkg.label} 에 연결 — ${lj.data.summary}`);
        else toast.warning(`${target.pkg.label} 에 연결했지만 ERP 엑셀과 다릅니다 — ${lj.data.summary}`, { duration: 15000 });
        router.push(`/purchase-orders/${target.po.id}`);
        return;
      }
      // 고른 발주서에 붙인다 — 우리 변환기로 만든 포장 중 규격이 맞는 곳이 있으면 거기, 없으면 발주서에 바로
      if (poId) {
        const linked = await fetch(`/api/purchase-orders/${poId}/direct-link`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ work_order_id: workOrderId }),
        });
        const lj = await linked.json().catch(() => ({}));
        if (!linked.ok) toast.error(lj.error ?? '발주서에 연결하지 못했습니다.');
        // 딱 맞는 포장이 없으면 가장 가까운 포장에 붙고 ok:false 가 온다 — 다른 곳을 경고로 (2026-11-10 점검)
        else if (lj.mode === 'package' && lj.ok === false) toast.warning(`발주서 ${lj.label}에 연결했지만 ERP 엑셀과 다릅니다 — ${lj.summary}`, { duration: 15000 });
        else toast.success(lj.mode === 'package' ? `발주서 ${lj.label}에 연결했습니다 — ${lj.summary}` : '선택한 발주서에 연결했습니다.');
        // 발주서 화면에서 왔으면 그리로 돌아간다
        if (target && target.po.id === poId) { router.push(`/purchase-orders/${poId}`); return; }
      } else {
        // 안 골랐으면 규격이 맞는 포장을 찾는다 — 완전히 같은 것이 딱 하나면 저절로 잇고, 아니면 권하기만 한다
        suggestLink(workOrderId, head.work_order_number);
      }
      // 갈 수 있는 화면으로 — 생산 입력 > 작업의뢰서 보기 > 이 화면에 남아 다음 의뢰서 올리기.
      // 예전에는 늘 생산 입력으로 보내서, 생산 권한이 없는 업무지원부는 '권한 없음' 화면을 봤다.
      if (me && hasPermission(me, 'production:input')) router.push(`/production/${workOrderId}`);
      else if (me && hasPermission(me, 'production:view')) router.push(`/work-orders/${workOrderId}`);
      else onRegistered();
    } catch {
      toast.error('저장하지 못했습니다.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <PageHeader
        back={editId ? { href: `/work-orders/${editId}`, label: '작업의뢰서로' } : undefined}
        title={editId ? `작업의뢰서 ${head.work_order_number} 수정` : '작업의뢰서 등록'}
        description={editId
          ? '수정할 내용을 표에서 변경하거나, 수정된 ERP 파일을 다시 업로드하세요. 저장 전에 변경 내용을 확인할 수 있으며 생산 기록은 유지됩니다.'
          : 'ERP 에서 다운로드한 작업의뢰서를 업로드하면 자동으로 입력됩니다. 엑셀과 PDF 를 함께 업로드하면 추가 입력이 필요 없습니다. 이미 등록된 의뢰번호를 업로드하면 수정으로 처리합니다.'}
        actions={!editId &&
          // 지난 것은 한 장씩 올리지 않고 ERP 목록 엑셀 하나로 한꺼번에
          <Link href="/work-orders/receive/import"
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-input bg-card px-4 text-sm font-semibold hover:bg-muted">
            <FileSpreadsheet className="h-4 w-4" />지난 작업의뢰서 일괄 가져오기
          </Link>
        }
      />

      {target && (
        <div className="rounded-xl border border-brand-600/30 bg-brand-50/70 px-4 py-3 text-sm">
          <p className="font-semibold text-brand-900">
            발주 {target.po.intake_number} · {[target.po.customer_name, target.po.site_name].filter(Boolean).join(' ')}
            {target.pkg && <> — 포장 <b>{target.pkg.label}</b> ({target.pkg.total_quantity}조)</>}
          </p>
          <p className="mt-0.5 text-muted-foreground">
            {target.pkg
              ? '저장하면 이 포장에 연결되고, ERP 업로드 엑셀과 규격 · 수량을 대조합니다.'
              : '저장하면 이 발주서에 바로 이어집니다.'}
          </p>
        </div>
      )}

      <Card>
        <CardHeader><StepTitle step={1}>파일 업로드</StepTitle></CardHeader>
        <CardContent>
          <label {...dropProps} className={cn('group block cursor-pointer rounded-xl border-2 border-dashed border-input bg-muted/30 p-5 transition-colors hover:border-brand-600 hover:bg-brand-50/40',
            dragging && 'border-brand-600 bg-brand-50')}>
            <div className="flex flex-col items-center gap-1 text-center">
              <span className="flex items-center gap-2 text-base font-bold">
                <Upload className="h-5 w-5 text-brand-800" />
                {reading ? '읽는 중입니다…' : dragging ? '여기에 놓으세요' : '작업의뢰서 PDF 업로드'}
              </span>
              <span className="text-sm text-muted-foreground">
                <b className="text-foreground">ERP에서 출력한 작업의뢰서 PDF 하나로</b> 의뢰번호 · 업체명 · 현장명 · 날짜와 품목 · 규격 · 수량 · 비고가 모두 입력됩니다.
                클릭하여 선택하거나 파일을 끌어다 놓으세요.
              </span>
            </div>
            <div className="mx-auto mt-4 max-w-md">
              <FileSlot kind="pdf" name={loaded.pdf} />
            </div>
            {(loaded.pdf || loaded.excel) && (
              <p className={cn('mt-3 text-center text-sm font-semibold', loaded.pdf ? 'text-success' : 'text-foreground')}>
                {loaded.pdf
                  ? 'PDF를 읽었습니다. 아래 내용을 확인한 뒤 등록하세요.'
                  : '품목을 읽었습니다. 의뢰번호 · 업체명 · 현장명 · 날짜는 직접 입력하거나 작업의뢰서 PDF를 업로드하세요.'}
                {loaded.excel && <span className="block text-xs font-normal text-muted-foreground">엑셀 {loaded.excel} 도 읽었습니다 — 품목은 엑셀 기준</span>}
              </p>
            )}
            <input type="file" accept=".pdf,.xlsx,.xls,.csv" multiple className="hidden"
              disabled={reading}
              onChange={(e) => {
                // PDF 하나가 기본. 엑셀도 받는다(안내는 안 한다) — 같이 올려도 된다
                handleFiles(Array.from(e.target.files ?? []));
                e.target.value = '';
              }} />
          </label>
          <p className="mt-3 text-center text-sm text-muted-foreground">
            파일이 없으면 아래 표에 직접 입력해도 됩니다 —
            면적은 자동으로 계산되고, <b>Enter</b> 로 다음 행이 생깁니다.
            품명이 같은 행은 비워 두면 위 품명이 그대로 적용됩니다.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><StepTitle step={2}>의뢰 정보</StepTitle></CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="의뢰번호" placeholder="26-2286" value={head.work_order_number} disabled={!!editId}
            onChange={(v) => setHead({ ...head, work_order_number: v })} />
          <Field label="업체명" value={head.customer_label}
            onChange={(v) => setHead({ ...head, customer_label: v })} />
          <Field label="현장명" value={head.site_label}
            onChange={(v) => setHead({ ...head, site_label: v })} />
          <Field label="의뢰일자" type="date" value={head.request_date}
            onChange={(v) => setHead({ ...head, request_date: v })} />
          <Field label="납품일자" type="date" value={head.delivery_date}
            onChange={(v) => setHead({ ...head, delivery_date: v })} />
          {!editId && (
            <>
              <div className="space-y-1.5 sm:col-span-2 lg:col-span-3">
                <p className="text-[13px] font-semibold">연결할 발주서 <span className="font-normal text-muted-foreground">(선택)</span></p>
                <PoPicker value={poId} onChange={setPoId} siteHint={head.site_label} customerHint={head.customer_label} />
              </div>
              <div className="space-y-1.5 sm:col-span-2 lg:col-span-3">
                <p className="text-[13px] font-semibold">생산 공장</p>
                <ProductionSitePicker value={site} onChange={setSite} />
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-col gap-3 border-b sm:flex-row sm:items-center sm:justify-between">
          <StepTitle step={3}>
            품목 <span className="tabular font-normal text-muted-foreground">— {rows.length}행 · {countedQty.toLocaleString()}조 · {countedArea.toFixed(2)}M²</span>
          </StepTitle>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={duplicateAll}>
              <Copy /> 블록 복제
            </Button>
            <Button variant="outline" size="sm" onClick={() => setRows([...rows, { ...EMPTY }])}>
              <Plus /> 행 추가
            </Button>
          </div>
        </CardHeader>
        <CardContent className="overflow-x-auto p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-12 pl-5">No</TableHead>
                <TableHead className="min-w-56">품명</TableHead>
                <TableHead className="w-28">가로</TableHead>
                <TableHead className="w-28">세로</TableHead>
                <TableHead className="w-24">수량</TableHead>
                <TableHead className="w-28 text-right">면적(M²)</TableHead>
                <TableHead className="min-w-64">비고</TableHead>
                <TableHead className="w-14 pr-5" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row, idx) => (
                <TableRow key={idx}>
                  <TableCell className="tabular py-2 pl-5 text-muted-foreground" title={row.no === '' ? '직접 추가한 행 — 앞 번호에 이어 붙인 번호' : '작업의뢰서에 찍힌 번호'}>{numbers[idx]}</TableCell>
                  <TableCell className="py-2">
                    {/* 비우면 위 품명을 물려받는다. 뭘 물려받는지 흐리게 보여 준다 */}
                    <Input value={row.product_name} data-row={idx} data-cell="name"
                      placeholder={names[idx] || (idx === 0 ? '품명' : '')}
                      className={!row.product_name && names[idx] ? 'placeholder:text-foreground/45' : undefined}
                      onKeyDown={(e) => handleKeyDown(e, idx, false)}
                      onChange={(e) => setCell(idx, 'product_name', e.target.value)} />
                  </TableCell>
                  <TableCell className="py-2">
                    <Input type="number" className="text-right tabular" value={row.width_mm} data-row={idx} data-cell="w"
                      onKeyDown={(e) => handleKeyDown(e, idx, false)}
                      onChange={(e) => setCell(idx, 'width_mm', e.target.value)} />
                  </TableCell>
                  <TableCell className="py-2">
                    <Input type="number" className="text-right tabular" value={row.height_mm} data-row={idx} data-cell="h"
                      onKeyDown={(e) => handleKeyDown(e, idx, false)}
                      onChange={(e) => setCell(idx, 'height_mm', e.target.value)} />
                  </TableCell>
                  <TableCell className="py-2">
                    <Input type="number" className="text-right font-semibold tabular" value={row.quantity} data-row={idx} data-cell="q"
                      onKeyDown={(e) => handleKeyDown(e, idx, false)}
                      onChange={(e) => setCell(idx, 'quantity', e.target.value)} />
                  </TableCell>
                  {(() => {
                    const warn = row.width_mm && row.height_mm && row.quantity ? warnByNo.get(Number(numbers[idx])) : undefined;
                    return (
                      <TableCell className={cn('text-right tabular-nums text-muted-foreground', warn && 'font-semibold text-warning')}
                        title={warn ? `규격 · 수량으로 계산하면 ${warn.expected_area.toFixed(2)}M²` : undefined}>
                        {warn && <TriangleAlert className="mr-1 inline h-3.5 w-3.5 align-[-2px]" />}
                        {areaOf(row) ? areaOf(row).toFixed(2) : '—'}
                      </TableCell>
                    );
                  })()}
                  <TableCell className="py-2">
                    <Input value={row.remark} data-row={idx} data-cell="remark"
                      onKeyDown={(e) => handleKeyDown(e, idx, true)}
                      onChange={(e) => setCell(idx, 'remark', e.target.value)} />
                  </TableCell>
                  <TableCell className="py-2 pr-5">
                    <Button variant="destructive" size="icon-sm" title="행 삭제"
                      onClick={() => { setRowsOrigin(markEdited); setRows(rows.filter((_, i) => i !== idx)); }}>
                      <Trash2 />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {rowWarnings.length > 0 && (
            <p className="flex items-start gap-1.5 border-t border-warning/40 bg-warning-50 px-5 py-2.5 text-sm">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
              <span>
                <b>면적이 규격 · 수량으로 계산한 값과 다른 줄 {rowWarnings.length}개</b>
                {' — '}
                {rowWarnings.slice(0, 6).map((w) => `No.${w.no} ${w.printed_area.toFixed(2)} (계산 ${w.expected_area.toFixed(2)})`).join(' · ')}
                {rowWarnings.length > 6 && ` 외 ${rowWarnings.length - 6}줄`}.
                {' '}의뢰서에 그렇게 인쇄되어 있으면 그대로 두세요 — 저장은 가능합니다.
              </span>
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <StepTitle step={4}>
            검산 <span className="font-normal text-muted-foreground">
              — {fromExcel ? '업로드한 파일의 소계 · 합계와 대조합니다' : '의뢰서 하단 합계를 그대로 입력하세요'}
            </span>
          </StepTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {check && check.blocks.length > 0 && <BlockChecks check={check} />}
          <div className="grid gap-4 sm:grid-cols-2 max-w-md">
            <Field label="합계 수량" value={printedTotal.quantity}
              onChange={(v) => setPrintedTotal({ ...printedTotal, quantity: v })} />
            <Field label="합계 면적(M²)" value={printedTotal.area_m2}
              onChange={(v) => setPrintedTotal({ ...printedTotal, area_m2: v })} />
          </div>
          {check?.total && <TotalCheck check={check} counted={{ qty: countedQty, area: countedArea }} />}
        </CardContent>
      </Card>

      {/* 저장 막대 — 표가 길어도 화면 아래에 붙어 있다 */}
      <div className="sticky bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-10 pb-1 md:bottom-0">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card/95 px-5 py-3.5 shadow-lg backdrop-blur">
          <p className="tabular text-sm">
            <b className="text-foreground">{head.work_order_number || '의뢰번호 없음'}</b>
            <span className="text-muted-foreground"> · {countedQty.toLocaleString()}조 · {countedArea.toFixed(2)}M²</span>
          </p>
          <Button onClick={handleSave} disabled={saving} size="lg" className="w-full sm:w-auto">
            <Save />
            {saving ? '저장 중…' : editId ? '수정 내용 확인' : '등록 후 생산실적 입력'}
          </Button>
        </div>
      </div>

      {revision && (
        <RevisionDialog number={head.work_order_number} plan={revision.plan} busy={saving}
          onCancel={() => setRevision(null)} onApply={applyRevision} />
      )}
    </div>
  );
}

/** 올릴 파일 한 칸 — PDF 는 빨강, 엑셀은 초록. 읽었으면 파일 이름에 체크 */
function FileSlot({ kind, name }: { kind: 'pdf' | 'excel'; name?: string }) {
  const pdf = kind === 'pdf';
  const Icon = pdf ? FileText : FileSpreadsheet;
  return (
    <div className={cn('flex items-start gap-3 rounded-xl border-2 bg-card px-4 py-3 text-left',
      pdf ? 'border-destructive/40' : 'border-success/40', name && (pdf ? 'bg-destructive/5' : 'bg-success-50'))}>
      <span className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-white', pdf ? 'bg-destructive' : 'bg-success')}>
        <Icon className="h-5 w-5" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5 font-bold">
          <span className={pdf ? 'text-destructive' : 'text-success'}>{pdf ? 'PDF' : '엑셀'}</span>
          <span className="text-xs font-normal text-muted-foreground">{pdf ? '.pdf' : '.xlsx · .xls · .csv'}</span>
        </p>
        <p className="text-sm text-foreground/80">{pdf ? '의뢰 정보 · 품목 · 규격 · 수량 · 비고' : '품목 · 규격 · 수량 · 비고'} 자동 입력</p>
        <p className={cn('mt-1 flex items-center gap-1 truncate text-xs', name ? 'font-semibold text-foreground' : 'text-muted-foreground')}>
          {name ? <><CircleCheck className="h-3.5 w-3.5 shrink-0 text-success" />{name}</> : '미업로드'}
        </p>
      </div>
    </div>
  );
}

function Field({ label, value, onChange, type = 'text', placeholder, disabled }: {
  label: string; value: string; onChange: (v: string) => void; type?: string; placeholder?: string; disabled?: boolean;
}) {
  return (
    <div className="space-y-1.5">
      <label className="text-[13px] font-semibold">{label}</label>
      <Input type={type} value={value} placeholder={placeholder} disabled={disabled}
        onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

/** 품명 블록별 소계 대조 — 어긋난 블록을 짚어 준다 */
function BlockChecks({ check }: { check: ScanCheck }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>소계 구간</TableHead>
          <TableHead className="text-right">읽은 수량</TableHead>
          <TableHead className="text-right">의뢰서</TableHead>
          <TableHead className="text-right">읽은 면적(M²)</TableHead>
          <TableHead className="text-right">의뢰서</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {check.blocks.map((b, i) => (
          <TableRow key={i}>
            <TableCell className="max-w-72 truncate">
              {b.from_no}~{b.to_no} · {b.product_name}
            </TableCell>
            <TableCell className={`text-right tabular-nums ${b.quantity_ok ? '' : 'font-bold text-destructive'}`}>
              {b.counted.quantity}
            </TableCell>
            <TableCell className="text-right tabular-nums text-muted-foreground">{b.printed.quantity}</TableCell>
            <TableCell className={`text-right tabular-nums ${b.area_ok ? '' : 'font-bold text-destructive'}`}>
              {b.counted.area_m2.toFixed(2)}
            </TableCell>
            <TableCell className="text-right tabular-nums text-muted-foreground">{b.printed.area_m2.toFixed(2)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function TotalCheck({ check, counted }: {
  check: ScanCheck; counted: { qty: number; area: number };
}) {
  const ok = check.total!.quantity_ok && check.total!.area_ok;
  return (
    <div className={`rounded-xl border px-4 py-3.5 ${ok ? 'border-success/40 bg-success-50' : 'border-destructive/40 bg-destructive/5'}`}>
      <div className="flex items-center gap-2.5 font-bold">
        {ok ? (
          <><span className="flex h-7 w-7 items-center justify-center rounded-full bg-success text-white"><Check className="h-4 w-4" /></span> 합계가 맞습니다</>
        ) : (
          <><span className="flex h-7 w-7 items-center justify-center rounded-full bg-destructive text-white"><TriangleAlert className="h-4 w-4" /></span> 합계가 일치하지 않습니다 — 누락된 행이나 오타가 있습니다</>
        )}
      </div>
      {!ok && (
        <div className="text-sm mt-2 space-y-0.5 tabular-nums">
          {!check.total!.quantity_ok && (
            <div>수량 — 입력 {counted.qty} / 의뢰서 {check.total!.printed.quantity}
              {' '}(차이 {counted.qty - check.total!.printed.quantity})</div>
          )}
          {!check.total!.area_ok && (
            <div>면적 — 입력 {counted.area.toFixed(2)} / 의뢰서 {check.total!.printed.area_m2.toFixed(2)}</div>
          )}
        </div>
      )}
    </div>
  );
}
