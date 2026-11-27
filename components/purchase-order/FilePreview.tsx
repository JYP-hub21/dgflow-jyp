'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ArrowRight, FileImage, FileSpreadsheet, FileText, Loader2, Maximize2, Minimize2 } from 'lucide-react';
import ExcelOriginalView from '@/components/excel/ExcelOriginalView';
import { Button, buttonVariants } from '@/components/ui/button';
import { chipClass, chipCountClass } from '@/components/ui/chip';
import { createClient } from '@/lib/supabase/client';
import { downloadChunked, formatBytes } from '@/lib/purchase-order/chunks';
import { previewKind, type PreviewKind } from '@/lib/purchase-order/preview';
import { FileDownload } from './PoControls';

export interface PreviewFile {
  id: string; file_name: string; mime_type: string; size_bytes: number;
  storage_prefix: string; chunk_count: number; purged_at: string | null;
}

/** 이보다 큰 파일은 저절로 받지 않고 '열기' 를 누르게 한다 (KCC 여의도 151MB 같은 그림 많은 발주서) */
const AUTO_OPEN_BYTES = 25 * 1024 * 1024;

const ICON: Record<PreviewKind, typeof FileText> = { excel: FileSpreadsheet, image: FileImage, pdf: FileText, other: FileText };

/**
 * 발주서 원본을 화면에 바로 펼친다 (2026-11-27 회의 · 사용자 "바로 보기가 기본이야, 컴퓨터에 다운로드하는 게 오히려 더 이상한 거야").
 * 엑셀은 원본 모양 그대로(칸 너비 · 병합 · 테두리 · 색 · 글꼴 · 숫자 형식 · 그림, 행 번호 · 열 글자), 사진은 원본 그림(맞추기 · 원본 크기), PDF 는 브라우저 PDF 보기. 파일이 여럿이면 위 칩으로 고른다.
 * 다운로드는 작은 버튼으로만 남긴다. 담당자가 처음 펼쳐 보면 다운로드와 같이 '확인' 으로 기록된다(이벤트 viewed).
 */
export default function OrderFilesViewer({ poId, files, canConvert }: { poId: string; files: PreviewFile[]; canConvert: boolean }) {
  const live = files.filter(f => !f.purged_at);
  const first = live.find(f => previewKind(f.file_name, f.mime_type) !== 'other') ?? live[0];
  const [selected, setSelected] = useState(first?.id ?? '');
  const file = live.find(f => f.id === selected);

  if (files.length === 0) return <p className="text-sm text-muted-foreground">올라온 발주서 파일이 없습니다.</p>;
  if (!file) {
    return (
      <ul className="space-y-1.5">
        {files.map(f => <li key={f.id} className="flex items-center gap-2 text-sm"><span className="flex-1 truncate">{f.file_name}</span><FileDownload poId={poId} file={f} /></li>)}
      </ul>
    );
  }
  const kind = previewKind(file.file_name, file.mime_type);

  return (
    <div className="space-y-3">
      {live.length > 1 && (
        <div className="flex flex-wrap gap-2">
          {live.map(f => {
            const Icon = ICON[previewKind(f.file_name, f.mime_type)];
            return (
              <button key={f.id} type="button" onClick={() => setSelected(f.id)} className={chipClass(f.id === selected)}>
                <Icon className="h-4 w-4" />{f.file_name}<span className={chipCountClass(f.id === selected)}>{formatBytes(f.size_bytes)}</span>
              </button>
            );
          })}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 truncate text-sm font-semibold">{file.file_name}</p>
        <div className="flex flex-wrap items-center gap-2">
          {canConvert && kind !== 'other' && (
            <Link href={`/erp-upload?po=${poId}&file=${file.id}`} className={buttonVariants({ size: 'sm' })}>
              {kind === 'excel' ? '이 파일로 ERP 엑셀 만들기' : 'DG 프리즘으로 표 읽어 ERP 엑셀 만들기'}<ArrowRight />
            </Link>
          )}
          <FileDownload poId={poId} file={file} />
        </div>
      </div>
      <FileBody key={file.id} poId={poId} file={file} kind={kind} />
    </div>
  );
}

function FileBody({ poId, file, kind }: { poId: string; file: PreviewFile; kind: PreviewKind }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [url, setUrl] = useState<string | null>(null);
  const [buf, setBuf] = useState<ArrayBuffer | null>(null);
  const [actual, setActual] = useState(false);
  const started = useRef(false);

  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  async function load() {
    if (started.current) return;
    started.current = true;
    setBusy(true);
    setError('');
    try {
      const ev = await fetch(`/api/purchase-orders/${poId}/events`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'viewed', file_id: file.id }),
      }).then(r => r.json()).catch(() => ({}));
      const blob = await downloadChunked(createClient(), file.storage_prefix, file.chunk_count, file.mime_type);
      if (kind === 'excel') {
        setBuf(await blob.arrayBuffer());
      } else {
        setUrl(URL.createObjectURL(kind === 'pdf' ? new Blob([blob], { type: 'application/pdf' }) : blob));
      }
      if (ev?.checked) { toast.success('확인 완료로 기록했습니다. 등록자에게 표시됩니다.'); router.refresh(); }
    } catch (e) {
      setError(e instanceof Error ? e.message : '파일을 열지 못했습니다.');
      started.current = false;
    } finally {
      setBusy(false);
    }
  }

  const auto = kind !== 'other' && file.size_bytes <= AUTO_OPEN_BYTES;
  useEffect(() => { if (auto) void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  const frame = 'h-[72vh] min-h-96 rounded-lg border';
  if (kind === 'other') {
    return <p className="rounded-lg border bg-muted/30 px-4 py-6 text-center text-sm text-muted-foreground">이 형식은 화면에서 바로 볼 수 없습니다. 오른쪽 위 다운로드로 여세요.</p>;
  }
  if (!auto && !busy && !url && !buf) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-lg border bg-muted/30 px-4 py-8 text-sm text-muted-foreground">
        큰 파일이라 누르면 엽니다 ({formatBytes(file.size_bytes)})
        <Button size="sm" variant="outline" onClick={load}>화면에 열기</Button>
      </div>
    );
  }
  if (busy) {
    return <div className={`${frame} flex items-center justify-center gap-2 text-sm text-muted-foreground`}><Loader2 className="h-4 w-4 animate-spin" />발주서를 여는 중입니다</div>;
  }
  if (error) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-6 text-sm text-destructive">
        {error}<Button size="sm" variant="outline" onClick={load}>다시 열기</Button>
      </div>
    );
  }
  if (kind === 'excel' && buf) return <ExcelOriginalView buffer={buf} fileName={file.file_name} height="72vh" />;
  if (kind === 'image' && url) {
    return (
      <div className="space-y-2">
        <div className="flex justify-end">
          <Button size="sm" variant="outline" onClick={() => setActual(v => !v)}>
            {actual ? <Minimize2 /> : <Maximize2 />}{actual ? '화면에 맞추기' : '원본 크기로 보기'}
          </Button>
        </div>
        <div className={`${frame} overflow-auto bg-muted/30 p-2`}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={url} alt={file.file_name} onClick={() => setActual(v => !v)}
            className={actual ? 'max-w-none cursor-zoom-out' : 'mx-auto max-w-full cursor-zoom-in'} />
        </div>
      </div>
    );
  }
  if (kind === 'pdf' && url) return <iframe src={url} title={file.file_name} className={`${frame} w-full`} />;
  return null;
}
