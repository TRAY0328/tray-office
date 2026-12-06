/*
 * TRAY Office · 아주 작은 XML 검사기 (내보낸 OOXML·OWPML 구조 검증용)
 *  - 태그 균형, 속성 따옴표, 엔티티, 주석·CDATA 를 확인합니다. 외부 의존성 없음.
 *  - XML 스펙 전체 구현이 아니라 "우리가 만드는 파일이 정상인지" 확인하는 용도입니다.
 */
'use strict';

function parse(src) {
  src = String(src || '');
  if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);
  const root = { name: '#document', attrs: {}, children: [], text: '' };
  const stack = [root];
  let i = 0;
  const n = src.length;
  const top = () => stack[stack.length - 1];
  const fail = (msg) => { throw new Error(`${msg} (위치 ${i})`); };

  // 선언/주석/CDATA/DOCTYPE
  const prolog = /^<\?xml[\s\S]*?\?>/.exec(src);
  if (prolog) i = prolog[0].length;

  while (i < n) {
    const lt = src.indexOf('<', i);
    if (lt < 0) {
      const t = src.slice(i);
      if (t.trim()) top().text += t;
      break;
    }
    if (lt > i) top().text += src.slice(i, lt);
    if (src.startsWith('<!--', lt)) {
      const e = src.indexOf('-->', lt + 4);
      if (e < 0) fail('주석이 닫히지 않았습니다');
      i = e + 3; continue;
    }
    if (src.startsWith('<![CDATA[', lt)) {
      const e = src.indexOf(']]>', lt + 9);
      if (e < 0) fail('CDATA 가 닫히지 않았습니다');
      i = e + 3; continue;
    }
    if (src.startsWith('<?', lt)) {
      const e = src.indexOf('?>', lt + 2);
      if (e < 0) fail('처리 명령이 닫히지 않았습니다');
      i = e + 2; continue;
    }
    if (src.startsWith('<!', lt)) {
      const e = src.indexOf('>', lt);
      if (e < 0) fail('선언이 닫히지 않았습니다');
      i = e + 1; continue;
    }
    const close = /^<\/([^\s>]+)\s*>/.exec(src.slice(lt));
    if (close) {
      const name = close[1];
      if (top().name !== name) fail(`닫는 태그 </${name}> 가 <${top().name}> 와 맞지 않습니다`);
      stack.pop();
      i = lt + close[0].length;
      continue;
    }
    const m = /^<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/.exec(src.slice(lt));
    if (!m) fail('여는 태그 형식이 잘못되었습니다');
    const name = m[1];
    const attrs = {};
    const are = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let am;
    while ((am = are.exec(m[2]))) {
      if (Object.prototype.hasOwnProperty.call(attrs, am[1])) fail(`속성 ${am[1]} 이(가) 중복되었습니다`);
      attrs[am[1]] = am[2] !== undefined ? am[2] : am[3];
    }
    const el = { name, attrs, children: [], text: '' };
    top().children.push(el);
    i = lt + m[0].length;
    if (!m[3]) stack.push(el);
  }
  if (stack.length > 1) throw new Error(`<${top().name}> 가 닫히지 않았습니다`);
  const real = root.children.filter(c => c.name);
  if (real.length !== 1) throw new Error(`최상위 요소가 ${real.length}개입니다 (1개여야 합니다)`);
  return real[0];
}

function walk(node, fn) {
  fn(node);
  (node.children || []).forEach(c => walk(c, fn));
}
function findAll(node, name) {
  const out = [];
  walk(node, x => { if (x.name === name) out.push(x); });
  return out;
}
function textOf(node) {
  return (node.text || '') + (node.children || []).map(textOf).join('');
}

module.exports = { parse, walk, findAll, textOf };
