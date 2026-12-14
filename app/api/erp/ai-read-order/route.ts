/**
 * DG 프리즘 — 사진 · PDF 발주서의 표를 옮겨 적는다 (2026-11-27 회의 "엑셀 말고도 다양한 양식으로 올리고, 다운로드 없이").
 *
 * 받는 것 (둘 중 하나):
 *  - { source: 'po', po_id, file_id }            발주 건에 올라온 PDF — 서버가 저장소에서 직접 읽는다 (Vercel 요청 4.5MB 제한을 피한다)
 *  - { source: 'inline', name, media_type, data } 브라우저가 보낸 base64 — 사진(브라우저가 줄여서 보냄) · 작은 PDF
 * 돌려주는 것: { read: VisualRead, check: ReadCheck, usage, cost_krw }
 *
 * AI 는 옮겨 적기만 한다. 옮겨 적은 수량이 문서 스스로 적은 소계 · 총계와 다르면 틀린 곳을 짚어 한 번 더 묻는다.
 * 키는 서버 환경변수 ANTHROPIC_API_KEY 에만 둔다.
 */
import { aiKeyState, markAiKeyInvalid, AI_KEY_NOTICE } from '@/lib/ai/key-status';
import { NextRequest, NextResponse } from 'next/server';
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import * as z from 'zod/v4';
import { getCurrentUser } from '@/lib/auth/get-user';
import { hasPermission } from '@/lib/auth/role-guard';
import { createServiceRoleClient } from '@/lib/supabase/server';
import { chunkPath, PO_BUCKET } from '@/lib/purchase-order/chunks';
import { checkProblems, checkRead, type VisualRead } from '@/lib/erp/visual-order';
import { estimateKrw } from '@/lib/erp/ai-packaging';

export const maxDuration = 300;

const MODEL = 'claude-opus-5-5';
/** 저장소에서 읽는 PDF 상한 — Claude 가 받는 PDF 는 32MB 까지 */
const MAX_PDF_BYTES = 30 * 1024 * 1024;
/** 브라우저가 직접 보내는 글자 상한 — Vercel 요청 4.5MB 안쪽 */
const MAX_INLINE_CHARS = 4_200_000;

const Row = z.object({
  kind: z.enum(['item', 'subtotal']).describe('item = 유리 한 줄(가로 · 세로 · 수량이 있는 품목) · subtotal = 소계 · 계 · 합계 줄'),
  location: z.string().describe('위치 칸(동 · 호 · 층 · 라인 · 실명 등) 글자 그대로. 칸이 비었으면 빈 글자'),
  product: z.string().describe('제품명 · 품명 칸 글자 그대로(두께 표기 포함). 위 행과 병합돼 비어 보이면 빈 글자. subtotal 이면 그 줄의 글자(예: "소계", "합계", "1포장 합계")'),
  thickness: z.string().describe('두께 칸 글자 그대로(예: "22T", "24T"). 두께 칸이 따로 없거나 비었으면 빈 글자 — 품명에 붙어 있는 두께는 품명에 그대로 둔다'),
  width: z.number().nullable().describe('가로(mm) 숫자 그대로. 없거나 안 보이면 null'),
  height: z.number().nullable().describe('세로(mm) 숫자 그대로. 없거나 안 보이면 null'),
  quantity: z.number().nullable().describe('수량(장 · 조) 숫자 그대로. 개소 · 합계 열이 따로 있으면 실제 장수인 합계 쪽. 안 보이면 null'),
  remark: z.string().describe('비고 칸 글자 그대로. 없으면 빈 글자'),
  unsure: z.string().describe('이 줄에서 읽기 애매했던 점(번진 숫자 · 잘린 칸 등)을 짧게. 확실하면 빈 글자'),
});

const Read = z.object({
  readable: z.boolean().describe('유리 발주서의 규격 표가 보이고 읽을 수 있었으면 true'),
  title: z.string().describe('문서 머리 — 제목 · 거래처 · 현장명 · 날짜를 한 줄로. 없으면 빈 글자'),
  notes: z.array(z.string()).describe('표 밖의 지시문 그대로 (예: "※ 발주서 별 포장 요망", "동순서 3-4-2-1", 납기). 없으면 빈 배열'),
  rows: z.array(Row).describe('표의 행을 위에서 아래로, 페이지 순서대로 빠짐없이. 머리글 줄은 넣지 않는다'),
  printed_total: z.number().nullable().describe('문서 맨 아래에 적힌 총수량(총계 · 합계). 적혀 있지 않으면 null — 직접 더하지 않는다'),
  cautions: z.array(z.string()).describe('사람이 원본과 꼭 대조해야 할 것만 최대 3개, 한 줄씩 존댓말'),
});

