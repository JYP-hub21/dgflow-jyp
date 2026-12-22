/**
 * MES 실적 올리기 — 화면이 보낸 묶음을 서버가 다시 확인한다 (app/api/production/mes-import/route.ts).
 *
 * 호기만 잘못된 줄은 그 줄만 빼고 나머지를 넣는다(badLines 로 센다). 2026-12-22 호기 표에 3번 '미니' 가 생긴 뒤
 * 예전 화면이 미니 줄을 호기 0 으로 보내 묶음 전체가 400 으로 거절됐다 — 한 호기 때문에 실적 올리기가 통째로 멈추지 않게.
 * 지금 화면은 보내기 전에 그 줄을 빼고 '파일에서 제외한 줄' 로 보인다. 다른 칸이 틀린 줄은 화면이 망가진 것이라 묶음째 거절한다.
 */
import { isIsoDate } from './daily-report';
import { mesOrderKey, type MesGroup } from './mes';

export interface CheckedMesGroups {
  groups: MesGroup[];
  /** 호기가 잘못돼 뺀 줄 수 */
  badLines: number;
}

const validLine = (v: unknown) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 99;

/** 묶음 확인 — 틀리면 까닭 글 */
export function checkMesGroups(input: unknown, max: number): CheckedMesGroups | string {
  const raw = Array.isArray(input) ? (input as Partial<MesGroup>[]) : [];
  if (raw.length === 0 || raw.length > max) return `한 번에 ${max}줄까지 보낼 수 있습니다.`;
  const str = (v: unknown, n: number) => String(v ?? '').trim().slice(0, n);
  const groups: MesGroup[] = [];
  let badLines = 0;
  for (const x of raw) {
    const wo = mesOrderKey(x?.wo);
    const ok = wo && Number.isInteger(x.no) && x.no! > 0 && x.no! < 100_000 && typeof x.date === 'string' && isIsoDate(x.date)
      && (x.shift === 'day' || x.shift === 'night')
      && Number.isInteger(x.scanned) && x.scanned! >= 0 && Number.isInteger(x.filled) && x.filled! >= 0
      && x.scanned! + x.filled! > 0 && x.scanned! + x.filled! <= 100_000
      && Number.isFinite(Number(x.width ?? 0)) && Number.isFinite(Number(x.height ?? 0));
    if (!ok) return '보낸 실적 중 형식이 맞지 않는 줄이 있습니다.';
    if (!validLine(x.line)) { badLines++; continue; }
    groups.push({
      wo: wo!, no: x.no!, date: x.date!, line: x.line!, shift: x.shift!, scanned: x.scanned!, filled: x.filled!,
      width: Math.round(Number(x.width) || 0), height: Math.round(Number(x.height) || 0),
      product: str(x.product, 200), customer: str(x.customer, 200), site: str(x.site, 300), remark: str(x.remark, 300),
    });
  }
  return { groups, badLines };
}
