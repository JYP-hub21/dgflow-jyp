/**
 * 발주 건 파일을 시스템 안에서 어떻게 보여 줄지 — 이름 · 형식으로 가른다 (2026-11-27 회의).
 * 휴대폰 사진(HEIC)은 브라우저가 못 그려서 'other'(다운로드만)로 둔다.
 */
export type PreviewKind = 'excel' | 'image' | 'pdf' | 'other';

const EXT: Record<string, PreviewKind> = {
  xlsx: 'excel', xls: 'excel', xlsm: 'excel', csv: 'excel',
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', bmp: 'image',
  pdf: 'pdf',
};

export function previewKind(fileName: string, mimeType = ''): PreviewKind {
  const ext = fileName.toLowerCase().split('.').pop() ?? '';
  if (EXT[ext]) return EXT[ext];
  const m = mimeType.toLowerCase();
  if (m === 'application/pdf') return 'pdf';
  if (/^image\/(png|jpe?g|gif|webp|bmp)$/.test(m)) return 'image';
  if (m.includes('spreadsheet') || m.includes('excel') || m === 'text/csv') return 'excel';
  return 'other';
}

/** DG 프리즘이 그림으로 읽어 표로 바꿀 수 있는 형식 (사진 · PDF) */
export const isVisualOrder = (kind: PreviewKind) => kind === 'image' || kind === 'pdf';
