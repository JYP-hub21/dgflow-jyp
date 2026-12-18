'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import * as XLSX from 'xlsx';
import { toast } from 'sonner';
import { readWorkbookFile } from '@/lib/excel/read-file';
import { useFileDrop } from '@/components/ui/file-drop';
import { AlertTriangle, CheckCircle2, FileSpreadsheet, Loader2, Upload } from 'lucide-react';
import PageHeader from '@/components/layout/PageHeader';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { chipClass } from '@/components/ui/chip';
import { cn } from '@/lib/utils';
import {
  importPlan, parseErpOrderList, remainingStatusOf, type ErpListOrder, type ErpListParse, type ImportOptions, type RemainingStatus,
} from '@/lib/work-order/erp-list';

/**
 * 지난 작업의뢰서 한꺼번에 가져오기 — ERP 가 뽑아 준 작업의뢰서 목록 엑셀(한 줄 = 품목 하나).
 *
 * 앞으로는 의뢰서 한 장씩 엑셀 + PDF 로 등록하지만, 지난 것을 한 장씩 올리는 건 무리라서
 * ERP 목록 엑셀 하나를 읽어 의뢰번호별로 묶어 넣는다 (2026-10-30 요청).
 * 1) 파일을 고르면 브라우저에서 읽어 미리 보여 준다 — 아직 아무것도 저장하지 않는다
 * 2) 이미 등록된 의뢰번호를 확인해 건너뛸 것을 표시한다
 * 3) 출고 수량 · 잔여 의뢰서를 어떻게 넣을지 고른 뒤 '가져오기' — 나눠서 보낸다
 *
 * 2026-11-13 회의: "완료로 보관하면 생산은 완료되는데 납품은 남는다" → 출고 수량을 납품 기록으로도 남길지 고르고,
 * "중간에 몇 개만 진행 중으로" → 잔여가 남은 의뢰서는 목록에서 하나씩 완료 / 진행 중을 바꿀 수 있다.
 * 2026-12-18 이사님: MES 생산계획 엑셀(품목명 · 순서 · 합계 : 수량 · 작업시작일 · 동)도 이 화면으로 올린다 — 읽는 규칙은 lib/work-order/erp-list.ts.
 * 피벗에서 겹친 같은 품목 줄은 한 번만 넣고, 같은 순서인데 내용이 다른 줄 · 26-0001 꼴이 아닌 의뢰번호는 미리보기에서 알린다.
 */
const BATCH = 40;
const PREVIEW_ROWS = 50;

