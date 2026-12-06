'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { CutError } = require('../engine/errors');
const { validate } = require('../engine/schema');

const EXT = '.cut.html';
function looksLikeTrayCut(pid) {
  try {
    const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ');
    return /tray-cut|run-browser|ui-smoke|codec-check|test\/run-/.test(cmd) || (process.argv[1] && cmd.includes(path.basename(process.argv[1])));
  } catch (_) { return true; }
}
const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N}_.\- ]{0,63}$/u;

/**
 * 작업폴더: 프로젝트(.cut.html) + 원본 미디어(raw/…, 읽기 전용 취급) + .tray-cut/ 상태.
 * 모든 경로는 safePath 를 통해 작업폴더 안으로 제한한다(.., 절대경로, 심볼릭 링크 탈출 차단).
 */
class Workspace {
  constructor(root) {
    this.root = fs.realpathSync(path.resolve(root));
    this.stateRoot = path.join(this.root, '.tray-cut');
  }

  /** 작업폴더 안 상대경로만 허용. 존재하지 않는 파일은 가장 가까운 존재 상위 폴더의 realpath 로 검사 */
  safePath(rel, { mustExist = false } = {}) {
    if (typeof rel !== 'string' || !rel || rel.includes('\0')) throw new CutError('경로가 비어 있거나 올바르지 않습니다.', { code: 'PATH' });
    if (path.isAbsolute(rel) || /^[a-zA-Z]:[\\/]/.test(rel) || rel.startsWith('\\\\')) throw new CutError(`절대경로는 쓸 수 없습니다: "${rel}" (작업폴더 안 상대경로만 허용)`, { code: 'PATH_ESCAPE' });
    if (/(^|[\\/])\.\.([\\/]|$)/.test(rel)) throw new CutError(`상위 폴더(..)로 나가는 경로는 쓸 수 없습니다: "${rel}"`, { code: 'PATH_ESCAPE' });
    const abs = path.resolve(this.root, rel);
    this._within(abs, rel);
    let probe = abs;
    while (!fs.existsSync(probe)) { const up = path.dirname(probe); if (up === probe) break; probe = up; }
    const real = fs.realpathSync(probe);
    this._within(real, rel, true);
    if (mustExist && !fs.existsSync(abs)) throw new CutError(`파일이 없습니다: ${rel}`, { code: 'NOT_FOUND' });
    return abs;
  }
  _within(abs, rel, link) {
    const r = path.relative(this.root, abs);
    if (r === '..' || r.startsWith('..' + path.sep) || path.isAbsolute(r)) throw new CutError(`작업폴더 밖 경로입니다${link ? '(심볼릭 링크 포함)' : ''}: "${rel}"`, { code: 'PATH_ESCAPE' });
  }

  /** 'ok' | 'missing' | 'outside' (검증용: 경로 탈출과 파일 없음을 구분) */
  fileCheck(rel) {
    try { return fs.existsSync(this.safePath(rel)) ? 'ok' : 'missing'; } catch (e) { return e.code === 'PATH_ESCAPE' ? 'outside' : 'missing'; }
  }

  checkName(name) {
    if (typeof name !== 'string' || !NAME_RE.test(name) || name.endsWith('.') || name.toLowerCase().endsWith(EXT)) throw new CutError(`프로젝트 이름이 올바르지 않습니다: "${name}" (글자·숫자·_-. 공백, 64자 이하, 확장자 제외)`, { code: 'NAME' });
    return name;
  }
  file(name) { return path.join(this.root, this.checkName(name) + EXT); }
  stateDir(name) { const d = path.join(this.stateRoot, this.checkName(name)); fs.mkdirSync(d, { recursive: true }); return d; }
  sub(name, ...p) { const d = path.join(this.stateDir(name), ...p); fs.mkdirSync(d, { recursive: true }); return d; }

  list() {
    return fs.readdirSync(this.root).filter(f => f.endsWith(EXT) && fs.statSync(path.join(this.root, f)).isFile())
      .map(f => { const st = fs.statSync(path.join(this.root, f)); return { name: f.slice(0, -EXT.length), mtime: st.mtimeMs, size: st.size }; }).sort((a, b) => b.mtime - a.mtime);
  }
  exists(name) { return fs.existsSync(this.file(name)); }
  read(name) {
    const f = this.file(name);
    if (!fs.existsSync(f)) {
      const names = this.list().map(x => x.name);
      throw new CutError(`프로젝트 "${name}" 가 없습니다.${names.length ? ' 있는 프로젝트: ' + names.join(', ') : ''}`, { code: 'NO_PROJECT', candidates: names });
    }
    return fs.readFileSync(f, 'utf8');
  }

