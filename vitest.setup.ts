import * as fs from 'fs';
import * as XLSX from 'xlsx';

// SheetJS 0.20 의 ESM 판은 파일 도구를 알려 줘야 XLSX.readFile 이 실물 엑셀을 연다.
// 화면 · API 는 파일 내용(ArrayBuffer)을 받아 읽으므로 시험에서만 필요하다.
XLSX.set_fs(fs);