const SYSTEM = `너는 유리 가공 회사 동일유리의 "DG 프리즘"이다. 거래처가 보낸 유리 발주서(사진 · 스캔 · PDF)의 규격 표를
**글자 그대로 옮겨 적는다.** 옮겨 적은 표는 회사 ERP 에 들어가 유리를 자르는 데 쓰인다 — 숫자 하나만 틀려도 유리를 잘못 자른다.

## 규칙
- 보이는 글자 · 숫자만 옮긴다. 계산하지 않는다. 빈 칸을 짐작으로 채우지 않는다(빈 칸은 빈 글자 · null).
- 표의 모든 행을 위에서 아래로, 여러 페이지면 페이지 순서대로 **빠짐없이** 적는다. 머리글 줄(위치 · 품명 · 가로 · 세로 · 수량)은 넣지 않는다.
- 규격이 "1,423 X 1,776" 처럼 한 칸이면 앞이 가로, 뒤가 세로다. 쉼표는 천 단위다.
- 두께가 따로 칸으로 있으면 thickness 에 적고 품명에 붙이지 않는다.
- 품명이 여러 행에 병합돼 첫 행에만 적혀 있으면 첫 행에만 적고 아래 행은 빈 글자로 둔다(그대로 옮긴다).
- 소계 · 계 · 합계 줄은 kind = subtotal 로, 그 줄에 적힌 수량을 그대로 적는다. 맨 아래 총계는 rows 에 넣지 말고 printed_total 에 적는다.
- "수량 | 개소 | 합계" 처럼 개소당 장수와 합계가 따로 있으면 quantity 는 실제 장수인 합계 쪽을 적는다.
- 번지거나 잘려 확실하지 않은 숫자는 가장 그럴듯한 값을 적고 unsure 에 무엇이 애매한지 적는다.
- 유리 발주서 표가 아니면 readable = false 로 하고 rows 는 비운다.
- 사람에게 하는 말(cautions)은 존댓말(~습니다)로, 짧게.`;

const RECENT = new Map<string, number[]>();
function allowRequest(userId: string, now = Date.now()): boolean {
  const recent = (RECENT.get(userId) ?? []).filter(t => now - t < 10 * 60_000);
  if (recent.length >= 20) { RECENT.set(userId, recent); return false; }
  RECENT.set(userId, [...recent, now]);
  return true;
}

type Body =
  | { source: 'po'; po_id: string; file_id: string }
  | { source: 'inline'; name: string; media_type: string; data: string };

