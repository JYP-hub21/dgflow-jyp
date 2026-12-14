'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Eye, EyeOff, Loader2, RotateCcw, Sparkles, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import StepTitle from '@/components/ui/step-title';
import { cn } from '@/lib/utils';
import { createClient } from '@/lib/supabase/client';
import { downloadChunked } from '@/lib/purchase-order/chunks';
import { previewKind } from '@/lib/purchase-order/preview';
import { PrismKeyNotice, checkPrism, isKeyError, markPrismUnavailable } from '@/components/prism/usePrismStatus';
import { checkRead, visualFileName, visualReadToXlsx, type VisualRead, type VisualRow } from '@/lib/erp/visual-order';

export type VisualSource =
  | { kind: 'po'; poId: string; file: { id: string; file_name: string; mime_type: string; size_bytes: number; storage_prefix: string; chunk_count: number } }
  | { kind: 'local'; file: File };

/** 브라우저가 직접 보내는 PDF 상한 — Vercel 요청 4.5MB 안쪽(base64 로 1.33배) */
const MAX_LOCAL_PDF = 3 * 1024 * 1024;

/** 사진을 긴 변 2,400px JPEG 로 줄여 base64 로 — 요청 크기를 줄이고 표 글자는 읽히게 */
async function imageToJpegBase64(blob: Blob, max = 2400): Promise<string> {
  const bmp = await createImageBitmap(blob);
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('사진을 처리하지 못했습니다.');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const out = await new Promise<Blob>((res, rej) => canvas.toBlob(b => (b ? res(b) : rej(new Error('사진을 처리하지 못했습니다.'))), 'image/jpeg', 0.9));
  return blobToBase64(out);
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(',')[1] ?? '');
    r.onerror = () => rej(new Error('파일을 읽지 못했습니다.'));
    r.readAsDataURL(blob);
  });
}

/**
 * 사진 · PDF 발주서 → DG 프리즘이 표를 옮겨 적음 → 사람이 원본과 대조해 고침 → 엑셀 발주서로 바꿔 변환기에 넣음 (2026-11-27 회의).
 * 문서에 적힌 소계 · 총계와 옮겨 적은 수량이 맞는지 위에 크게 보이고, 애매한 줄은 노랑, 빈 칸 있는 줄은 빨강으로 칠한다.
 */