export default function ImportWorkOrdersPage() {
  const [fileName, setFileName] = useState('');
  const [parsed, setParsed] = useState<ErpListParse | null>(null);
  const [existing, setExisting] = useState<Set<string> | null>(null);
  /** MES 생산실적으로 만든 의뢰서 — 건너뛰지 않고 ERP 내용(의뢰일 · 납기 · 품명 · 수량 · 빠진 품목)으로 채운다. 생산 기록은 그대로 */
  const [mesMade, setMesMade] = useState<Set<string>>(new Set());
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const [producedFromShipped, setProducedFromShipped] = useState(true);
  const [deliveredFromShipped, setDeliveredFromShipped] = useState(true);
  const [remainingStatus, setRemainingStatus] = useState<RemainingStatus | null>(null);
  /** 의뢰서마다 따로 고른 잔여분 처리 (의뢰번호 → 상태) */
  const [statusByOrder, setStatusByOrder] = useState<Record<string, RemainingStatus>>({});
  const [onlyRemaining, setOnlyRemaining] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<{ created: number; merged: number; items: number; deliveries: number; skipped: number } | null>(null);

  // 파일을 카드에 끌어다 놓아도 고른 것과 똑같이 (2026-11-02 피드백)
  const { dragging, dropProps } = useFileDrop({
    onFiles: (files) => void onFile(files[0]), accept: '.xlsx,.xls,.csv', multiple: false, disabled: reading,
  });

  async function onFile(file: File) {
    setReading(true);
    setError('');
    setParsed(null);
    setExisting(null);
    setResult(null);
    setStatusByOrder({});
    setFileName(file.name);
    try {
      const wb = await readWorkbookFile(file, { cellDates: true });
      // 의뢰번호 · 품명 머리가 있는 시트를 고른다 (없으면 첫 시트)
      let best: ErpListParse | null = null;
      for (const name of wb.SheetNames) {
        const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, defval: '', raw: true });
        const p = parseErpOrderList(rows);
        if (!best || p.itemCount > best.itemCount) best = p;
      }
      if (!best || best.headerRow === 0) throw new Error('의뢰번호 · 품명(품목명) 칸이 있는 표를 찾지 못했습니다. ERP 작업의뢰서 목록이나 MES 생산계획 엑셀인지 확인하세요.');
      if (best.missingColumns.length > 0) throw new Error(`필요한 칸이 없습니다: ${best.missingColumns.join(', ')}`);
      if (best.orders.length === 0) throw new Error('가져올 작업의뢰서가 없습니다.');
      setParsed(best);
      const res = await fetch('/api/work-orders/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'check', numbers: best.orders.map(o => o.work_order_number) }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || '등록 여부를 확인하지 못했습니다.');
      setExisting(new Set(body.existing as string[]));
      setMesMade(new Set((body.mes ?? []) as string[]));
    } catch (e) {
      setError(e instanceof Error ? e.message : '파일을 읽지 못했습니다.');
    } finally {
      setReading(false);
    }
  }

  const fresh = useMemo(() => (parsed && existing ? parsed.orders.filter(o => !existing.has(o.work_order_number)) : []), [parsed, existing]);
  const options: ImportOptions | null = remainingStatus
    ? { producedFromShipped, deliveredFromShipped: producedFromShipped && deliveredFromShipped, remainingStatus, statusByOrder }
    : null;
  const plan = useMemo(() => {
    if (!options) return null;
    const count = { pending: 0, in_progress: 0, completed: 0, deliveredQty: 0 };
    for (const o of fresh) {
      const pl = importPlan(o, options);
      count[pl.status]++;
      count.deliveredQty += pl.delivered.reduce((s, n) => s + n, 0);
    }
    return count;
  }, [fresh, options?.producedFromShipped, options?.deliveredFromShipped, options?.remainingStatus, statusByOrder]); // eslint-disable-line react-hooks/exhaustive-deps

  /** 목록에서 한 의뢰서의 잔여분 처리를 바꾼다 — 전체 기본값과 같아지면 따로 고른 표시를 지운다 */
  function setOrderStatus(number: string, next: RemainingStatus) {
    setStatusByOrder(prev => {
      const copy = { ...prev };
      if (next === remainingStatus) delete copy[number]; else copy[number] = next;
      return copy;
    });
  }

  const dates = parsed?.orders.map(o => o.request_date).filter(Boolean).sort() as string[] | undefined;
  const withRemaining = fresh.filter(o => o.remaining > 0).length;
  const listed = !parsed ? [] : onlyRemaining ? fresh.filter(o => o.remaining > 0) : parsed.orders;
  const overridden = fresh.filter(o => o.remaining > 0 && statusByOrder[o.work_order_number]).length;

  async function runImport() {
    if (!options || fresh.length === 0) return;
    const mesCount = fresh.filter(o => mesMade.has(o.work_order_number)).length;
    if (!window.confirm(`새 작업의뢰서 ${fresh.length - mesCount}건${mesCount > 0 ? `과 MES 생산실적으로 만든 의뢰서 ${mesCount}건(ERP 내용으로 채움, 생산 기록 유지)` : ''}을 시스템에 등록합니다. 계속하시겠습니까?`)) return;
    setProgress({ done: 0, total: fresh.length });
    setError('');
    let created = 0, merged = 0, items = 0, deliveries = 0, skipped = 0;
    try {
      for (let i = 0; i < fresh.length; i += BATCH) {
        const batch = fresh.slice(i, i + BATCH);
        const res = await fetch('/api/work-orders/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'commit', orders: batch, options }),
        });
        const body = await res.json();
        if (!res.ok) throw new Error(body.error || '가져오지 못했습니다.');
        created += body.created ?? 0;
        merged += body.merged ?? 0;
        items += body.items ?? 0;
        deliveries += body.deliveries ?? 0;
        skipped += (body.skipped ?? []).length;
        setProgress({ done: Math.min(fresh.length, i + BATCH), total: fresh.length });
      }
      setResult({ created, merged, items, deliveries, skipped });
      setMesMade(new Set());
      setExisting(prev => new Set([...(prev ?? []), ...fresh.map(o => o.work_order_number)]));
      toast.success(`작업의뢰서 ${created}건을 가져왔습니다.`);
    } catch (e) {
      setError(`${e instanceof Error ? e.message : '가져오지 못했습니다.'} — 그때까지 ${created}건은 들어갔습니다. 다시 누르면 들어간 것은 건너뜁니다.`);
    } finally {
      setProgress(null);
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <PageHeader
        back={{ href: '/work-orders/receive', label: '작업의뢰서 등록' }}
        title="지난 작업의뢰서 가져오기"
        description="ERP 작업의뢰서 목록이나 MES 생산계획 엑셀(한 줄에 품목 하나)을 업로드하면 의뢰번호별로 묶어 일괄 등록합니다. 파일을 선택하면 먼저 미리보기를 표시하고, 확인 후 등록합니다."
      />

      {/* 1. 파일 — 카드에 끌어다 놓아도 된다 */}
      <Card {...dropProps} className={cn('border-2 border-dashed border-transparent transition-colors', dragging && 'border-brand-600 bg-brand-50')}>
        <CardContent className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-brand-50 text-brand-800"><FileSpreadsheet className="h-5 w-5" /></span>
            <div>
              <p className="font-semibold">{fileName || 'ERP 작업의뢰서 목록 엑셀'}</p>
              <p className="text-xs text-muted-foreground">xlsx · xls · csv — 의뢰번호 · 품명(품목명) · 가로 · 세로 · 수량(주문수량 · 합계 : 수량) 칸이 있어야 합니다</p>
              <p className="mt-0.5 text-xs font-medium text-brand-800">{dragging ? '여기에 놓으세요' : '파일을 이 영역에 끌어다 놓아도 됩니다'}</p>
            </div>
          </div>
          <label className={cn('inline-flex h-10 cursor-pointer items-center gap-2 rounded-lg bg-brand-800 px-4 text-sm font-semibold text-white hover:bg-brand-700', reading && 'pointer-events-none opacity-60')}>
            {reading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            {reading ? '읽는 중…' : parsed ? '다른 파일 선택' : '파일 선택'}
            <input type="file" accept=".xlsx,.xls,.csv" className="hidden"
              onChange={e => { const f = e.target.files?.[0]; if (f) void onFile(f); e.target.value = ''; }} />
          </label>
        </CardContent>
      </Card>

      {error && <p className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-2.5 text-sm font-medium text-destructive">{error}</p>}

      {parsed && (
        <>
          {/* 2. 미리보기 숫자 */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="작업의뢰서" value={`${parsed.orders.length.toLocaleString()}건`} sub={`품목 ${parsed.itemCount.toLocaleString()}줄`} />
            <Stat label="주문일" value={dates?.length ? `${dates[0].slice(5)} – ${dates[dates.length - 1].slice(5)}` : '-'} sub={dates?.length ? dates[0].slice(0, 4) + '년' : ''} />
            <Stat label="이미 등록됨" value={existing ? `${parsed.orders.filter(o => existing.has(o.work_order_number)).length}건` : '확인 중'}
              sub={mesMade.size > 0 ? `건너뜁니다 · MES 의뢰서 ${mesMade.size}건은 채웁니다` : '건너뜁니다'} />
            <Stat label="신규 등록 대상" value={`${fresh.length.toLocaleString()}건`} sub={`잔여 수량 있음 ${withRemaining}건`} strong />
          </div>
          {parsed.skipped.length > 0 && (
            <details className="rounded-lg border border-warning/40 bg-warning-50 px-4 py-2.5 text-sm">
              <summary className="cursor-pointer font-semibold">넣지 않는 줄 {parsed.skipped.length}개 — 내용이 비었거나 숫자가 아닙니다</summary>
              <ul className="mt-2 max-h-40 list-disc space-y-0.5 overflow-y-auto pl-5 text-xs text-muted-foreground">
                {parsed.skipped.slice(0, 200).map(s => <li key={s.row}>엑셀 {s.row}행 · {s.reason}</li>)}
              </ul>
            </details>
          )}
          {parsed.duplicates.length > 0 && (
            <details className="rounded-lg border bg-muted/40 px-4 py-2.5 text-sm">
              <summary className="cursor-pointer font-semibold">같은 품목이 두 번 나온 줄 {parsed.duplicates.length}개 — 한 번만 넣습니다</summary>
              <p className="mt-1 break-keep text-xs text-muted-foreground">의뢰번호 · 순서 · 품명 · 규격 · 수량 · 비고가 앞 줄과 같고 거래처 이름이나 날짜만 다른 줄입니다(피벗에서 겹친 줄). 두 번 넣으면 수량이 두 배가 됩니다.</p>
              <ul className="mt-2 max-h-40 list-disc space-y-0.5 overflow-y-auto pl-5 text-xs text-muted-foreground">
                {parsed.duplicates.slice(0, 200).map(d => <li key={d.row}>엑셀 {d.row}행 = {d.sameAs}행 · {d.work_order_number} 순서 {d.no}</li>)}
              </ul>
            </details>
          )}
          {parsed.conflicts.length > 0 && (
            <details className="rounded-lg border border-warning/40 bg-warning-50 px-4 py-2.5 text-sm">
              <summary className="cursor-pointer font-semibold">같은 순서인데 내용이 다른 품목 {parsed.conflicts.length}곳 — 둘 다 넣습니다, 확인이 필요합니다</summary>
              <p className="mt-1 break-keep text-xs text-muted-foreground">같은 의뢰번호 · 순서에 품명 · 규격 · 수량이 다른 줄이 있습니다. 다른 유리일 수도, 다시 계획하며 바뀐 것일 수도 있어 둘 다 넣습니다. 바뀐 계획이면 등록 뒤 앞의 품목을 지워 주세요.</p>
              <ul className="mt-2 max-h-40 list-disc space-y-0.5 overflow-y-auto pl-5 text-xs text-muted-foreground">
                {parsed.conflicts.slice(0, 200).map(c => <li key={`${c.work_order_number}|${c.no}`}>{c.work_order_number} 순서 {c.no} · 엑셀 {c.rows.join(' · ')}행</li>)}
              </ul>
            </details>
          )}
          {parsed.unusualNumbers.length > 0 && (
            <details className="rounded-lg border bg-muted/40 px-4 py-2.5 text-sm">
              <summary className="cursor-pointer font-semibold">26-0001 꼴이 아닌 의뢰번호 {parsed.unusualNumbers.length}건 — 적힌 그대로 따로 넣습니다</summary>
              <p className="mt-1 break-keep text-xs text-muted-foreground">2026-0388 · 026-1955 처럼 적힌 번호는 MES 에 26-0388 과 따로 등록된 것이라 합치지 않습니다. MES 생산실적도 같은 번호로 붙습니다.</p>
              <p className="tabular mt-2 max-h-32 overflow-y-auto break-all text-xs text-muted-foreground">{parsed.unusualNumbers.join(', ')}</p>
            </details>
          )}

          {/* 3. 가져오기 방식 */}
          <Card>
            <CardContent className="space-y-4">
              <p className="font-bold">가져오기 방식</p>
              <label className="flex cursor-pointer items-start gap-2.5 text-sm">
                <input type="checkbox" className="mt-0.5 h-5 w-5 accent-brand-800" checked={producedFromShipped}
                  onChange={e => setProducedFromShipped(e.target.checked)} />
                <span><b>출고 수량만큼 생산 완료로 처리</b><span className="block text-muted-foreground">전량 출고된 의뢰서는 완료로 등록됩니다.</span></span>
              </label>
              <label className={cn('flex cursor-pointer items-start gap-2.5 text-sm', !producedFromShipped && 'cursor-not-allowed opacity-50')}>
                <input type="checkbox" className="mt-0.5 h-5 w-5 accent-brand-800" disabled={!producedFromShipped}
                  checked={producedFromShipped && deliveredFromShipped} onChange={e => setDeliveredFromShipped(e.target.checked)} />
                <span>
                  <b>출고 수량을 납품 기록으로도 저장</b>
                  <span className="block break-keep text-muted-foreground">
                    전량 출고된 의뢰서는 <b className="font-semibold text-foreground">납품 완료</b>로 표시되고 납품 대기 목록에 남지 않습니다.
                    납품일은 ERP 목록의 납품일자(없으면 주문일)로 기록되며, 실제로 현장에 들어간 날과 다를 수 있습니다.
                  </span>
                </span>
              </label>
              <div className="space-y-2 text-sm">
                <p className="font-semibold">잔여가 남은 의뢰서 {withRemaining}건의 기본 처리</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Choice on={remainingStatus === 'archive'} onClick={() => setRemainingStatus('archive')}
                    title="완료로 보관 (권장)" desc="지난 기록으로만 보관합니다. 생산 현황 · 대시보드의 진행 중 목록에는 표시되지 않습니다." />
                  <Choice on={remainingStatus === 'active'} onClick={() => setRemainingStatus('active')}
                    title="진행 중으로 등록" desc="생산 현황에 잔여 수량과 함께 표시됩니다. 현재 생산 중인 의뢰서만 있는 경우 선택하세요." />
                </div>
                {remainingStatus && withRemaining > 0 && (
                  <p className="break-keep text-xs text-muted-foreground">
                    아래 목록에서 의뢰서마다 <b className="text-foreground">완료 / 진행 중</b>을 따로 바꿀 수 있습니다.
                    {overridden > 0 && <> 따로 고른 의뢰서 <b className="text-brand-800">{overridden}건</b>.</>}
                  </p>
                )}
                {(remainingStatus === 'active' || Object.values(statusByOrder).includes('active')) && producedFromShipped && (
                  <p className="flex items-start gap-1.5 rounded-lg bg-warning-50 px-3 py-2 text-xs">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
                    진행 중 의뢰서의 품목에 생산 실적을 새로 입력하면, 출고 기준으로 입력해 둔 수량에 새로 입력한 실적이 더해집니다.
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
                <p className="text-sm text-muted-foreground">
                  {plan
                    ? <>가져오면 <b className="text-foreground">완료 {plan.completed}건</b> · 진행 중 {plan.in_progress}건 · 대기 {plan.pending}건이 됩니다.
                        {plan.deliveredQty > 0 && <> 납품 기록 {plan.deliveredQty.toLocaleString()}조도 함께 저장합니다.</>}</>
                    : '잔여 의뢰서의 처리 방식을 선택하면 가져올 수 있습니다.'}
                </p>
                <Button onClick={runImport} disabled={!options || fresh.length === 0 || !!progress || !existing}>
                  {progress ? <Loader2 className="animate-spin" /> : <Upload />}
                  {progress ? `등록 중… ${progress.done}/${progress.total}` : `새 작업의뢰서 ${fresh.length}건 가져오기`}
                </Button>
              </div>
              {progress && (
                <div className="h-2 overflow-hidden rounded-full bg-muted">
                  <div className="h-full rounded-full bg-brand-600 transition-all" style={{ width: `${(progress.done / progress.total) * 100}%` }} />
                </div>
              )}
              {result && (
                <p className="flex items-center gap-1.5 rounded-lg bg-success-50 px-3 py-2 text-sm font-medium text-success">
                  <CheckCircle2 className="h-4 w-4" />작업의뢰서 {result.created}건{result.merged > 0 ? ` · MES 의뢰서 채움 ${result.merged}건` : ''} · 품목 {result.items}줄{result.deliveries > 0 ? ` · 납품 기록 ${result.deliveries}줄` : ''}을 넣었습니다.
                  {result.skipped > 0 && ` 이미 있던 ${result.skipped}건은 건너뛰었습니다.`}
                  <Link href="/work-orders" className="ml-1 underline">작업의뢰서 목록 보기</Link>
                </p>
              )}
            </CardContent>
          </Card>

          {/* 4. 의뢰서 목록 — 잔여가 남은 것만 골라 보며 하나씩 완료 / 진행 중을 바꾼다 */}
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => setOnlyRemaining(false)} className={chipClass(!onlyRemaining)}>
              전체<span className="tabular opacity-80">{parsed.orders.length}</span>
            </button>
            <button type="button" onClick={() => setOnlyRemaining(true)} className={chipClass(onlyRemaining)}>
              잔여 있는 신규 의뢰서<span className="tabular opacity-80">{withRemaining}</span>
            </button>
          </div>
          <Card className="gap-0 py-0">
            <CardContent className="overflow-x-auto p-0">
              <Table className="min-w-[900px]">
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-5">의뢰번호</TableHead>
                    <TableHead>거래처 · 현장</TableHead>
                    <TableHead>주문일 · 납품일</TableHead>
                    <TableHead className="text-right">품목</TableHead>
                    <TableHead className="text-right">수량</TableHead>
                    <TableHead className="text-right">출고</TableHead>
                    <TableHead className="text-right">잔여</TableHead>
                    <TableHead className="pr-5">넣을 상태</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(showAll ? listed : listed.slice(0, PREVIEW_ROWS)).map(o => (
                    <OrderRow key={o.work_order_number} o={o} exists={!!existing?.has(o.work_order_number)} mes={mesMade.has(o.work_order_number)} options={options}
                      picked={statusByOrder[o.work_order_number]} onPick={next => setOrderStatus(o.work_order_number, next)} />
                  ))}
                </TableBody>
              </Table>
              {listed.length === 0 && (
                <p className="py-8 text-center text-sm text-muted-foreground">잔여가 남은 신규 의뢰서가 없습니다.</p>
              )}
              {!showAll && listed.length > PREVIEW_ROWS && (
                <button type="button" onClick={() => setShowAll(true)}
                  className="w-full border-t py-3 text-sm font-medium text-muted-foreground hover:bg-muted/50">
                  나머지 {listed.length - PREVIEW_ROWS}건 더 보기
                </button>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

const STATUS_LABEL = { pending: '대기', in_progress: '진행 중', completed: '완료' } as const;

function OrderRow({ o, exists, mes, options, picked, onPick }: {
  o: ErpListOrder; exists: boolean; mes: boolean; options: ImportOptions | null;
  /** 이 의뢰서만 따로 고른 처리 */
  picked?: RemainingStatus;
  onPick: (next: RemainingStatus) => void;
}) {
  const status = options ? importPlan(o, options).status : null;
  const choosable = !exists && !!options && o.remaining > 0;
  const current = options ? remainingStatusOf(o, options) : null;
  return (
    <TableRow className={exists ? 'opacity-50' : ''}>
      <TableCell className="pl-5 font-bold text-brand-800">{o.work_order_number}
        {mes && <span className="block text-xs font-medium text-muted-foreground">MES 의뢰서 채움</span>}</TableCell>
      <TableCell className="max-w-72">
        <p className="truncate text-sm font-medium">{o.customer || '-'}</p>
        <p className="truncate text-xs text-muted-foreground">{o.site || ''}</p>
      </TableCell>
      <TableCell className="tabular text-sm">{o.request_date ?? '-'}<span className="block text-xs text-muted-foreground">{o.delivery_date ?? ''}</span></TableCell>
      <TableCell className="tabular text-right">{o.items.length}</TableCell>
      <TableCell className="tabular text-right">{o.quantity.toLocaleString()}</TableCell>
      <TableCell className="tabular text-right">{o.shipped.toLocaleString()}</TableCell>
      <TableCell className={cn('tabular text-right', o.remaining > 0 && 'font-semibold text-warning')}>{o.remaining.toLocaleString()}</TableCell>
      <TableCell className="pr-5 text-sm">
        {exists ? <span className="text-muted-foreground">이미 등록됨</span>
          : choosable ? (
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-flex overflow-hidden rounded-lg border text-xs font-semibold" role="group" aria-label={`${o.work_order_number} 잔여분 처리`}>
                {(['archive', 'active'] as const).map(v => (
                  <button key={v} type="button" onClick={() => onPick(v)} aria-pressed={current === v}
                    className={cn('px-2.5 py-1 transition-colors', current === v ? 'bg-brand-800 text-white' : 'bg-card text-muted-foreground hover:bg-muted')}>
                    {v === 'archive' ? '완료' : '진행 중'}
                  </button>
                ))}
              </span>
              {picked && <span className="text-[11px] font-semibold text-brand-800">따로 고름</span>}
            </span>
          )
          : status ? STATUS_LABEL[status] : <span className="text-muted-foreground">-</span>}
      </TableCell>
    </TableRow>
  );
}

function Stat({ label, value, sub, strong }: { label: string; value: string; sub?: string; strong?: boolean }) {
  return (
    <Card className="gap-0 py-4">
      <CardContent className="px-5">
        <p className="text-[13px] font-medium text-muted-foreground">{label}</p>
        <p className={cn('tabular mt-1.5 text-2xl font-bold tracking-tight', strong && 'text-brand-800')}>{value}</p>
        {sub && <p className="mt-1 text-xs text-muted-foreground">{sub}</p>}
      </CardContent>
    </Card>
  );
}

function Choice({ on, onClick, title, desc }: { on: boolean; onClick: () => void; title: string; desc: string }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on}
      className={cn('rounded-xl border p-3 text-left transition-colors', on ? 'border-brand-800 bg-brand-50 ring-1 ring-brand-800' : 'border-border hover:bg-muted/50')}>
      <span className="flex items-center gap-2 font-semibold">
        <span className={cn('flex h-4 w-4 items-center justify-center rounded-full border', on ? 'border-brand-800 bg-brand-800' : 'border-input')}>
          {on && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
        </span>{title}
      </span>
      <span className="mt-1 block break-keep text-xs text-muted-foreground">{desc}</span>
    </button>
  );
}
