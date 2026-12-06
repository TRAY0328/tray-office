#!/usr/bin/env node
/*
 * tray-point — TRAY Point 명령줄 도구
 *   AI(Claude Code, Codex 등)가 이 명령으로 덱을 만들고 고치고 검사하고 내보냅니다.
 *   사람은 `tray-point serve`로 연 화면에서 결과를 보고 발표합니다.
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const ops = require('../server/ops.js');

const HELP = `
TRAY Point CLI

  기본
    serve [--port 8765] [--open]          화면(편집기/발표)을 엽니다
    list                                  덱 목록
    new <덱> [--title 제목] [--theme t]   새 덱
    outline <덱>                          슬라이드 목록(번호·제목·요소·클릭단계)
    cat <덱> [--slide N]                  코드 보기 (전체 또는 한 장)
    write <덱> [--file 경로 | stdin]      덱 전체를 덮어쓰기 (오류가 있으면 거부)

  슬라이드 (번호는 1부터)
    slide add <덱> [--at N] (--file f | --json '{...}' | stdin)
    slide set <덱> <N> (--file f | --json '{...}' | stdin)
    slide rm <덱> <N>        slide mv <덱> <from> <to>        slide dup <덱> <N>
    theme <덱> <테마>

  검사 · 확인
    schema [태그]                         문법 문서 (AI는 코드 쓰기 전에 읽으세요)
    validate <덱>                         문법 검사 (줄 번호 포함)
    check <덱>                            실제 렌더링으로 넘침·깨짐 검사 (Chrome/Edge 필요)
    shot <덱> [--slide N | --all] [--out 파일.png]   스크린샷 PNG
    undo <덱> [--id 버전]   history <덱>  되돌리기

  내보내기
    export <덱> --format html|pdf|png [--out 경로]

  문서 (코글 · .kg.html)
    doc new <이름> [--template report|official|paper|resume|plan|letter] [--title "…"]
    doc list | cat <이름> | write <이름> [--file f | stdin]
    doc outline <이름>            장/절 구조·그림·표·각주 개수
    doc block add|set|rm|mv <이름> ...   (블록 번호는 1부터)
    doc vars <이름> --set 학교명=트레이고
    doc validate <이름>            종료코드 0/2
    doc check <이름>               쪽 넘침·고아 제목·깨진 그림 점검 (Chrome/Edge)
    doc shot <이름> --page N [--out 파일.png]
    doc export <이름> --format pdf|html|docx|hwpx|md|txt [--out 경로]
    doc schema [태그]   doc undo <이름>   doc history <이름>   doc templates

  시트 (코셀 · .cs.html)
    sheet new <이름> --template budget|grades|inventory|survey|schedule|blank    sheet list | cat <이름> | write <이름> [--file f | stdin]
    sheet outline <이름>                  시트 목록·사용 범위·수식 수·오류 수·이름 정의
    sheet get <이름> <시트!범위> [--values|--formulas|--json]
    sheet set <이름> <시트!셀|범위> <값|=수식> | --json '[[..],[..]]'
    sheet row add|rm|mv <이름> <시트> <N> [--count N] [--to N]
    sheet col add|rm|mv <이름> <시트> <A> [--count N] [--to B]
    sheet sheet add|rm|rename|mv <이름> <시트> [--to 이름|--as 이름]
    sheet style|format|cond|validate|chart <이름> <시트> --range A1:B2 --… (속성)
    sheet calc <이름> [--expr "=SUM(성적!B2:B3)"] [--sheet 시트]
    sheet validate <이름>                 문법·수식·순환·깨진 참조 (종료코드 0/2)
    sheet check <이름>                    숫자-문자열·빈 머리글·중복 키·범위 불일치
    sheet shot <이름> [--sheet 시트] [--range A1:H20] [--out 파일.png]
    sheet import <파일.csv|xlsx> --as <이름>
    sheet export <이름> --format xlsx|csv|tsv|md|html|pdf [--out 경로] [--safe]
    sheet undo <이름> | history <이름>
    sheet schema [태그|함수]

  영상 (TRAY Cut · .cut.html)
    video list | new <이름> [--title 제목] [--preset youtube-1080p|shorts-9x16] | cat <이름>
    video write <이름> [--file f | stdin] [--force]      프로젝트 코드 덮어쓰기 (오류가 늘면 거부)
    video validate <이름>                 문법·참조 검사 (종료코드 0/2)
    video schema [태그]                   TRAY Cut 문법(JSON)
    video open [<이름>]                   브라우저에서 편집 화면 열기 (tray-point serve 실행 중일 때)
    video delete <이름>                   프로젝트 삭제 (파일만)
    video info                            ffmpeg 준비 상태·TRAY Cut 버전

  연동
    mcp                                   MCP 서버(stdio)로 실행
    goto <덱> <N>                         열려 있는 화면을 N번 슬라이드로 이동 (서버 실행 중일 때)
    info                                  경로·MCP 설정 JSON 출력

  공통 옵션:  --root <작업폴더>   --json (JSON으로 출력)
  slide 명세(JSON) 예:
    {"layout":"two-col","title":"제목","bullets":["하나","둘"],"steps":true,"notes":"발표 노트"}
`;

function parseArgs(argv) {
  const pos = [], flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2), eq = k.indexOf('=');
      if (eq >= 0) flags[k.slice(0, eq)] = k.slice(eq + 1);
      else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) flags[k] = argv[++i];
      else flags[k] = true;
    } else pos.push(a);
  }
  return { pos, flags };
}

function resolveRoot(flags) {
  if (flags.root && flags.root !== true) return path.resolve(String(flags.root));
  if (process.env.TRAY_WORKSPACE) return path.resolve(process.env.TRAY_WORKSPACE);
  try { if (fs.readdirSync(process.cwd()).some(f => f.endsWith('.tp.html') || f.endsWith('.kg.html') || f.endsWith('.cs.html') || f.endsWith('.cut.html'))) return process.cwd(); } catch (e) {}
  return path.join(os.homedir(), 'TRAY Office');
}
function seedWorkspace(root) {
  fs.mkdirSync(root, { recursive: true });
  if (fs.readdirSync(root).some(f => f.endsWith('.tp.html') || f.endsWith('.kg.html') || f.endsWith('.cs.html') || f.endsWith('.cut.html'))) return;
  const tpl = path.resolve(__dirname, '..', 'workspace-template');
  if (!fs.existsSync(tpl)) return;
  for (const f of fs.readdirSync(tpl)) { const dst = path.join(root, f); if (!fs.existsSync(dst)) fs.cpSync(path.join(tpl, f), dst, { recursive: true }); }
}
function readStdin() {
  return new Promise(resolve => {
    if (process.stdin.isTTY) return resolve('');
    let t = ''; process.stdin.setEncoding('utf8');
    process.stdin.on('data', c => t += c); process.stdin.on('end', () => resolve(t));
  });
}
async function inputFor(flags) {
  if (flags.file && flags.file !== true) return { text: fs.readFileSync(String(flags.file), 'utf8'), kind: 'file' };
  if (flags.json && flags.json !== true) return { text: String(flags.json), kind: 'json' };
  const t = await readStdin();
  if (!t.trim()) throw new ops.OpError('입력이 없습니다. --file 경로, --json \'{...}\', 또는 표준입력으로 전달하세요.');
  return { text: t, kind: /^\s*</.test(t) ? 'source' : 'json' };
}
function slideInput(inp) {
  if (inp.kind === 'json') { try { return { spec: JSON.parse(inp.text) }; } catch (e) { throw new ops.OpError('--json 값이 올바른 JSON이 아닙니다: ' + e.message); } }
  return { source: inp.text };
}

function human(cmd, r) {
  const L = [];
  switch (cmd) {
    case 'list': if (!r.length) return '덱이 없습니다. `tray-point new <이름>` 으로 만드세요.'; r.forEach(d => L.push(`${d.name.padEnd(24)} ${String(d.slides).padStart(3)}장  ${d.theme.padEnd(12)} ${d.title}`)); return L.join('\n');
    case 'outline':
      L.push(`${r.name} — "${r.title}"  테마 ${r.theme}  ${r.count}장`);
      r.slides.forEach(s => L.push(`${String(s.n).padStart(3)}. [${s.layout}] ${s.title || '(제목 없음)'}  ·  ${Object.entries(s.elements).map(([k, v]) => v > 1 ? k + '×' + v : k).join(' ')}${s.clickSteps ? `  ·  클릭 ${s.clickSteps}단계` : ''}${s.notes ? '  ·  노트 있음' : ''}`));
      return L.join('\n');
    case 'validate':
      if (!r.diagnostics.length) return `✓ ${r.name}: 문제 없음`;
      L.push(`${r.ok ? '✓' : '✗'} ${r.name}: 오류 ${r.errors}, 경고 ${r.warnings}`);
      r.diagnostics.forEach(d => L.push(`  ${d.level === 'error' ? '오류' : d.level === 'warn' ? '경고' : '참고'} 줄 ${d.line}: ${d.message}`));
      return L.join('\n');
    case 'check':
      L.push(`${r.ok ? '✓' : '✗'} ${r.name}: ${r.slidesChecked}장 검사, 문제 있는 슬라이드 ${r.problemSlides.length}장, 문법 오류 ${r.syntaxErrors}개`);
      r.problemSlides.forEach(s => { L.push(`  슬라이드 ${s.slide} (${s.title})`); s.issues.forEach(i => L.push(`    - ${i.type}${i.el ? ' ' + i.el : ''}${i.hint ? ' → ' + i.hint : ''}`)); });
      r.diagnostics.forEach(d => L.push(`  ${d.level === 'error' ? '오류' : '경고'} 줄 ${d.line}: ${d.message}`));
      return L.join('\n');
    case 'shot': return r.files.join('\n') + '\n' + r.note;
    default: return JSON.stringify(r, null, 2);
  }
}

function humanDoc(cmd, r) {
  const L = [];
  switch (cmd) {
    case 'list':
      if (!r.length) return '문서가 없습니다. `tray-point doc new <이름>` 으로 만드세요.';
      r.forEach(d => L.push(`${d.name.padEnd(24)} ${String(d.sections).padStart(2)}장  ${(d.doctype || '-').padEnd(9)} ${d.title}`));
      return L.join('\n');
    case 'outline': {
      L.push(`${r.name} — "${r.title}"  ${r.mode} · ${r.size} · 번호 ${r.numbering}  (블록 ${r.blocks})`);
      r.headings.forEach(h => L.push(`${'  '.repeat(h.level - 1)}${h.num ? h.num + ' ' : ''}${h.title}`));
      if (r.figures.length) L.push('그림: ' + r.figures.map(f => f.num + ' ' + f.caption).join(' / '));
      if (r.tables.length) L.push('표: ' + r.tables.map(t => t.num + ' ' + t.caption).join(' / '));
      if (r.footnotes.length) L.push('각주 ' + r.footnotes.length + '개, 참고문헌 ' + r.refs.length + '개');
      return L.join('\n');
    }
    case 'validate':
      if (!r.diagnostics.length) return `✓ ${r.name}: 문제 없음`;
      L.push(`${r.ok ? '✓' : '✗'} ${r.name}: 오류 ${r.errors}, 경고 ${r.warnings}`);
      r.diagnostics.forEach(d => L.push(`  ${d.level === 'error' ? '오류' : d.level === 'warn' ? '경고' : '참고'} 줄 ${d.line}: ${d.message}`));
      return L.join('\n');
    case 'check':
      L.push(`${r.ok ? '✓' : '✗'} ${r.name}: ${r.pages != null ? r.pages + '쪽, ' : ''}문제 ${r.issues.length}개, 문법 오류 ${r.syntaxErrors}개`);
      if (r.note) L.push('  ' + r.note);
      r.issues.forEach(i => L.push(`  - [${i.type}] ${i.message}`));
      r.diagnostics.forEach(d => L.push(`  ${d.level === 'error' ? '오류' : '경고'} 줄 ${d.line}: ${d.message}`));
      return L.join('\n');
    case 'shot': return r.files.join('\n') + (r.size ? `\n(${r.size.width}×${r.size.height}px)` : '');
    case 'export':
      L.push(`${r.format.toUpperCase()} → ${r.file} (${(r.bytes / 1024).toFixed(1)}KB)`);
      if (r.pages != null) L.push(`  쪽: PDF ${r.pages}${r.screenPages != null ? ` / 화면 ${r.screenPages}` : ''}`);
      if (r.validation) L.push(`  구조 검증: ${r.validation.ok ? '✓ 통과' : '✗ 문제'} (파트 ${r.validation.parts.length}개)`);
      if (r.media != null) L.push(`  그림 ${r.media}개`);
      if (r.warnings && r.warnings.length) { L.push('  경고:'); r.warnings.slice(0, 12).forEach(w => L.push('   - ' + w)); }
      if (r.note) L.push('  ' + r.note);
      return L.join('\n');
    case 'blocks': return r.blocks.map(b => `${String(b.n).padStart(3)}. [${b.kind}] ${b.num ? b.num + ' ' : ''}${b.text.slice(0, 50)}  (줄 ${b.line})`).join('\n');
    default: return JSON.stringify(r, null, 2);
  }
}

async function docCommand(ws, pos, flags, out) {
  const docOps = require('../server/doc-ops.js');
  const sub = pos[0];
  const need = (v, what) => { if (v == null || v === '') throw new ops.OpError(`${what}이(가) 필요합니다. (tray-point doc ...)`); return v; };
  const int = (v, what) => { const n = parseInt(v); if (isNaN(n)) throw new ops.OpError(`${what}은(는) 숫자여야 합니다.`); return n; };
  const name = pos[1];
  switch (sub) {
    case 'schema': { const S = require('../engine/doc-schema.js'); const r = S.describe(pos[1]); if (!r) throw new ops.OpError(`알 수 없는 태그 "${pos[1]}"`); return console.log(JSON.stringify(r, null, 2)); }
    case 'templates': return console.log((docOps.templateNames().join('\n') || '(템플릿 없음)'));
    case 'list': return out('list', docOps.listDocs(ws));
    case 'new': return out('new', docOps.newDoc(ws, need(name, '문서 이름'), { template: flags.template === true ? 'report' : flags.template, title: flags.title === true ? undefined : flags.title, author: flags.author === true ? undefined : flags.author }));
    case 'cat': return console.log(docOps.readDoc(ws, need(name, '문서 이름')).source);
    case 'write': { const inp = await inputFor(Object.assign({}, flags, flags.json ? { json: undefined } : {})); return out('write', docOps.writeDoc(ws, need(name, '문서 이름'), inp.text, { force: flags.force === true })); }
    case 'outline': return out('outline', docOps.outline(ws, need(name, '문서 이름')));
    case 'blocks': { const d = docOps.readDoc(ws, need(name, '문서 이름')); return out('blocks', { name: d.name, blocks: docOps.blockList(docOps.buildModel(ws, d.source)) }); }
    case 'block': {
      const op = pos[1], nm = pos[2];
      switch (op) {
        case 'add': {
          const inp = await inputFor(flags);
          return out('write', docOps.insertSource(ws, need(nm, '문서 이름'), { at: flags.at ? int(flags.at, '--at') : undefined, source: inp.text }));
        }
        case 'set': return out('write', docOps.updateBlock(ws, need(nm, '문서 이름'), int(pos[3], '블록 번호'), { source: (await inputFor(flags)).text }));
        case 'rm': return out('write', docOps.removeBlock(ws, need(nm, '문서 이름'), int(pos[3], '블록 번호')));
        case 'mv': return out('write', docOps.moveBlock(ws, need(nm, '문서 이름'), int(pos[3], 'from'), int(pos[4], 'to')));
        default: throw new ops.OpError('doc block 하위 명령: add | set | rm | mv');
      }
    }
    case 'vars': {
      const updates = {};
      const sets = [].concat(flags.set || []);
      sets.forEach(s => { const i = String(s).indexOf('='); if (i > 0) updates[String(s).slice(0, i)] = String(s).slice(i + 1); });
      if (!Object.keys(updates).length) throw new ops.OpError('--set 이름=값 형태로 지정하세요. 예: --set 학교명=트레이고');
      return out('write', docOps.setVars(ws, need(name, '문서 이름'), updates));
    }
    case 'validate': { const r = docOps.validate(ws, need(name, '문서 이름')); out('validate', r); if (!r.ok) process.exitCode = 2; return; }
    case 'history': return out('history', docOps.history(ws, need(name, '문서 이름')));
    case 'undo': return out('write', docOps.undo(ws, need(name, '문서 이름'), flags.id === true ? undefined : flags.id));
    case 'check': { const r = await require('../server/doc-tools.js').check(ws, need(name, '문서 이름')); out('check', r); if (!r.ok) process.exitCode = 2; return; }
    case 'shot': return out('shot', await require('../server/doc-tools.js').shot(ws, need(name, '문서 이름'), { page: flags.page ? int(flags.page, '--page') : 1, out: flags.out === true ? undefined : flags.out }));
    case 'export': return out('export', await require('../server/doc-tools.js').exportDoc(ws, need(name, '문서 이름'), flags.format === true ? 'pdf' : (flags.format || 'pdf'), flags.out === true ? undefined : flags.out));
    default: throw new ops.OpError('doc 하위 명령: schema | templates | new | list | cat | write | outline | blocks | block | vars | validate | check | shot | export | undo | history');
  }
}

function humanSheet(cmd, r) {
  const L = [];
  const table = rows => {
    const w = [];
    rows.forEach(row => row.forEach((v, i) => w[i] = Math.max(w[i] || 0, String(v).length)));
    return rows.map(row => row.map((v, i) => String(v).padEnd(w[i])).join('  ')).join('\n');
  };
  switch (cmd) {
    case 'new': case 'write': case 'set': return `✓ ${r.name}: 시트 ${r.sheets != null ? r.sheets : '-'}개, 수식 ${r.formulas != null ? r.formulas : '-'}개, 오류 ${r.errors != null ? r.errors : 0}`;
    case 'list': if (!r.length) return '시트가 없습니다. `tray-point sheet new <이름> --template budget` 으로 만드세요.'; return table([['이름', '시트', '칸', '수식', '오류', '제목']].concat(r.map(s => [s.name, (s.sheets || []).join(','), s.cells, s.formulas, s.errors, s.title || ''])));
    case 'outline':
      L.push(`${r.name} — "${r.title}"  테마 ${r.theme}  시트 ${r.sheets.length}개  수식 ${r.formulas}  오류 ${r.errors}`);
      r.sheets.forEach(s => L.push(`  [${s.name}] ${s.used || '-'}  칸 ${s.cells}  수식 ${s.formulas}  오류 ${s.errors}  고정 ${s.freeze.rows},${s.freeze.cols}  줄 ${s.line}`));
      if (r.names.length) L.push('  이름: ' + r.names.map(n => `${n.id}=${n.ref || n.value}`).join(', '));
      return L.join('\n');
    case 'get': return `[${r.sheet}!${r.range}]\n` + table(r.rows.map(row => row.map(v => v == null ? '' : (typeof v === 'object' ? JSON.stringify(v) : v))));
    case 'calc': {
      if (r.expr) return `${r.expr} = ${r.display}${r.error ? '  (' + r.error + ')' : ''}`;
      return r.values ? r.values.map(v => `${v.sheet}: 칸 ${v.cells}, 오류 ${v.errors}`).join('\n') : JSON.stringify(r);
    }
    case 'validate':
      if (!r.diagnostics.length) return `✓ ${r.name}: 문제 없음`;
      L.push(`${r.ok ? '✓' : '✗'} ${r.name}: 오류 ${r.errors}, 경고 ${r.warnings}`);
      r.diagnostics.forEach(d => L.push(`  ${d.level === 'error' ? '오류' : d.level === 'warn' ? '경고' : '참고'} 줄 ${d.line}: ${d.message}`));
      return L.join('\n');
    case 'check':
      L.push(`${r.ok ? '✓' : '✗'} ${r.name}: 칸 ${r.cells}, 수식 ${r.formulas}, 수식 오류 ${r.errors}, 품질 문제 ${r.issues.length}개`);
      r.issues.forEach(i => L.push(`  - [${i.type}] ${i.message}`));
      return L.join('\n');
    case 'export':
      L.push(`${r.format.toUpperCase()} → ${r.file} (${(r.bytes / 1024).toFixed(1)}KB)`);
      if (r.rows != null) L.push(`  ${r.rows}행 × ${r.cols}열`);
      if (r.pages != null) L.push(`  PDF ${r.pages}쪽`);
      if (r.validation) L.push(`  구조 검증: ${r.validation.ok ? '✓ 통과' : '✗ 문제'} (파트 ${r.validation.parts.length}개)`);
      (r.warnings || []).slice(0, 10).forEach(w => L.push('  경고: ' + w));
      if (r.note) L.push('  ' + r.note);
      return L.join('\n');
    case 'import':
      L.push(`가져왔습니다 → ${r.name} (${r.format}, 시트 ${r.sheets}, ${r.rows}행, 칸 ${r.cells})`);
      if (r.errors) L.push(`  ✗ 오류 ${r.errors}`); else L.push('  ✓ validate 0오류');
      (r.warnings || []).forEach(w => L.push('  경고: ' + w));
      return L.join('\n');
    case 'shot': return r.files.join('\n');
    case 'history': return r.length ? r.map(h => `${h.id}  ${h.size}B`).join('\n') : '(이전 버전 없음)';
    default: return JSON.stringify(r, null, 2);
  }
}

async function sheetCommand(ws, pos, flags, out) {
  const SO = require('../server/sheet-ops.js');
  const sub = pos[0];
  const need = (v, what) => { if (v == null || v === '') throw new ops.OpError(`${what}이(가) 필요합니다. (tray-point sheet …)`); return v; };
  const int = (v, what) => { const n = parseInt(v); if (isNaN(n)) throw new ops.OpError(`${what}은(는) 숫자여야 합니다.`); return n; };
  const name = pos[1];
  const attrFromFlags = (allow) => {
    const attrs = [];
    for (const [k, v] of Object.entries(flags)) {
      if (['root', 'json', 'file', 'as', 'template', 'encoding', 'delimiter'].includes(k)) continue;
      if (v === true) attrs.push(`${k}="true"`);
      else if (allow.includes(k) || allow.length === 0) attrs.push(`${k}="${String(v).replace(/"/g, '&quot;')}"`);
    }
    return attrs.join(' ');
  };
  const tagMarkup = (kind, nm, sh) => {
    const range = flags.range || (pos[3] && /^[A-Za-z0-9\uAC00-\uD7A3_]+![A-Za-z]/.test(pos[3]) ? null : pos[3]);
    if (!range) throw new ops.OpError('--range A1:B2 가 필요합니다.');
    const allow = kind === 'style' ? ['bold', 'italic', 'underline', 'strike', 'wrap', 'align', 'valign', 'bg', 'color', 'border', 'font', 'size']
      : kind === 'format' ? ['type', 'decimals', 'thousands', 'pattern', 'currency']
        : kind === 'cond' ? ['rule', 'value', 'value2', 'bg', 'color', 'bold']
          : kind === 'validate' ? ['type', 'min', 'max', 'list', 'message', 'formula']
            : ['type', 'title', 'data', 'at', 'size'];
    const attrs = [`range="${range}"`].concat(allow.filter(k => flags[k] != null && k !== 'range').map(k => `${k}="${flags[k] === true ? 'true' : String(flags[k]).replace(/"/g, '&quot;')}"`));
    return `<${kind} ${attrs.join(' ')}/>`;
  };
  switch (sub) {
    case 'schema': { const S = require('../engine/sheet-schema.js'); const r = S.describe(pos[1]); if (!r) throw new ops.OpError(`알 수 없는 태그/함수 "${pos[1]}"`); return console.log(JSON.stringify(r, null, 2)); }
    case 'templates': return console.log(SO.templateNames().join('\n'));
    case 'list': return out('list', SO.listSheets(ws));
    case 'new': return out('new', SO.newSheet(ws, need(name, '시트 이름'), { template: flags.template === true ? 'blank' : (flags.template || 'blank') }));
    case 'cat': return console.log(SO.load(ws, need(name, '시트 이름')).source);
    case 'write': { const inp = await inputFor(Object.assign({}, flags, flags.json ? { json: undefined } : {})); return out('write', SO.writeSheet(ws, need(name, '시트 이름'), inp.text, { force: flags.force === true })); }
    case 'outline': return out('outline', SO.outline(ws, need(name, '시트 이름')));
    case 'get': {
      const ref = pos[2];
      const mode = flags.formulas ? 'formulas' : flags.json ? 'json' : 'values';
      const r = SO.get(ws, need(name, '시트 이름'), ref || 'A1:H30', { formulas: mode === 'formulas', json: mode === 'json' });
      return out('get', flags.json === true ? r : Object.assign({}, r, { rows: r.rows }));
    }
    case 'set': {
      const ref = need(pos[2], '범위(예: 성적!B2)');
      let values;
      if (flags.json && flags.json !== true) { values = JSON.parse(String(flags.json)); if (!Array.isArray(values)) values = [[values]]; if (!Array.isArray(values[0])) values = values.map(v => [v]); }
      else if (pos.length >= 4) values = [[pos[3]]];
      else { const t = (await inputFor(flags)).text; try { values = JSON.parse(t); if (!Array.isArray(values)) values = [[values]]; if (!Array.isArray(values[0])) values = values.map(v => [v]); } catch (e) { values = [[t.trim()]]; } }
      return out('write', SO.setCells(ws, need(name, '시트 이름'), ref, values));
    }
    case 'row': case 'col': {
      const op = pos[1], nm = pos[2], sh = pos[3], at = pos[4];
      const isRow = sub === 'row';
      const countFlag = flags.count === true ? 1 : int(flags.count || 1, '--count');
      if (op === 'add') return out('write', isRow ? SO.rowAdd(ws, need(nm, '시트 이름'), need(sh, '시트 이름'), int(at, '행 번호'), countFlag) : SO.colAdd(ws, need(nm, '시트 이름'), need(sh, '시트 이름'), at, countFlag));
      if (op === 'rm') return out('write', isRow ? SO.rowRm(ws, need(nm, '시트 이름'), need(sh, '시트 이름'), int(at, '행 번호'), countFlag) : SO.colRm(ws, need(nm, '시트 이름'), need(sh, '시트 이름'), at, countFlag));
      if (op === 'mv') return ut_op_mv();
      function ut_op_mv() {
        const to = flags.to || pos[5];
        if (!to) throw new ops.OpError('이동할 위치가 필요합니다. (--to 또는 마지막 인자)');
        return out('write', isRow ? SO.rowMv(ws, need(nm, '시트 이름'), need(sh, '시트 이름'), int(at, '행 번호'), int(to, '행 번호')) : SO.colMv(ws, need(nm, '시트 이름'), need(sh, '시트 이름'), at, to));
      }
      throw new ops.OpError(`${sub} 하위 명령: add | rm | mv`);
    }
    case 'sheet': {
      const op = pos[1], nm = pos[2], sh = pos[3];
      if (op === 'add') return out('write', SO.addSheet(ws, need(nm, '시트 이름'), need(sh, '새 시트 이름')));
      if (op === 'rm') return out('write', SO.removeSheet(ws, need(nm, '시트 이름'), need(sh, '시트 이름')));
      if (op === 'rename') return out('write', SO.renameSheet(ws, need(nm, '시트 이름'), need(sh, '시트 이름'), need(flags.as || flags.to || pos[4], '새 이름')));
      if (op === 'mv') return out('write', SO.moveSheet(ws, need(nm, '시트 이름'), need(sh, '시트 이름'), need(flags.to || pos[4], '이동할 시트 이름')));
      throw new ops.OpError('sheet 하위 명령: add | rm | rename | mv');
    }
    case 'validate': {
      if (flags.range) return out('write', SO.addTag(ws, need(pos[1], '시트 이름'), pos[2], tagMarkup('validate', pos[1], pos[2])));
      const r = SO.validate(ws, need(name, '시트 이름')); out('validate', r); if (!r.ok) process.exitCode = 2; return;
    }
    case 'style': case 'format': case 'cond': case 'chart': {
      const nm = pos[1], sh = pos[2];
      return out('write', SO.addTag(ws, need(nm, '시트 이름'), sh || null, tagMarkup(sub, nm, sh)));
    }
    case 'calc': return out('calc', SO.calc(ws, need(name, '시트 이름'), flags.expr === true ? undefined : flags.expr, flags.sheet === true ? undefined : flags.sheet));
    case 'check': { const r = SO.check(ws, need(name, '시트 이름')); out('check', r); if (!r.ok) process.exitCode = 2; return; }
    case 'history': return out('history', SO.history(ws, need(name, '시트 이름')));
    case 'undo': return out('write', SO.undo(ws, need(name, '시트 이름'), flags.id === true ? undefined : flags.id));
    case 'shot': return out('shot', await require('../server/sheet-tools.js').shot(ws, need(name, '시트 이름'), { sheetName: flags.sheet === true ? undefined : flags.sheet, range: flags.range === true ? undefined : flags.range, out: flags.out === true ? undefined : flags.out }));
    case 'export': return out('export', await require('../server/export-sheet.js').exportSheet(ws, need(name, '시트 이름'), flags.format === true ? 'xlsx' : (flags.format || 'xlsx'), flags.out === true ? undefined : flags.out, { safe: flags.safe === true, sheetName: flags.sheet === true ? undefined : flags.sheet, range: flags.range === true ? undefined : flags.range }));
    case 'import': {
      const file = pos[1];
      const asName = flags.as && flags.as !== true ? flags.as : null;
      if (!asName) throw new ops.OpError('--as <이름> 이 필요합니다. 예: tray-point sheet import data.xlsx --as 매출');
      return out('import', require('../server/import-sheet.js').importFile(ws, asName, file, { encoding: flags.encoding === true ? undefined : flags.encoding, delimiter: flags.delimiter === true ? undefined : flags.delimiter, sheetName: flags.sheet === true ? undefined : flags.sheet }));
    }
    default: throw new ops.OpError('sheet 하위 명령: schema | templates | new | list | cat | write | outline | get | set | row | col | sheet | style | format | cond | validate | check | calc | shot | import | export | undo | history');
  }
}

function humanVideo(cmd, r) {
  const L = [];
  switch (cmd) {
    case 'list':
      if (!r.length) return '영상 프로젝트가 없습니다. `tray-point video new <이름>` 으로 만드세요.';
      L.push('이름'.padEnd(24) + '클립  오류  제목');
      r.forEach(v => L.push(`${v.name.padEnd(24)} ${String(v.clips || 0).padStart(4)}  ${String(v.errors || 0).padStart(3)}  ${v.title || ''}`));
      return L.join('\n');
    case 'new': return `✓ ${r.name}: 클립 ${r.clips != null ? r.clips : 0} · 오류 ${r.errors != null ? r.errors : 0} · 경고 ${r.warnings != null ? r.warnings : 0}`;
    case 'write': return `✓ ${r.name}: 오류 ${r.errors != null ? r.errors : 0} · 경고 ${r.warnings != null ? r.warnings : 0}`;
    case 'validate':
      if (!r.diagnostics.length) return `✓ ${r.name}: 문제 없음`;
      L.push(`${r.ok ? '✓' : '✗'} ${r.name}: 오류 ${r.errors}, 경고 ${r.warnings}`);
      r.diagnostics.forEach(d => L.push(`  ${d.level === 'error' ? '오류' : '경고'} 줄 ${d.line}: ${d.message}`));
      return L.join('\n');
    case 'delete': return `✓ ${r.name} 삭제됨 (${r.deleted})`;
    case 'info': return `TRAY Cut ${r.version || '?'} · ffmpeg ${r.ffmpeg && r.ffmpeg.ffmpeg ? (r.ffmpeg.version + ' (' + r.ffmpeg.path + ')') : '없음 — PATH 또는 TRAY_CUT_FFMPEG'}`;
    default: return JSON.stringify(r, null, 2);
  }
}

async function videoCommand(ws, pos, flags, out) {
  const cutOps = require('../server/cut-ops.js');
  const sub = pos[0] || 'list';
  const name = pos[1];
  const need = (v, what) => { if (v == null || v === '') throw new ops.OpError(`${what}이(가) 필요합니다. (tray-point video …)`); return v; };
  switch (sub) {
    case 'list': return out('list', cutOps.listCuts(ws));
    case 'new': return out('new', cutOps.newCut(ws, need(name, '영상 이름'), { title: flags.title === true ? undefined : flags.title, preset: flags.preset === true ? undefined : flags.preset, size: flags.size === true ? undefined : flags.size }));
    case 'cat': return console.log(cutOps.readCut(ws, need(name, '영상 이름')).source);
    case 'write': { const inp = await inputFor(Object.assign({}, flags, flags.json ? { json: undefined } : {})); return out('write', cutOps.writeCut(ws, need(name, '영상 이름'), inp.text, { force: flags.force === true })); }
    case 'validate': { const r = cutOps.validateCut(ws, need(name, '영상 이름')); out('validate', r); if (!r.ok) process.exitCode = 2; return; }
    case 'schema': return console.log(JSON.stringify(cutOps.schema(name), null, 2));
    case 'delete': return out('delete', cutOps.deleteCut(ws, need(name, '영상 이름')));
    case 'info': {
      const ff = await cutOps.ffmpegInfo(true);
      let version = null; try { version = require('../third_party/tray-cut/package.json').version; } catch (e) {}
      return out('info', { version, ffmpeg: ff, dir: cutOps.CUT_DIR });
    }
    case 'open': {
      const port = parseInt(flags.port) || 8765;
      const url = `http://127.0.0.1:${port}/?cut=` + (name ? encodeURIComponent(name) : '');
      const r = await fetch(`http://127.0.0.1:${port}/api/cut/list`).catch(() => null);
      if (!r || !r.ok) throw new ops.OpError(`Office 서버(${port})에 연결하지 못했습니다. 먼저 \`tray-point serve\` 를 실행하세요.`);
      console.log(url);
      if (flags.open === true) {
        const { exec } = require('child_process');
        const c = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
        exec(c, () => {});
      }
      return;
    }
    default: throw new ops.OpError('video 하위 명령: list | new | cat | write | validate | schema | open | delete | info');
  }
}

async function main() {
  const { pos, flags } = parseArgs(process.argv.slice(2));
  const cmd = pos[0];
  if (!cmd || cmd === 'help' || flags.help || flags.h) { console.log(HELP); return; }
  const root = resolveRoot(flags);
  if (cmd !== 'schema') seedWorkspace(root);
  const ws = new ops.Workspace(root);
  const out = (c, r) => console.log(flags.json === true ? JSON.stringify(r) : human(c, r));
  const deck = pos[1];
  const need = (v, what) => { if (v == null || v === '') throw new ops.OpError(`${what}이(가) 필요합니다. (tray-point help)`); return v; };
  const int = (v, what) => { const n = parseInt(v); if (isNaN(n)) throw new ops.OpError(`${what}은(는) 숫자여야 합니다.`); return n; };

  switch (cmd) {
    case 'serve': {
      const { createServer } = require('../server/server.js');
      const srv = createServer({ workspace: ws });
      const { url, port } = await srv.listenAuto(parseInt(flags.port) || 8765);
      console.log(`\n  TRAY Point 실행 중 →  ${url}\n  작업 폴더: ${ws.root}\n  (종료: Ctrl+C)\n`);
      if (flags.open) {
        const { exec } = require('child_process');
        const c = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
        exec(c, () => {});
      }
      return;
    }
    case 'mcp': { require('../server/mcp.js').serve(ws); return; }
    case 'doc': return docCommand(ws, pos.slice(1), flags, (c, r) => console.log(flags.json === true ? JSON.stringify(r) : humanDoc(c, r)));
    case 'sheet': return sheetCommand(ws, pos.slice(1), flags, (c, r) => console.log(flags.json === true ? JSON.stringify(r) : humanSheet(c, r)));
    case 'video': return videoCommand(ws, pos.slice(1), flags, (c, r) => console.log(flags.json === true ? JSON.stringify(r) : humanVideo(c, r)));
    case 'info': return out('info', ops.info(ws));
    case 'schema': { const S = require('../engine/schema.js'); const r = S.describe(pos[1]); if (!r) throw new ops.OpError(`알 수 없는 태그 "${pos[1]}"`); return console.log(JSON.stringify(r, null, 2)); }
    case 'list': return out('list', ops.listDecks(ws));
    case 'new': return out('new', ops.newDeck(ws, need(deck, '덱 이름'), { title: flags.title === true ? undefined : flags.title, theme: flags.theme === true ? undefined : flags.theme }));
    case 'outline': return out('outline', ops.outline(ws, need(deck, '덱 이름')));
    case 'cat': { if (flags.slide) return console.log(ops.getSlide(ws, need(deck, '덱 이름'), int(flags.slide, '--slide')).source); return console.log(ops.readDeck(ws, need(deck, '덱 이름')).source); }
    case 'write': { const inp = await inputFor(Object.assign({}, flags, flags.json ? { json: undefined } : {})); return out('write', ops.writeDeck(ws, need(deck, '덱 이름'), inp.text, { force: flags.force === true })); }
    case 'slide': {
      const sub = pos[1], d = pos[2];
      switch (sub) {
        case 'add': return out('slide', ops.addSlide(ws, need(d, '덱 이름'), Object.assign({ at: flags.at ? int(flags.at, '--at') : undefined }, slideInput(await inputFor(flags)))));
        case 'set': return out('slide', ops.updateSlide(ws, need(d, '덱 이름'), int(pos[3], '슬라이드 번호'), slideInput(await inputFor(flags))));
        case 'rm': return out('slide', ops.removeSlide(ws, need(d, '덱 이름'), int(pos[3], '슬라이드 번호')));
        case 'mv': return out('slide', ops.moveSlide(ws, need(d, '덱 이름'), int(pos[3], 'from'), int(pos[4], 'to')));
        case 'dup': return out('slide', ops.duplicateSlide(ws, need(d, '덱 이름'), int(pos[3], '슬라이드 번호')));
        default: throw new ops.OpError('slide 하위 명령: add | set | rm | mv | dup');
      }
    }
    case 'theme': return out('theme', ops.setTheme(ws, need(deck, '덱 이름'), need(pos[2], '테마')));
    case 'validate': { const r = ops.validate(ws, need(deck, '덱 이름')); out('validate', r); if (!r.ok) process.exitCode = 2; return; }
    case 'undo': return out('undo', ops.undo(ws, need(deck, '덱 이름'), flags.id === true ? undefined : flags.id));
    case 'history': return out('history', ops.history(ws, need(deck, '덱 이름')));
    case 'check': { const r = await require('../server/tools.js').check(ws, need(deck, '덱 이름')); out('check', r); if (!r.ok) process.exitCode = 2; return; }
    case 'shot': return out('shot', await require('../server/tools.js').shot(ws, need(deck, '덱 이름'), { slide: flags.slide, all: flags.all === true, out: flags.out === true ? undefined : flags.out, theme: flags.theme === true ? undefined : flags.theme }));
    case 'export': return out('export', await require('../server/tools.js').exportDeck(ws, need(deck, '덱 이름'), flags.format === true ? 'html' : flags.format, flags.out === true ? undefined : flags.out));
    case 'goto': {
      const port = parseInt(flags.port) || 8765;
      const r = await fetch(`http://127.0.0.1:${port}/api/goto`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ deck: need(deck, '덱 이름'), slide: int(pos[2], '슬라이드 번호') }) }).catch(() => null);
      if (!r || !r.ok) throw new ops.OpError(`서버(${port})에 연결하지 못했습니다. 먼저 tray-point serve 를 실행하세요.`);
      return out('goto', { ok: true });
    }
    default: throw new ops.OpError(`알 수 없는 명령 "${cmd}". tray-point help`);
  }
}

main().catch(e => {
  if (e instanceof ops.OpError || e.code === 'TRAY_OP') { console.error('✗ ' + e.message); process.exitCode = 1; }
  else { console.error('✗ 예상치 못한 오류: ' + (e && e.stack || e)); process.exitCode = 1; }
});
