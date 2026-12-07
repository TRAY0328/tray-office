/*
 * TRAY Office · AI 연결 (무료 로컬 + API 키)
 *
 *   공식 CLI(claude·codex·gemini)가 없어도 앱 안 대화창이 동작하도록,
 *   로컬에서 도는 무료 모델(Ollama, LM Studio)과 API 키 방식(OpenAI, Anthropic,
 *   Google Gemini, OpenAI 호환 서버)을 같은 인터페이스로 다룹니다.
 *
 *   - 키는 이 컴퓨터의 작업 폴더(.tray/ai.json)에만 저장하고, 화면에는 가린 값만 돌려줍니다.
 *   - 외부 라이브러리 0개(Node 내장 http/https/fetch 사용).
 *   - 모든 실패는 { ok:false, error, hint } 로 돌려주어 화면이 안내로 이어갈 수 있게 합니다.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const https = require('https');
const http = require('http');

const TIMEOUT = 12000;   // 연결 진단
const CHAT_TIMEOUT = 180000;

/* ───────────────────────── 정의 ───────────────────────── */
const PROVIDERS = [
  {
    id: 'ollama', group: 'local', label: 'Ollama', free: true, needsKey: false,
    base: 'http://127.0.0.1:11434', defaultModel: 'llama3.2',
    install: 'https://ollama.com/download', installCmd: 'ollama pull llama3.2',
    docs: 'https://ollama.com',
  },
  {
    id: 'lmstudio', group: 'local', label: 'LM Studio', free: true, needsKey: false,
    base: 'http://127.0.0.1:1234', defaultModel: '',
    install: 'https://lmstudio.ai', installCmd: '',
    docs: 'https://lmstudio.ai/docs/app/api',
  },
  {
    id: 'openai', group: 'api', label: 'OpenAI', free: false, needsKey: true,
    base: 'https://api.openai.com/v1', defaultModel: 'gpt-4o-mini',
    install: 'https://platform.openai.com/api-keys', docs: 'https://platform.openai.com/docs',
  },
  {
    id: 'anthropic', group: 'api', label: 'Anthropic (Claude)', free: false, needsKey: true,
    base: 'https://api.anthropic.com/v1', defaultModel: 'claude-3-5-haiku-latest',
    install: 'https://console.anthropic.com/settings/keys', docs: 'https://docs.anthropic.com',
  },
  {
    id: 'gemini', group: 'api', label: 'Google Gemini', free: false, needsKey: true,
    base: 'https://generativelanguage.googleapis.com/v1beta', defaultModel: 'gemini-2.0-flash',
    install: 'https://aistudio.google.com/apikey', docs: 'https://ai.google.dev/gemini-api/docs',
  },
  {
    id: 'custom', group: 'api', label: 'OpenAI 호환 서버', free: true, needsKey: false,
    base: '', defaultModel: '',
    install: '', docs: '', custom: true,
  },
];
const byId = id => PROVIDERS.find(p => p.id === id) || null;

/* ───────────────────────── 설정 파일 ───────────────────────── */
function settingsFile(ws) { return path.join(ws || '.', '.tray', 'ai.json'); }

function readSettings(ws) {
  try {
    const j = JSON.parse(fs.readFileSync(settingsFile(ws), 'utf8'));
    return j && typeof j === 'object' ? j : {};
  } catch (e) { return {}; }
}

function writeSettings(ws, obj) {
  const f = settingsFile(ws);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = f + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  try { fs.chmodSync(tmp, 0o600); } catch (e) { /* Windows */ }
  fs.renameSync(tmp, f);
}

function mask(key) {
  const s = String(key || '');
  if (!s) return '';
  if (s.length <= 8) return '••••';
  return s.slice(0, 3) + '••••' + s.slice(-4);
}

function entry(ws, id) {
  const s = readSettings(ws);
  return (s.providers && s.providers[id]) || {};
}

