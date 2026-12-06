/*
 * TRAY Office · 문서 종류(kind) 정의 — 코드포인트(tp) / 코글(kg) / 코셀(cs) / 영상(cut)
 *   확장자 하드코딩을 한 곳으로 모읍니다. 네 종류는 같은 작업 폴더를 공유합니다.
 */
'use strict';

const KINDS = {
  tp: { id: 'tp', ext: '.tp.html', label: '덱', unit: '슬라이드', title: '코드포인트', en: 'TRAY Point' },
  kg: { id: 'kg', ext: '.kg.html', label: '문서', unit: '블록', title: '코글', en: 'TRAY Doc' },
  cs: { id: 'cs', ext: '.cs.html', label: '시트', unit: '시트', title: '코셀', en: 'TRAY Sheet' },
  cut: { id: 'cut', ext: '.cut.html', label: '영상', unit: '클립', title: 'TRAY Cut', en: 'TRAY Cut' },
};

const KIND_NAMES = 'tp, kg, cs, cut';

function kindOf(kind) {
  const k = KINDS[kind];
  if (!k) throw new Error(`알 수 없는 문서 종류 "${kind}" (${KIND_NAMES})`);
  return k;
}
function extOf(kind) { return kindOf(kind).ext; }
function entryOf(kind) { return kindOf(kind); }

// 파일 이름에서 확장자를 뗀 "이름"을 돌려줍니다. (.tp.html / .kg.html / .cs.html / .cut.html / .html)
function stripExt(file) {
  return String(file).replace(/\.(tp|kg|cs|cut)\.html$/i, '').replace(/\.html$/i, '');
}
// 파일 이름이 어느 종류인지
function kindOfFile(file) {
  const f = String(file).toLowerCase();
  if (f.endsWith('.cut.html')) return 'cut';
  if (f.endsWith('.cs.html')) return 'cs';
  if (f.endsWith('.kg.html')) return 'kg';
  if (f.endsWith('.tp.html')) return 'tp';
  return null;
}

module.exports = { KINDS, KIND_NAMES, kindOf, extOf, entryOf, stripExt, kindOfFile };
