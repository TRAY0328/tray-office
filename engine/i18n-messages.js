/*
 * TRAY Office · CLI / MCP messages
 *   The terminal and the MCP server write their text through here, so `tray-point` speaks
 *   English on an English machine and Korean on a Korean one, like the app window does.
 *
 *   The source language is Korean, the language the product was written in. English lives
 *   in `ui/i18n/cli.en.json` — the same shape as the app dictionary (`name`, `htmlLang`,
 *   `strings`), with one addition: `templates`, whose `in` is a Korean sentence with
 *   `{name}` placeholders. A template is used two ways:
 *
 *     t('슬라이드 {n}번이 없습니다. (전체 {total}장)', { n: 3, total: 12 })
 *         a call site that has the numbers at hand
 *     tr('슬라이드 3번이 없습니다. (전체 12장)')
 *         text that already exists as a Korean string (an error from server/ops.js, a
 *         diagnostic from engine/schema.js) — the templates are matched in reverse
 *
 *   Language resolution (first hit wins, `resolve()`):
 *     --lang <en|ko>  →  TRAY_LANG  →  TRAY_OFFICE_LANG  →  LC_ALL / LC_MESSAGES / LANG
 *     →  the operating system locale (Intl)  →  English   (same fallback as the app UI)
 *   Until someone calls setLang(), the module stays in Korean: library callers (tests,
 *   the HTTP API) keep the source text they have always had.
 */
'use strict';
const fs = require('fs');
const path = require('path');

const FALLBACK = 'en';
const DICT_FILE = path.join(__dirname, '..', 'ui', 'i18n', 'cli.en.json');

let lang = 'ko';          // the source language until resolve()/setLang() says otherwise
let dict = null;          // { strings, templates: [{ re, out }] }
let loadTried = false;
const misses = new Set(); // Korean text the English dictionary could not cover
// TRAY_I18N_DUMP=<path> writes every string the dictionary did not cover, so a scan run
// can produce the list of messages still to translate instead of just failing.
const dumpPath = process.env.TRAY_I18N_DUMP || '';
let dumpTimer = null;
function scheduleDump() {
  if (!dumpPath || dumpTimer) return;
  dumpTimer = setTimeout(() => { dumpTimer = null; dump(); }, 50);
  if (dumpTimer.unref) dumpTimer.unref();
}
function dump() {
  if (!dumpPath) return;
  try {
    let seen = [];
    try { seen = JSON.parse(fs.readFileSync(dumpPath, 'utf8')).missing || []; } catch (e) { /* first run */ }
    const all = [...new Set([].concat(seen, [...misses]))].sort();
    fs.writeFileSync(dumpPath, JSON.stringify({ lang, missing: all }, null, 1));
  } catch (e) { /* read-only place */ }
}
if (dumpPath) process.on('exit', dump);

function normalize(tag) {
  const t = String(tag == null ? '' : tag).trim().toLowerCase();
  if (!t) return '';
  if (t === 'c' || t === 'posix' || t === 'c.utf-8' || t === 'c.utf8') return '';
  if (/^ko\b/.test(t) || /^ko[-_]/.test(t) || t === 'korean' || t === '한국어') return 'ko';
  if (/^en\b/.test(t) || /^en[-_]/.test(t) || t === 'english') return 'en';
  return '';
}

/** The language of this machine, in the order documented above. Returns 'en' or 'ko'. */
function resolve(flag, env) {
  env = env || process.env;
  const fromFlag = normalize(flag);
  if (fromFlag) return fromFlag;
  for (const key of ['TRAY_LANG', 'TRAY_OFFICE_LANG', 'LC_ALL', 'LC_MESSAGES', 'LANGUAGE', 'LANG']) {
    const n = normalize(env[key]);
    if (n) return n;
  }
  try {
    const n = normalize(Intl.DateTimeFormat().resolvedOptions().locale);
    if (n) return n;
  } catch (e) { /* very old node */ }
  return FALLBACK;
}

function setLang(next) {
  const n = normalize(next);
  if (n) lang = n;
  return lang;
}
const getLang = () => lang;

// ─────────────────────────────── dictionary ───────────────────────────────
function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Placeholder forms: {name}, {*name} (value is itself a message), {name:number} (digits),
// {name:word} (no spaces). The type keeps a short template such as "블록 {n:number}" from
// swallowing a whole sentence that merely starts with the same word.
const PLACEHOLDER = /\{(\*?)([A-Za-z_][A-Za-z0-9_]*)(?::(number|word|any))?\}/g;
const CAPTURE = { number: '(\\d+)', word: '([^\\s]+)', any: '([\\s\\S]*?)' };

