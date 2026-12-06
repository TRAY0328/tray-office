'use strict';
const { COMMANDS } = require('./api');
const { CutError, didYouMean } = require('../engine/errors');

/** 가장 긴 명령 이름 일치("clip add" > "clip") */
function matchCommand(tokens) {
  for (let n = Math.min(2, tokens.length); n >= 1; n--) {
    const key = tokens.slice(0, n).join(' ');
    if (COMMANDS[key]) return { spec: COMMANDS[key], used: n };
  }
  return null;
}

/**
 * argv(명령 이름 포함) → {spec, args}
 * 프로젝트 이름 자동 보완: 첫 위치 인자가 프로젝트가 아니고 current 가 있으면 current 를 끼워 넣는다(채팅용).
 */
function parseArgv(argv, { current, projects } = {}) {
  const m = matchCommand(argv);
  if (!m) {
    const names = Object.keys(COMMANDS);
    const dm = didYouMean(argv.slice(0, 2).join(' '), names).concat(didYouMean(argv[0] || '', names.map(n => n.split(' ')[0]))).filter((v, i, a) => a.indexOf(v) === i);
    throw new CutError(`알 수 없는 명령 "${argv.slice(0, 2).join(' ')}"${dm.length ? ' — 혹시 ' + dm.slice(0, 3).join(', ') + '?' : ''}  (\`tray-cut help\` 로 전체 목록)`, { code: 'UNKNOWN_COMMAND' });
  }
  const { spec } = m; const rest = argv.slice(m.used);
  const args = {}; const pos = []; const kv = {};
  for (let i = 0; i < rest.length; i++) {
    const t = rest[i];
    if (t.startsWith('--') && t.length > 2) {
      let key = t.slice(2); let val;
      const eq = key.indexOf('=');
      if (eq > 0) { val = key.slice(eq + 1); key = key.slice(0, eq); }
      const neg = key.startsWith('no-') && spec.flags[key.slice(3)] === 'bool';
      const k = neg ? key.slice(3) : key;
      const kind = spec.flags[k];
      if (kind === undefined) {
        const dm = didYouMean(k, Object.keys(spec.flags));
        throw new CutError(`"${spec.name}" 에는 --${k} 옵션이 없습니다.${dm.length ? ` 혹시 --${dm[0]}?` : ''}${Object.keys(spec.flags).length ? '  사용 가능: ' + Object.keys(spec.flags).map(f => '--' + f).join(' ') : ''}`, { code: 'UNKNOWN_FLAG' });
      }
      if (kind === 'bool') args[k] = !neg;
      else if (kind === 'any') { if (val === undefined && rest[i + 1] !== undefined && !rest[i + 1].startsWith('--')) val = rest[++i]; args[k] = val === undefined ? true : val; }
      else if (kind === 'list') { const vs = val !== undefined ? [val] : []; while (val === undefined && rest[i + 1] !== undefined && !rest[i + 1].startsWith('--')) vs.push(rest[++i]); args[k] = (args[k] || []).concat(vs); if (!vs.length) throw new CutError(`--${k} 에 값이 필요합니다.`, { code: 'ARGS' }); }
      else { if (val === undefined) { if (rest[i + 1] === undefined) throw new CutError(`--${k} 에 값이 필요합니다.`, { code: 'ARGS' }); val = rest[++i]; } args[k] = kind === 'num' ? numOrThrow(val, k) : val; }
    } else if (spec.kv && /^[\w-]+=/.test(t)) { const e = t.indexOf('='); kv[t.slice(0, e)] = t.slice(e + 1); }
    else pos.push(t);
  }
  if (spec.pos[0] === 'project' && current && projects && pos.length < spec.pos.length + 1) {
    if (!projects.includes(pos[0])) pos.unshift(current);
  }
  if (pos.length > spec.pos.length) throw new CutError(`"${spec.name}" 에 남는 인자가 있습니다: ${pos.slice(spec.pos.length).join(' ')}  (사용법: ${spec.name} ${spec.pos.map(p => '<' + p + '>').join(' ')})`, { code: 'ARGS' });
  spec.pos.forEach((name, i) => { if (pos[i] !== undefined) args[name] = pos[i]; });
  if (spec.kv) args.kv = kv;
  return { spec, args };
}
function numOrThrow(v, k) { const n = Number(v); if (!Number.isFinite(n)) throw new CutError(`--${k} 값은 숫자여야 합니다: "${v}"`, { code: 'ARGS' }); return n; }

module.exports = { parseArgv, matchCommand };