  _atomic(file, content) {
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, content);
    fs.renameSync(tmp, file);
  }

  /** 항상 백업(undo 가능). "오류가 늘어나는 수정은 거부"(force 로 우회). */
  write(name, content, { force = false, reason = 'write', create = false } = {}) {
    const f = this.file(name);
    const existed = fs.existsSync(f);
    if (!existed && !create) throw new CutError(`프로젝트 "${name}" 가 없습니다. 새로 만들려면 \`cut new\`.`, { code: 'NO_PROJECT' });
    if (typeof content !== 'string' || content.length > 4 * 1024 * 1024) throw new CutError('프로젝트 내용이 비었거나 4MB 를 넘습니다.', { code: 'TOO_LARGE' });
    const opt = { fileCheck: p => this.fileCheck(p) };
    const after = validate(content, opt);
    let before = { errors: [], warnings: [] };
    if (existed) before = validate(fs.readFileSync(f, 'utf8'), opt);
    if (!force && after.errors.length > before.errors.length) {
      const fresh = after.errors.filter(e => !before.errors.some(b => b.message === e.message));
      throw new CutError(`이 수정은 오류를 ${before.errors.length}개 → ${after.errors.length}개로 늘립니다. 저장하지 않았습니다.\n` + fresh.slice(0, 5).map(e => ` - ${e.line ? `줄 ${e.line}: ` : ''}${e.message}`).join('\n'),
        { code: 'WOULD_ADD_ERRORS', hint: '수정 내용을 고치거나 --force 로 강제 저장하세요.', candidates: fresh });
    }
    if (existed) this._backup(name, reason);
    this._atomic(f, content);
    return { errors: after.errors, warnings: after.warnings, beforeErrors: before.errors.length };
  }

  _histDir(name) { return this.sub(name, 'history'); }
  _backup(name, reason) {
    const d = this._histDir(name);
    const n = fs.readdirSync(d).filter(x => x.endsWith('.bak')).length;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    fs.copyFileSync(this.file(name), path.join(d, `${String(Date.now()).slice(-9)}${String(n + 1).padStart(4, '0')}_${stamp}_${String(reason).replace(/[^\w-]/g, '')}.bak`));
    const all = fs.readdirSync(d).filter(x => x.endsWith('.bak')).sort();
    for (const old of all.slice(0, Math.max(0, all.length - 200))) fs.unlinkSync(path.join(d, old));
  }
  history(name) {
    const d = this._histDir(name);
    return fs.readdirSync(d).filter(x => x.endsWith('.bak')).sort().map(f => ({ file: f, mtime: fs.statSync(path.join(d, f)).mtimeMs }));
  }
  undo(name) {
    const d = this._histDir(name); const h = this.history(name);
    if (!h.length) throw new CutError('되돌릴 이력이 없습니다.', { code: 'NO_HISTORY' });
    const last = h[h.length - 1]; const p = path.join(d, last.file);
    this._atomic(this.file(name), fs.readFileSync(p));
    fs.unlinkSync(p);
    return { restored: last.file, remaining: h.length - 1 };
  }

  /** 렌더/분석 동시 실행 상한(기본 1): pid 락 파일. 이 프로세스 안에서도 중복 획득을 막는다. */
  acquireRenderLock(label = 'render') {
    fs.mkdirSync(this.stateRoot, { recursive: true });
    const lock = path.join(this.stateRoot, 'render.lock');
    if (fs.existsSync(lock)) {
      let j = null; try { j = JSON.parse(fs.readFileSync(lock, 'utf8')); } catch (_) { /* 깨진 락은 무시 */ }
      if (j) {
        let alive = true; try { process.kill(j.pid, 0); } catch (_) { alive = false; }
        // PID 재사용(컨테이너에서 흔함)으로 죽은 작업의 락이 남는 경우를 걸러낸다
        if (alive && process.platform === 'linux' && j.pid !== process.pid && !looksLikeTrayCut(j.pid)) alive = false;
        if (alive && j.at && Date.now() - j.at > 12 * 3600 * 1000) alive = false;
        if (alive) throw new CutError(`다른 작업(${j.label}, pid ${j.pid})이 실행 중입니다. 끝난 뒤 다시 시도하세요. (동시 실행 상한 1)`, { code: 'BUSY' });
        try { fs.unlinkSync(lock); } catch (_) { /* */ }
      }
    }
    const token = crypto.randomBytes(6).toString('hex');
    fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, label, token, at: Date.now() }));
    return () => { try { const j = JSON.parse(fs.readFileSync(lock, 'utf8')); if (j.token === token) fs.unlinkSync(lock); } catch (_) { /* */ } };
  }
}

module.exports = { Workspace, EXT };
