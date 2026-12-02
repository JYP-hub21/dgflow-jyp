import Link from 'next/link';
import { buttonVariants } from '@/components/ui/button';

/** 없는 주소 — 예전에는 영어 기본 화면이 나왔다 (2026-11-16 점검 P20) */
export default function NotFound() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 px-6 text-center">
      <p className="text-sm font-semibold text-muted-foreground">DG Flow · 동일유리(주)</p>
      <h1 className="text-2xl font-bold">화면을 찾을 수 없습니다</h1>
      <p className="max-w-md break-keep text-sm text-muted-foreground">
        주소가 바뀌었거나 삭제된 자료입니다. 목록에서 다시 찾아 주세요.
      </p>
      <Link href="/" className={buttonVariants({ size: 'lg' })}>처음 화면으로</Link>
    </main>
  );
}