export async function POST(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!hasPermission(user, 'erp:generate')) return NextResponse.json({ error: '권한이 없습니다.' }, { status: 403 });
  // 키가 없거나 만료됐으면 오류 대신 안내 (2026-12-14 — 회사 키로 이관 전까지)
  if (await aiKeyState() !== 'ok') return NextResponse.json({ error: AI_KEY_NOTICE, code: 'ai_key' }, { status: 503 });
  const body = (await request.json().catch(() => null)) as Body | null;
  if (!body) return NextResponse.json({ error: '요청이 비어 있습니다.' }, { status: 400 });
  if (!allowRequest(user.id)) {
    return NextResponse.json({ error: '짧은 시간에 요청이 너무 많습니다. 몇 분 뒤 다시 시도하세요.' }, { status: 429 });
  }

  // 문서 블록 만들기
  let doc: Anthropic.Beta.Messages.BetaContentBlockParam;
  if (body.source === 'po') {
    const supabase = createServiceRoleClient();
    const { data: f } = await supabase.from('dgflow_purchase_order_files')
      .select('file_name, mime_type, size_bytes, storage_prefix, chunk_count, purged_at')
      .eq('id', body.file_id).eq('purchase_order_id', body.po_id).maybeSingle();
    if (!f || f.purged_at) return NextResponse.json({ error: '파일을 찾을 수 없습니다.' }, { status: 404 });
    const isPdf = f.mime_type === 'application/pdf' || f.file_name.toLowerCase().endsWith('.pdf');
    if (!isPdf) return NextResponse.json({ error: '사진은 화면에서 줄여 보내야 합니다. 새로고침한 뒤 다시 시도하세요.' }, { status: 400 });
    if (f.size_bytes > MAX_PDF_BYTES) {
      return NextResponse.json({ error: `PDF 가 너무 큽니다(${Math.round(f.size_bytes / 1024 / 1024)}MB). 30MB 이하로 나눠 올리세요.` }, { status: 413 });
    }
    const parts: Buffer[] = [];
    for (let i = 0; i < f.chunk_count; i++) {
      const { data, error } = await supabase.storage.from(PO_BUCKET).download(chunkPath(f.storage_prefix, i));
      if (error || !data) return NextResponse.json({ error: '저장된 파일을 읽지 못했습니다.' }, { status: 500 });
      parts.push(Buffer.from(await data.arrayBuffer()));
    }
    doc = { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: Buffer.concat(parts).toString('base64') } };
  } else {
    if (!body.data || body.data.length > MAX_INLINE_CHARS) {
      return NextResponse.json({ error: '파일이 너무 큽니다. 발주서 등록으로 올린 뒤 발주 건 화면에서 여세요.' }, { status: 413 });
    }
    if (body.media_type === 'application/pdf') {
      doc = { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: body.data } };
    } else if (/^image\/(jpeg|png|webp|gif)$/.test(body.media_type)) {
      doc = { type: 'image', source: { type: 'base64', media_type: body.media_type as 'image/jpeg', data: body.data } };
    } else {
      return NextResponse.json({ error: '사진(JPG · PNG) 또는 PDF 만 읽을 수 있습니다.' }, { status: 400 });
    }
  }

  const client = new Anthropic();
  const ask = (extra?: string) => client.beta.messages.parse({
    model: MODEL,
    max_tokens: 20000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: SYSTEM,
    messages: [{
      role: 'user',
      content: [
        // 다시 물을 때 원본을 다시 읽는 값이 줄도록 캐시한다
        { ...doc, cache_control: { type: 'ephemeral' } } as Anthropic.Beta.Messages.BetaContentBlockParam,
        { type: 'text', text: extra ?? '이 발주서의 규격 표를 규칙대로 빠짐없이 옮겨 적어라.' },
      ],
    }],
    output_config: { effort: 'high', format: betaZodOutputFormat(Read) },
  });

  try {
    const first = await ask();
    if (first.stop_reason === 'refusal') return NextResponse.json({ error: 'DG 프리즘이 이 파일을 처리하지 않았습니다.' }, { status: 502 });
    if (first.stop_reason === 'max_tokens' || !first.parsed_output) {
      return NextResponse.json({ error: '표가 너무 길어 중간에 끊겼습니다. 페이지를 나눠 올리세요.' }, { status: 502 });
    }
    const usage = {
      input_tokens: first.usage.input_tokens, output_tokens: first.usage.output_tokens,
      cache_read: first.usage.cache_read_input_tokens ?? 0, cache_write: first.usage.cache_creation_input_tokens ?? 0,
    };
    let read: VisualRead = first.parsed_output;
    let check = checkRead(read);
    let retried = false;

    // 문서가 스스로 적은 소계 · 총계와 다르면 틀린 곳을 짚어 한 번 더 — 직전 답을 주고 그 부분만 다시 보게 한다
    const problems = read.readable ? checkProblems(check, read) : [];
    if (problems.length > 0) {
      const again = await ask([
        '이 발주서의 규격 표를 규칙대로 빠짐없이 옮겨 적어라.', '',
        '## 직전에 옮겨 적은 답 (대조가 맞지 않음)', JSON.stringify(read), '',
        '## 맞지 않는 곳', ...problems, '',
        '원본을 다시 보고 빠뜨리거나 잘못 읽은 행을 고쳐 전체 답을 다시 써라. 문서에 적힌 소계 · 총계를 바꾸지 말고, 품목 행을 원본대로 바로잡아라.',
        '원본을 다시 봐도 직전 답이 맞다면(문서의 합계가 틀린 경우) 그대로 두고 cautions 에 그렇게 적어라.',
      ].join('\n')).catch(() => null);
      if (again?.parsed_output && again.stop_reason !== 'max_tokens') {
        usage.input_tokens += again.usage.input_tokens;
        usage.output_tokens += again.usage.output_tokens;
        usage.cache_read += again.usage.cache_read_input_tokens ?? 0;
        usage.cache_write += again.usage.cache_creation_input_tokens ?? 0;
        const next = again.parsed_output;
        const nextCheck = checkRead(next);
        const bad = (c: typeof check) => (c.totalOk === false ? 1000 : 0) + c.subtotalMismatches.length * 10 + c.incomplete.length;
        if (bad(nextCheck) <= bad(check)) { read = next; check = nextCheck; }
        retried = true;
      }
    }

    return NextResponse.json({ read, check, retried, usage, cost_krw: estimateKrw(usage) });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) {
      markAiKeyInvalid();
      return NextResponse.json({ error: AI_KEY_NOTICE, code: 'ai_key' }, { status: 503 });
    }
    const msg = e instanceof Error ? e.message : String(e);
    return NextResponse.json({ error: `DG 프리즘이 파일을 읽지 못했습니다: ${msg.slice(0, 200)}` }, { status: 502 });
  }
}