export default function VisualOrderReader({ source, onConvert, onClose }: {
  source: VisualSource;
  onConvert: (name: string, buffer: ArrayBuffer) => void;
  onClose: () => void;
}) {
  const name = source.kind === 'po' ? source.file.file_name : source.file.name;
  const kind = previewKind(name, source.kind === 'po' ? source.file.mime_type : source.file.type);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  /** AI 키 연결 전이면 읽지 않고 안내만 (2026-12-14) */
  const [noKey, setNoKey] = useState(false);
  const [read, setRead] = useState<VisualRead | null>(null);
  const [meta, setMeta] = useState<{ cost: number; retried: boolean } | null>(null);
  const [showOriginal, setShowOriginal] = useState(true);
  const [originalUrl, setOriginalUrl] = useState<string | null>(null);
  const blobRef = useRef<Blob | null>(null);

  useEffect(() => () => { if (originalUrl) URL.revokeObjectURL(originalUrl); }, [originalUrl]);

  async function getBlob(): Promise<Blob> {
    if (blobRef.current) return blobRef.current;
    const blob = source.kind === 'po'
      ? await downloadChunked(createClient(), source.file.storage_prefix, source.file.chunk_count, source.file.mime_type)
      : source.file;
    const typed = kind === 'pdf' ? new Blob([blob], { type: 'application/pdf' }) : blob;
    blobRef.current = typed;
    setOriginalUrl(URL.createObjectURL(typed));
    return typed;
  }

  async function run() {
    setBusy(true);
    setError('');
    try {
      if (!(await checkPrism())) { setNoKey(true); return; }
      setNoKey(false);
      const blob = await getBlob();
      let payload: unknown;
      if (kind === 'image') {
        payload = { source: 'inline', name, media_type: 'image/jpeg', data: await imageToJpegBase64(blob) };
      } else if (source.kind === 'po') {
        payload = { source: 'po', po_id: source.poId, file_id: source.file.id };
      } else {
        if (blob.size > MAX_LOCAL_PDF) throw new Error('PDF 가 커서 여기서 바로 읽을 수 없습니다. 발주서 등록으로 올린 뒤 발주 건 화면에서 여세요.');
        payload = { source: 'inline', name, media_type: 'application/pdf', data: await blobToBase64(blob) };
      }
      const res = await fetch('/api/erp/ai-read-order', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok && isKeyError(j)) { markPrismUnavailable(); setNoKey(true); return; }
      if (!res.ok) throw new Error(j.error ?? 'DG 프리즘이 파일을 읽지 못했습니다.');
      if (!j.read?.readable) throw new Error('발주서 규격 표를 찾지 못했습니다. 표가 잘 보이게 다시 찍거나 엑셀로 받아 올리세요.');
      setRead(j.read);
      setMeta({ cost: j.cost_krw ?? 0, retried: !!j.retried });
    } catch (e) {
      setError(e instanceof Error ? e.message : '파일을 읽지 못했습니다.');
    } finally {
      setBusy(false);
    }
  }

  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const check = useMemo(() => (read ? checkRead(read) : null), [read]);

  function edit(i: number, patch: Partial<VisualRow>) {
    setRead(r => (r ? { ...r, rows: r.rows.map((row, k) => (k === i ? { ...row, ...patch } : row)) } : r));
  }
  const num = (v: string) => { const n = Number(v.replace(/[,\s]/g, '')); return v.trim() === '' || !Number.isFinite(n) ? null : n; };

  function convert() {
    if (!read) return;
    onConvert(visualFileName(name), visualReadToXlsx(read));
  }

  return (
    <Card className="gap-4 border-brand-600/40">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <StepTitle step={1}>
          <span className="inline-flex items-center gap-2"><Sparkles className="h-4 w-4 text-brand-700" />DG 프리즘 판독 — {name}</span>
        </StepTitle>
        <div className="flex flex-wrap items-center gap-2">
          {originalUrl && (
            <Button variant="outline" size="sm" onClick={() => setShowOriginal(v => !v)}>
              {showOriginal ? <EyeOff /> : <Eye />}{showOriginal ? '원본 숨기기' : '원본 함께 보기'}
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={onClose} aria-label="판독 닫기"><X /></Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {busy && (
          <p className="flex items-center gap-2 rounded-xl bg-brand-50 px-4 py-3 text-sm font-medium text-brand-900">
            <Loader2 className="h-4 w-4 animate-spin" />DG 프리즘이 발주서 표를 읽고 있습니다 · 30초–2분 걸립니다
          </p>
        )}
        {noKey && !busy && (
          <PrismKeyNotice detail="사진 · PDF 발주서는 DG 프리즘이 읽어야 해서 키를 연결한 뒤 이용할 수 있습니다. 엑셀 발주서는 지금도 그대로 변환됩니다." />
        )}
        {error && !busy && (
          <div className="space-y-2">
            <p className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3.5 py-2.5 text-sm font-medium text-destructive">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{error}
            </p>
            <Button variant="outline" size="sm" onClick={run}><RotateCcw />다시 읽기</Button>
          </div>
        )}

        {read && check && !busy && (
          <>
            {/* 대조 결과 — 문서가 스스로 적은 합계와 맞는가 */}
            <div className={cn('flex flex-wrap items-center gap-x-5 gap-y-1 rounded-xl px-4 py-3 text-sm',
              check.totalOk === false || check.subtotalMismatches.length > 0 || check.incomplete.length > 0
                ? 'border border-destructive/40 bg-destructive/5' : check.totalOk ? 'border border-success/40 bg-success-50' : 'border bg-muted/40')}>
              <span className="font-semibold">품목 {check.items}줄 · 수량 합 {check.quantity.toLocaleString()}</span>
              {check.totalOk === true && <span className="flex items-center gap-1 font-semibold text-success"><CheckCircle2 className="h-4 w-4" />문서 총계 {read.printed_total?.toLocaleString()}와 일치</span>}
              {check.totalOk === false && <span className="flex items-center gap-1 font-semibold text-destructive"><AlertTriangle className="h-4 w-4" />문서 총계 {read.printed_total?.toLocaleString()}와 다름</span>}
              {check.totalOk === null && <span className="text-muted-foreground">문서에 총계가 적혀 있지 않아 원본과 직접 대조하세요</span>}
              {check.subtotalMismatches.length > 0 && <span className="font-semibold text-destructive">소계가 다른 곳 {check.subtotalMismatches.length}</span>}
              {check.incomplete.length > 0 && <span className="font-semibold text-destructive">빈 칸 있는 줄 {check.incomplete.length}</span>}
              {check.unsure.length > 0 && <span className="font-semibold text-warning">애매한 줄 {check.unsure.length}</span>}
              {meta && <span className="ml-auto text-xs text-muted-foreground">{meta.retried ? '합계가 안 맞아 한 번 더 읽음 · ' : ''}약 {meta.cost.toLocaleString()}원</span>}
            </div>
            {read.cautions.length > 0 && (
              <ul className="space-y-1 text-sm text-warning">
                {read.cautions.map((c, i) => <li key={i} className="flex items-start gap-1.5"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{c}</li>)}
              </ul>
            )}

            <div className={cn('grid gap-4', showOriginal && originalUrl ? 'lg:grid-cols-2' : '')}>
              {showOriginal && originalUrl && (
                <div className="h-[70vh] overflow-auto rounded-lg border bg-muted/30">
                  {kind === 'pdf'
                    ? <iframe src={originalUrl} title="원본" className="h-full w-full" />
                    // eslint-disable-next-line @next/next/no-img-element
                    : <img src={originalUrl} alt="원본 발주서" className="w-full" />}
                </div>
              )}
              <div className="h-[70vh] overflow-auto rounded-lg border">
                <table className="w-full border-collapse text-xs">
                  <thead className="sticky top-0 z-10 bg-muted">
                    <tr className="text-left">
                      {['#', '위치', '제품명', '두께', '가로', '세로', '수량', '비고'].map(h => <th key={h} className="border px-1.5 py-1 font-semibold">{h}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {read.rows.map((r, i) => {
                      const sub = r.kind === 'subtotal';
                      const bad = check.incomplete.includes(i) || check.subtotalMismatches.some(m => m.index === i);
                      const unsure = !!r.unsure.trim();
                      const cell = 'w-full bg-transparent px-1 py-0.5 outline-none focus:bg-white focus:ring-1 focus:ring-brand-600';
                      return (
                        <tr key={i} className={cn(sub && 'bg-muted/60 font-semibold', bad && 'bg-destructive/10', !bad && unsure && 'bg-warning-50')}
                          title={r.unsure || undefined}>
                          <td className="border px-1.5 text-right text-muted-foreground">{i + 1}</td>
                          <td className="min-w-24 border"><input className={cell} value={r.location} onChange={e => edit(i, { location: e.target.value })} /></td>
                          <td className="min-w-40 border"><input className={cell} value={r.product} onChange={e => edit(i, { product: e.target.value })} /></td>
                          <td className="w-12 border"><input className={cell} value={r.thickness ?? ''} disabled={sub} onChange={e => edit(i, { thickness: e.target.value })} /></td>
                          <td className="w-16 border"><input className={cn(cell, 'text-right')} inputMode="numeric" value={r.width ?? ''} disabled={sub} onChange={e => edit(i, { width: num(e.target.value) })} /></td>
                          <td className="w-16 border"><input className={cn(cell, 'text-right')} inputMode="numeric" value={r.height ?? ''} disabled={sub} onChange={e => edit(i, { height: num(e.target.value) })} /></td>
                          <td className="w-14 border"><input className={cn(cell, 'text-right')} inputMode="numeric" value={r.quantity ?? ''} onChange={e => edit(i, { quantity: num(e.target.value) })} /></td>
                          <td className="min-w-32 border"><input className={cell} value={r.remark} onChange={e => edit(i, { remark: e.target.value })} /></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
              <p className="text-xs text-muted-foreground">
                원본과 대조해 틀린 칸은 표에서 바로 고치세요. 변환하면 이 표가 엑셀 발주서처럼 검산 · 포장 · 규격정리로 이어집니다.
              </p>
              <div className="flex gap-2">
                <Button variant="outline" onClick={run}><RotateCcw />다시 읽기</Button>
                <Button onClick={convert} disabled={check.items === 0}><CheckCircle2 />확인했습니다 — 이 표로 변환</Button>
              </div>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