function save(ws, id, patch) {
  const s = readSettings(ws);
  s.providers = s.providers || {};
  const cur = s.providers[id] || {};
  const next = Object.assign({}, cur);
  for (const k of ['key', 'base', 'model']) {
    if (patch[k] !== undefined) {
      const v = String(patch[k] == null ? '' : patch[k]).trim();
      if (v === '' || v === 'clear') delete next[k]; else next[k] = v;
    }
  }
  s.providers[id] = next;
  if (patch.default !== undefined) {
    if (patch.default) s.default = patch.default; else delete s.default;
  }
  writeSettings(ws, s);
  return next;
}

/* ───────────────────────── HTTP ───────────────────────── */
function request(url, opts) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { return reject(new Error('주소가 올바르지 않습니다: ' + url)); }
    const isHttps = u.protocol === 'https:';
    const mod = isHttps ? https : http;
    const body = opts && opts.body ? Buffer.from(JSON.stringify(opts.body)) : null;
    const headers = Object.assign({
      'Accept': 'application/json',
      'User-Agent': 'TRAY-Office/' + (() => { try { return require('../package.json').version; } catch (e) { return '0'; } })(),
    }, (opts && opts.headers) || {});
    if (body) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = body.length; }
    const req = mod.request({
      protocol: u.protocol, hostname: u.hostname, port: u.port || (isHttps ? 443 : 80),
      path: u.pathname + u.search, method: (opts && opts.method) || (body ? 'POST' : 'GET'),
      headers, timeout: (opts && opts.timeout) || TIMEOUT,
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch (e) { /* 본문이 JSON 이 아닐 수 있음 */ }
        resolve({ status: res.statusCode || 0, ok: res.statusCode >= 200 && res.statusCode < 300, text, json });
      });
    });
    req.on('timeout', () => { req.destroy(new Error('시간 초과 (' + Math.round(((opts && opts.timeout) || TIMEOUT) / 1000) + '초)')); });
    req.on('error', e => reject(normalizeNetError(e, u)));
    if (body) req.write(body);
    req.end();
  });
}

function normalizeNetError(e, u) {
  const code = e && e.code;
  const err = new Error(e && e.message ? e.message : String(e));
  err.code = code;
  const local = /^(127\.|localhost|\[::1\])/.test(u.hostname) || /^localhost$/i.test(u.hostname);
  if (code === 'ECONNREFUSED') {
    err.hint = local
      ? '이 주소에서 프로그램이 실행 중이 아닙니다. Ollama/LM Studio 를 켜고 다시 확인하세요.'
      : '서버가 연결을 거부했습니다. 주소를 확인하세요.';
  } else if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    err.hint = '인터넷 주소를 찾지 못했습니다. 인터넷 연결과 주소를 확인하세요.';
  } else if (code === 'CERT_HAS_EXPIRED' || (code || '').startsWith('UNABLE_TO_VERIFY') || (code || '').startsWith('SELF_SIGNED')) {
    err.hint = '보안 인증서를 확인하지 못했습니다. 사내 서버라면 http 주소를 쓰세요.';
  } else if (code === 'ETIMEDOUT') {
    err.hint = '응답이 없습니다. 방화벽이나 프록시 설정을 확인하세요.';
  } else if (local) {
    err.hint = '로컬 AI 프로그램이 켜져 있는지 확인하세요.';
  }
  return err;
}

/* ───────────────────────── 제공자별 구현 ───────────────────────── */
function baseOf(def, e) {
  return String((e && e.base) || def.base || '').replace(/\/+$/, '');
}

/** 넘어온 값 중 실제로 입력된 것만 덮어씁니다(undefined 가 저장값을 지우지 않도록). */
function overlaid(ws, id, override) {
  const e = Object.assign({}, entry(ws, id));
  if (override) for (const k of ['key', 'base', 'model']) {
    if (override[k] !== undefined && override[k] !== null && String(override[k]).trim() !== '') e[k] = String(override[k]).trim();
  }
  return e;
}