function compile(template) {
  const names = [];
  let src = '';
  let i = 0;
  const re = new RegExp(PLACEHOLDER.source, 'g');
  let m;
  while ((m = re.exec(template))) {
    src += escapeRe(template.slice(i, m.index)) + CAPTURE[m[3] || 'any'];
    names.push(m[2]);
    i = m.index + m[0].length;
  }
  src += escapeRe(template.slice(i));
  return { re: new RegExp('^' + src + '$'), names, out: template };
}

function load() {
  if (loadTried) return dict;
  loadTried = true;
  dict = { strings: Object.create(null), templates: [] };
  let data = null;
  try { data = JSON.parse(fs.readFileSync(DICT_FILE, 'utf8')); } catch (e) { return dict; }
  if (data && data.strings) for (const k in data.strings) dict.strings[k] = data.strings[k];
  if (data && Array.isArray(data.templates)) {
    for (const item of data.templates) {
      const ko = String(item.in || '');
      const en = String(item.out || '');
      if (!ko) continue;
      const c = compile(ko);
      c.out = en;
      dict.templates.push(c);
    }
    // most specific first: a template with more literal text wins over a looser one
    dict.templates.sort((a, b) => a.re.source.length - b.re.source.length ? b.re.source.length - a.re.source.length : 0);
  }
  return dict;
}

function fill(template, vars) {
  if (!vars) return template;
  return String(template)
    .replace(/\{([A-Za-z_][A-Za-z0-9_]*)\|([^}|]*)\|([^}]*)\}/g, (m, name, one, many) =>
      Object.prototype.hasOwnProperty.call(vars, name) ? (Number(vars[name]) === 1 ? one : many) : m)
    .replace(new RegExp(PLACEHOLDER.source, 'g'), (m, star, name) => {
      if (!Object.prototype.hasOwnProperty.call(vars, name)) return m;
      const value = String(vars[name]);
      return star ? trLine(value) : value;
    });
}

/** Translate a Korean message template written at the call site. */
function t(id, vars) {
  if (id == null || id === '') return id == null ? '' : id;
  if (lang === 'ko') return fill(id, vars);
  const d = load();
  let out = d.strings[id];
  if (out == null) {
    // allow a template written with placeholders to be found even if the caller passed
    // the filled text: match the filled text against the templates
    const hit = matchTemplates(d, fill(id, vars));
    if (hit != null) return hit;
    misses.add(fill(id, vars));
    scheduleDump();
    out = id;
  }
  return fill(out, vars);
}

function matchTemplates(d, text) {
  for (const tpl of d.templates) {
    const m = tpl.re.exec(text);
    if (!m) continue;
    const out = tpl.out.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\|([^}|]*)\|([^}]*)\}/g, (all, name, one, many) => {
        const idx = tpl.names.indexOf(name);
        return idx < 0 ? all : (Number(m[idx + 1]) === 1 ? one : many);
      }).replace(new RegExp(PLACEHOLDER.source, 'g'), (all, star, name) => {
        const idx = tpl.names.indexOf(name);
        if (idx < 0) return all;
        return star ? trLine(m[idx + 1]) : m[idx + 1];
      });
    return out;
  }
  return null;
}

/**
 * Translate Korean text that already exists — an error message, a diagnostic, a warning.
 * Handles a message that spans lines: "  줄 3: <message>" keeps its shape in English.
 */
function tr(text) {
  if (text == null) return text;
  let s = String(text);
  if (lang === 'ko' || !s) return s;
  const d = load();
  if (!/[\uAC00-\uD7A3]/.test(s)) return s;      // nothing Korean: leave user content alone
  if (d.strings[s] != null) return d.strings[s];
  const whole = matchTemplates(d, s);
  if (whole != null) return whole;
  // multi-line: translate each line, rebuilding the "line N:" wrapper in the target language
  const lines = s.split('\n');
  if (lines.length > 1) {
    return lines.map(trLine).join('\n');
  }
  misses.add(s);
  scheduleDump();
  return s;
}

function trLine(line) {
  if (lang === 'ko') return line;
  const d = load();
  if (!/[\uAC00-\uD7A3]/.test(line)) return line;
  const m = /^(\s*)줄 (\d+): ([\s\S]*)$/.exec(line);
  if (m) return m[1] + (lang === 'ko' ? '줄 ' : 'line ') + m[2] + ': ' + trLine(m[3]);
  if (d.strings[line] != null) return d.strings[line];
  const hit = matchTemplates(d, line);
  if (hit != null) return hit;
  misses.add(line);
  scheduleDump();
  return line;
}

/** Korean text seen at the boundary that the dictionary did not cover (for the scan). */
const missing = () => [...misses];
const resetMisses = () => misses.clear();

module.exports = { t, tr, trLine, setLang, getLang, resolve, normalize, missing, resetMisses, dump, DICT_FILE };
