'use client';

import { useEffect } from 'react';
import { Button } from '@/components/ui/button';

/** 화면을 그리다 난 오류 — 예전에는 영어 기본 화면이 나왔다 (2026-11-16 점검 P20) */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error(error); }, [error]);
  return (
    <main className="flex min-h-[70vh] flex-col items-center justify-center gap-4 px-6 text-center">
      <h1 className="text-2xl font-bold">화면을 표시하지 못했습니다</h1>
      <p className="max-w-md break-keep text-sm text-muted-foreground">
        잠시 뒤 다시 시도해 주세요. 입력하던 내용이 있었다면 저장되지 않았을 수 있으니 목록에서 확인하세요.
        {error.digest && <span className="mt-1 block text-xs">오류 번호 {error.digest}</span>}
      </p>
      <div className="flex gap-2">
        <Button size="lg" onClick={reset}>다시 시도</Button>
        <Button size="lg" variant="outline" onClick={() => { window.location.href = '/'; }}>처음 화면으로</Button>
      </div>
    </main>
  );
}