// 연결 확인 + 모델 목록
async function probe(id, ws, override) {
  const def = byId(id);
  if (!def) return { ok: false, error: '알 수 없는 AI 제공자입니다: ' + id };
  const e = overlaid(ws, id, override);
  const base = baseOf(def, e);
  if (!base) return { ok: false, error: '서버 주소가 필요합니다.', hint: '예: http://127.0.0.1:8000/v1' };
  if (def.needsKey && !e.key && !(override && override.key)) return { ok: false, error: 'API 키가 필요합니다.', needsKey: true };

  const t0 = Date.now();
  try {
    if (id === 'ollama') {
      const r = await request(base + '/api/tags');
      if (!r.ok) return { ok: false, error: 'Ollama 가 응답하지 않습니다 (HTTP ' + r.status + ')', hint: 'ollama serve 를 실행했는지 확인하세요.' };
      const models = ((r.json && r.json.models) || []).map(m => m.name).filter(Boolean);
      return { ok: true, models, latency: Date.now() - t0, model: e.model || models[0] || def.defaultModel, note: models.length ? '' : '내려받은 모델이 없습니다. `ollama pull llama3.2` 로 하나 받으세요.' };
    }
    if (id === 'lmstudio') {
      const r = await request(base + '/v1/models');
      if (!r.ok) return { ok: false, error: 'LM Studio 서버가 응답하지 않습니다 (HTTP ' + r.status + ')', hint: 'LM Studio → Developer → Start Server 를 누르세요.' };
      const models = ((r.json && r.json.data) || []).map(m => m.id).filter(Boolean);
      return { ok: true, models, latency: Date.now() - t0, model: e.model || models[0] || '' };
    }
    if (id === 'openai' || id === 'custom') {
      const r = await request(base + '/models', { headers: e.key ? { Authorization: 'Bearer ' + e.key } : {} });
      if (r.status === 401 || r.status === 403) return { ok: false, error: 'API 키가 거부되었습니다.', needsKey: true, hint: '키를 다시 확인하거나 새로 발급하세요.' };
      if (!r.ok) return { ok: false, error: '서버가 응답하지 않습니다 (HTTP ' + r.status + ')', hint: r.text ? String(r.text).slice(0, 200) : '' };
      const models = ((r.json && r.json.data) || []).map(m => m.id).filter(Boolean);
      return { ok: true, models, latency: Date.now() - t0, model: e.model || models[0] || def.defaultModel };
    }
    if (id === 'anthropic') {
      // 모델 목록 API 가 없는 버전이 있어, 가벼운 1토큰 요청으로 확인합니다.
      const model = e.model || def.defaultModel;
      const r = await request(base + '/messages', {
        headers: { 'x-api-key': e.key, 'anthropic-version': '2023-06-01' },
        body: { model, max_tokens: 1, messages: [{ role: 'user', content: 'hi' }] },
      });
      if (r.status === 401) return { ok: false, error: 'API 키가 거부되었습니다.', needsKey: true };
      if (r.status === 404) return { ok: false, error: '모델을 찾지 못했습니다: ' + model, hint: '모델 이름을 확인하세요.' };
      if (r.status === 400) {
        const m = (r.json && r.json.error && r.json.error.message) || '';
        if (/credit|billing|quota/i.test(m)) return { ok: false, error: '크레딧이 부족합니다.', hint: m.slice(0, 160) };
        return { ok: true, models: [model], latency: Date.now() - t0, model, note: m.slice(0, 160) };
      }
      if (!r.ok) return { ok: false, error: 'Anthropic 응답 오류 (HTTP ' + r.status + ')', hint: String(r.text || '').slice(0, 200) };
      return { ok: true, models: [model], latency: Date.now() - t0, model };
    }
    if (id === 'gemini') {
      const r = await request(base + '/models?key=' + encodeURIComponent(e.key));
      if (r.status === 400 || r.status === 403) return { ok: false, error: 'API 키가 거부되었습니다.', needsKey: true };
      if (!r.ok) return { ok: false, error: 'Gemini 응답 오류 (HTTP ' + r.status + ')', hint: String(r.text || '').slice(0, 200) };
      const models = ((r.json && r.json.models) || []).map(m => String(m.name || '').replace(/^models\//, '')).filter(n => n && !/embedding|aqa/i.test(n));
      return { ok: true, models, latency: Date.now() - t0, model: e.model || models.find(n => /flash/i.test(n)) || def.defaultModel };
    }
  } catch (err) {
    // 화면에는 사람이 읽을 문장을, 원인 문자열은 detail 로 따로 돌려줍니다.
    const friendly = err.code === 'ECONNREFUSED'
      ? (def.group === 'local' ? '프로그램이 실행 중이 아닙니다' : '서버가 연결을 거부했습니다')
      : (err.code === 'ETIMEDOUT' ? '응답이 없습니다' : err.message);
    return { ok: false, error: friendly, hint: err.hint || '', detail: err.message };
  }
  return { ok: false, error: '지원하지 않는 제공자입니다.' };
}

// 대화 한 번 (비스트리밍)
async function complete(id, ws, opts) {
  const def = byId(id);
  if (!def) return { ok: false, error: 'unknown-provider', message: '알 수 없는 AI 제공자입니다: ' + id };
  const e = overlaid(ws, id, opts.override);
  const base = baseOf(def, e);
  const model = opts.model || e.model || def.defaultModel;
  const messages = opts.messages || [];
  const temperature = typeof opts.temperature === 'number' ? opts.temperature : 0.3;
  const t0 = Date.now();
  try {
    let text = '';
    if (id === 'ollama') {
      const r = await request(base + '/api/chat', {
        timeout: CHAT_TIMEOUT,
        body: { model, stream: false, options: { temperature }, messages: messages.map(m => ({ role: m.role, content: m.content })) },
      });
      if (!r.ok) return { ok: false, error: 'http', message: 'Ollama 오류 (HTTP ' + r.status + ')', hint: String(r.text || '').slice(0, 300) };
      text = (r.json && r.json.message && r.json.message.content) || '';
      if (!text) return { ok: false, error: 'empty', message: '모델이 빈 응답을 보냈습니다.', hint: '모델 이름을 확인하세요: ' + model };
      return { ok: true, provider: id, model, text: text.trim(), ms: Date.now() - t0 };
    }
    if (id === 'lmstudio' || id === 'openai' || id === 'custom') {
      const r = await request(base + '/chat/completions', {
        timeout: CHAT_TIMEOUT,
        headers: e.key ? { Authorization: 'Bearer ' + e.key } : {},
        body: { model, temperature, messages },
      });
      if (r.status === 401 || r.status === 403) return { ok: false, error: 'auth', message: 'API 키가 거부되었습니다.', needsKey: true };
      if (!r.ok) {
        const msg = (r.json && r.json.error && (r.json.error.message || r.json.error)) || ('HTTP ' + r.status);
        return { ok: false, error: 'http', message: 'AI 서버 오류: ' + String(typeof msg === 'string' ? msg : JSON.stringify(msg)).slice(0, 300) };
      }
      text = ((r.json && r.json.choices && r.json.choices[0] && r.json.choices[0].message && r.json.choices[0].message.content) || '');
      if (!text) return { ok: false, error: 'empty', message: '모델이 빈 응답을 보냈습니다.' };
      return { ok: true, provider: id, model, text: text.trim(), ms: Date.now() - t0 };
    }
    if (id === 'anthropic') {
      const sys = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n');
      const rest = messages.filter(m => m.role !== 'system').map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content }));
      const r = await request(base + '/messages', {
        timeout: CHAT_TIMEOUT,
        headers: { 'x-api-key': e.key, 'anthropic-version': '2023-06-01' },
        body: Object.assign({ model, max_tokens: 2048, temperature, messages: rest }, sys ? { system: sys } : {}),
      });
      if (r.status === 401) return { ok: false, error: 'auth', message: 'API 키가 거부되었습니다.', needsKey: true };
      if (!r.ok) {
        const m = (r.json && r.json.error && r.json.error.message) || ('HTTP ' + r.status);
        return { ok: false, error: 'http', message: 'Anthropic 오류: ' + String(m).slice(0, 300) };
      }
      text = ((r.json && r.json.content) || []).map(c => c.text || '').join('\n').trim();
      if (!text) return { ok: false, error: 'empty', message: '모델이 빈 응답을 보냈습니다.' };
      return { ok: true, provider: id, model, text, ms: Date.now() - t0 };
    }
    if (id === 'gemini') {
      const sys = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n');
      const contents = messages.filter(m => m.role !== 'system').map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
      const r = await request(base + '/models/' + encodeURIComponent(model) + ':generateContent?key=' + encodeURIComponent(e.key), {
        timeout: CHAT_TIMEOUT,
        body: Object.assign({ contents, generationConfig: { temperature } }, sys ? { systemInstruction: { parts: [{ text: sys }] } } : {}),
      });
      if (r.status === 400 || r.status === 403) return { ok: false, error: 'auth', message: 'API 키 또는 모델 이름이 올바르지 않습니다.', needsKey: r.status === 403 };
      if (!r.ok) {
        const m = (r.json && r.json.error && r.json.error.message) || ('HTTP ' + r.status);
        return { ok: false, error: 'http', message: 'Gemini 오류: ' + String(m).slice(0, 300) };
      }
      text = (((r.json || {}).candidates || [])[0] || {}).content;
      text = ((text && text.parts) || []).map(p => p.text || '').join('').trim();
      if (!text) {
        const br = (r.json && r.json.promptFeedback) || {};
        return { ok: false, error: 'empty', message: '모델이 빈 응답을 보냈습니다.', hint: br.blockReason ? '차단 사유: ' + br.blockReason : '' };
      }
      return { ok: true, provider: id, model, text, ms: Date.now() - t0 };
    }
  } catch (err) {
    const friendly = err.code === 'ECONNREFUSED'
      ? (def.group === 'local' ? '프로그램이 실행 중이 아닙니다' : '서버가 연결을 거부했습니다')
      : (err.code === 'ETIMEDOUT' ? '응답이 없습니다' : err.message);
    return { ok: false, error: 'network', message: friendly, hint: err.hint || '', detail: err.message };
  }
  return { ok: false, error: 'unknown-provider', message: '지원하지 않는 제공자입니다.' };
}

