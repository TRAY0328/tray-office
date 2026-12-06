'use strict';
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

/**
 * 채팅 저장소: 작업폴더의 .tray-cut/chat.jsonl 한 파일이 진실의 원천.
 * 사람(터미널/브라우저)과 AI(Claude Code 등 외부 에이전트)가 같은 방을 공유한다.
 * 이 앱은 유료 AI API 를 호출하지 않는다 — 연결된 외부 에이전트가 읽고 답한다.
 */
class ChatStore extends EventEmitter {
  constructor(root) {
    super();
    this.file = path.join(root, '.tray-cut', 'chat.jsonl');
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    this.msgs = [];
    if (fs.existsSync(this.file)) {
      for (const line of fs.readFileSync(this.file, 'utf8').split('\n')) { if (!line.trim()) continue; try { this.msgs.push(JSON.parse(line)); } catch (_) { /* 깨진 줄 무시 */ } }
    }
    this.seq = this.msgs.length ? this.msgs[this.msgs.length - 1].id : 0;
    this.waiters = new Set();      // 현재 대기 중인 long-poll
    this.lastAiSeen = 0;           // 마지막으로 AI 가 wait/listen 한 시각
    this.setMaxListeners(50);
  }
  append({ from = 'human', kind = 'chat', project = null, text }) {
    if (!['human', 'ai', 'system'].includes(from)) throw new Error('from 은 human|ai|system');
    if (!['chat', 'status', 'event'].includes(kind)) throw new Error('kind 는 chat|status|event');
    const t = String(text ?? '').slice(0, 20000);
    if (!t.trim()) throw new Error('빈 메시지입니다.');
    const m = { id: ++this.seq, ts: new Date().toISOString(), from, kind, project, text: t };
    this.msgs.push(m);
    fs.appendFileSync(this.file, JSON.stringify(m) + '\n');
    if (this.msgs.length > 5000) this.msgs = this.msgs.slice(-2000); // 메모리 상한(파일은 유지)
    this.emit('message', m);
    return m;
  }
  since(id = 0, { from, kinds, limit = 200 } = {}) {
    return this.msgs.filter(m => m.id > id && (!from || m.from === from) && (!kinds || kinds.includes(m.kind))).slice(-limit);
  }
  /** long-poll: 조건에 맞는 새 메시지가 생기거나 timeout 이 지나면 반환 */
  wait(since, { from, timeoutMs = 25000, role, signal } = {}) {
    return new Promise(resolve => {
      const check = () => this.since(since, { from, kinds: ['chat'] });
      const first = check();
      if (first.length) return resolve({ messages: first, timedOut: false });
      const w = { role, at: Date.now() }; this.waiters.add(w);
      if (role === 'ai') { this.lastAiSeen = Date.now(); this.emit('presence'); }
      let done = false;
      const finish = (res) => { if (done) return; done = true; clearTimeout(timer); this.off('message', on); this.waiters.delete(w); if (role === 'ai') { this.lastAiSeen = Date.now(); this.emit('presence'); } resolve(res); };
      const on = () => { const n = check(); if (n.length) finish({ messages: n, timedOut: false }); };
      const timer = setTimeout(() => finish({ messages: [], timedOut: true }), timeoutMs);
      this.on('message', on);
      if (signal) signal.addEventListener('abort', () => finish({ messages: [], timedOut: true, aborted: true }), { once: true });
    });
  }
  aiConnected() {
    for (const w of this.waiters) if (w.role === 'ai') return true;
    return Date.now() - this.lastAiSeen < 45000;
  }
}
module.exports = { ChatStore };
