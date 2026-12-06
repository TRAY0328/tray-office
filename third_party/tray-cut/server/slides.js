'use strict';
/**
 * <slides> 자동 구성: JSON/인라인 목록 → 장면 이미지 + 시간표.
 * entry: {image?, title?, body?, dur?, accent?, image_src?}
 * 이미지가 있으면 그 이미지를, 없으면 제목·본문으로 카드 이미지를 그린다(HTML→Chromium 캡처).
 */
const PALETTE = ['#22d3ee', '#f59e0b', '#a78bfa', '#34d399', '#fb7185', '#60a5fa'];

function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

function parseSlides(text) {
  let j;
  try { j = JSON.parse(String(text || '').trim()); } catch (e) { throw new Error('slides JSON 을 읽지 못했습니다: ' + e.message); }
  const arr = Array.isArray(j) ? j : (j && Array.isArray(j.slides) ? j.slides : null);
  if (!arr) throw new Error('slides JSON 은 [{title,body,dur}] 또는 {"slides":[…]} 형식이어야 합니다.');
  return arr.map((x, i) => {
    if (typeof x === 'string') return { title: x, dur: null };
    if (!x || typeof x !== 'object') throw new Error(`${i + 1}번째 슬라이드가 객체가 아닙니다.`);
    return {
      image: x.image || x.img || x.src || null,
      title: x.title != null ? String(x.title) : (x.heading != null ? String(x.heading) : ''),
      body: x.body != null ? String(x.body) : (x.text != null ? String(x.text) : (x.bullets ? [].concat(x.bullets).join('\n') : '')),
      bullets: x.bullets ? [].concat(x.bullets).map(String) : null,
      label: x.label != null ? String(x.label) : '',
      dur: x.dur != null ? Number(x.dur) : null,
      accent: x.accent || null
    };
  });
}

/** 슬라이드 시간표를 만든다. 기본 3초, 총 dur 이 있으면 균등 배분. */
function schedule(entries, { at = 0, totalDur = null, defaultDur = 3 }) {
  const given = entries.map(e => (Number.isFinite(e.dur) && e.dur > 0 ? e.dur : null));
  let out;
  if (totalDur && totalDur > 0) {
    const missing = given.filter(x => !x).length;
    const used = given.reduce((a, b) => a + (b || 0), 0);
    const rest = Math.max(0.5, (totalDur - used) / (missing || entries.length));
    out = given.map(d => d || rest);
    const sum = out.reduce((a, b) => a + b, 0);
    if (Math.abs(sum - totalDur) > 0.05) out = out.map(d => d * totalDur / sum);
  } else out = given.map(d => d || defaultDur);
  let t = at;
  return out.map(d => { const r = { at: t, dur: d }; t += d; return r; });
}

function slideHtml(entry, { width = 1920, height = 1080, index = 0, count = 0, theme = {} } = {}) {
  const W = width, H = height;
  const accent = entry.accent || PALETTE[index % PALETTE.length];
  const th = { bg: '#0c0f16', fg: '#f7f8fb', muted: '#9aa3b5', ...theme };
  const pad = Math.round(Math.min(W, H) * 0.09);
  const titleSize = Math.round(H * (entry.title && entry.title.length > 26 ? 0.062 : 0.078));
  const bodySize = Math.round(H * 0.036);
  const bullets = entry.bullets && entry.bullets.length ? `<ul>${entry.bullets.map(b => `<li>${esc(b)}</li>`).join('')}</ul>` : (entry.body ? `<p>${esc(entry.body).replace(/\n/g, '<br>')}</p>` : '');
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  *{box-sizing:border-box;margin:0;padding:0}html,body{width:${W}px;height:${H}px;overflow:hidden;background:${th.bg}}
  body{font-family:'Pretendard','Malgun Gothic','Apple SD Gothic Neo',system-ui,sans-serif;color:${th.fg}}
  .wrap{position:relative;width:${W}px;height:${H}px;padding:${pad}px;display:flex;flex-direction:column;justify-content:center;background:
    radial-gradient(90% 80% at 100% 0%, rgba(34,211,238,.16) 0%, transparent 60%),
    radial-gradient(80% 70% at 0% 100%, rgba(245,158,11,.12) 0%, transparent 60%), ${th.bg}}
  .bar{position:absolute;left:0;top:0;bottom:0;width:${Math.round(W * 0.012)}px;background:${accent}}
  .kicker{font-size:${Math.round(H * 0.026)}px;letter-spacing:.22em;color:${accent};margin-bottom:${Math.round(H * 0.035)}px;font-weight:700}
  h1{font-size:${titleSize}px;line-height:1.16;letter-spacing:-.025em;font-weight:850;margin-bottom:${Math.round(H * 0.045)}px;max-width:92%}
  p,ul{font-size:${bodySize}px;line-height:1.5;color:${th.muted};max-width:86%}
  ul{padding-left:${Math.round(W * 0.028)}px}li{margin:${Math.round(H * 0.014)}px 0}
  .no{position:absolute;right:${pad}px;bottom:${Math.round(pad * 0.55)}px;font-size:${Math.round(H * 0.022)}px;color:${th.muted};letter-spacing:.1em}
  .line{width:${Math.round(W * 0.09)}px;height:${Math.round(H * 0.008)}px;background:${accent};margin-bottom:${Math.round(H * 0.035)}px;border-radius:99px}
  </style></head><body><div class="wrap"><div class="bar"></div>
    ${entry.label ? `<div class="kicker">${esc(entry.label)}</div>` : ''}
    <div class="line"></div>
    ${entry.title ? `<h1>${esc(entry.title)}</h1>` : ''}
    ${bullets}
    ${count ? `<div class="no">${String(index + 1).padStart(2, '0')} / ${String(count).padStart(2, '0')}</div>` : ''}
  </div></body></html>`;
}

module.exports = { parseSlides, schedule, slideHtml, esc };