/* ───────────────────────── 상태 ───────────────────────── */
function describe(id, ws) {
  const def = byId(id);
  const e = entry(ws, id);
  return {
    id, group: def.group, label: def.label, free: def.free, needsKey: def.needsKey, custom: !!def.custom,
    base: baseOf(def, e), model: e.model || def.defaultModel || '',
    hasKey: !!e.key, keyMask: mask(e.key),
    install: def.install || '', installCmd: def.installCmd || '', docs: def.docs || '',
  };
}

function status(ws) {
  const s = readSettings(ws);
  return {
    ok: true,
    providers: PROVIDERS.map(p => describe(p.id, ws)),
    default: s.default || '',
    settingsPath: settingsFile(ws),
  };
}

/** 짧은 시간 안에 여러 제공자를 동시에 진단합니다(대화 가능 여부 판단용). */
async function diagnose(ws) {
  const cfg = readSettings(ws);
  const list = PROVIDERS.map(p => describe(p.id, ws));
  const out = [];
  for (const p of list) {
    if (p.needsKey && !p.hasKey) { out.push(Object.assign({}, p, { ready: false, state: 'needs-key', error: 'API 키가 필요합니다.' })); continue; }
    if (p.custom && !p.base) { out.push(Object.assign({}, p, { ready: false, state: 'needs-config', error: '서버 주소가 필요합니다.' })); continue; }
    if (p.group === 'local' || p.custom) {
      // 로컬 서버가 꺼져 있는 것이 정상일 수 있으므로 상태만 조용히 확인합니다.
      //  (OpenAI 호환 서버도 키 없이 쓰는 사내 서버가 많아 같은 방식으로 봅니다)
      const r = await probe(p.id, ws);
      out.push(Object.assign({}, p, { ready: !!r.ok, state: r.ok ? 'ready' : 'offline', models: r.models || [], model: r.model || p.model, error: r.ok ? '' : (r.error || ''), hint: r.hint || '', latency: r.latency }));
      continue;
    }
    out.push(Object.assign({}, p, { ready: !!p.hasKey, state: p.hasKey ? 'configured' : 'needs-key' }));
  }
  const ready = out.filter(p => p.ready).map(p => p.id);
  return { ok: true, providers: out, ready, default: cfg.default || '', settingsPath: settingsFile(ws) };
}

module.exports = {
  PROVIDERS, byId, status, describe, diagnose, probe, complete, save, readSettings, settingsFile, mask,
};

/* 파일이 홈 폴더를 가리키지 않도록 도우미 (테스트·문서용) */
module.exports.homeHint = () => path.join(os.homedir(), '.tray');
