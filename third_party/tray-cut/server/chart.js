'use strict';
/**
 * <chart type="bar|line|pie|donut|progress" data="…|src=…"> → HTML(SVG) 페이지.
 * 이 HTML 을 헤드리스 Chromium 으로 1장 캡처해 장면 PNG 로 쓴다(렌더·미리보기 공통).
 * 데이터는 CSV/JSON 인라인 또는 파일. 외부 차트 라이브러리 없이 SVG 로 직접 그린다.
 */

const PALETTE = ['#22d3ee', '#f59e0b', '#a78bfa', '#34d399', '#fb7185', '#60a5fa', '#fbbf24', '#f472b6', '#4ade80', '#e879f9'];

function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
const numify = v => {
  if (typeof v === 'number') return v;
  const n = Number(String(v).replace(/[,%\s\u00a0]/g, '').replace(/(원|개|명|초|분|%|배)$/, ''));
  return Number.isFinite(n) ? n : null;
};

/** CSV/JSON 텍스트 → { labels:[], values:[] } */
function parseChartData(text) {
  const s = String(text || '').trim();
  if (!s) throw new Error('차트 데이터가 비었습니다.');
  if (/^[\[{]/.test(s)) {
    let j;
    try { j = JSON.parse(s); } catch (e) { throw new Error('차트 JSON 을 읽지 못했습니다: ' + e.message); }
    if (Array.isArray(j)) {
      if (j.every(x => typeof x === 'number')) return { labels: j.map((_, i) => String(i + 1)), values: j };
      if (j.every(x => x && typeof x === 'object')) {
        return { labels: j.map((x, i) => String(x.label ?? x.name ?? x.x ?? i + 1)), values: j.map(x => numify(x.value ?? x.y ?? x.v ?? 0)) };
      }
    }
    if (j && typeof j === 'object') {
      if (Array.isArray(j.labels) && Array.isArray(j.values)) return { labels: j.labels.map(String), values: j.values.map(numify) };
      if (Array.isArray(j.data)) {
        return { labels: j.data.map((x, i) => String(x.label ?? x.name ?? i + 1)), values: j.data.map(x => numify(x.value ?? x.y ?? 0)) };
      }
      const entries = Object.entries(j).filter(([, v]) => numify(v) !== null);
      if (entries.length) return { labels: entries.map(([k]) => k), values: entries.map(([, v]) => numify(v)) };
    }
    throw new Error('차트 JSON 모양을 알 수 없습니다. 예: [{"label":"A","value":10}] 또는 {"labels":[],"values":[]}');
  }
  const splitCsv = (line) => {
    const out = []; let cur = '', q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; continue; }
      if (!q && /[,;\t]/.test(ch)) { out.push(cur.trim()); cur = ''; continue; }
      cur += ch;
    }
    out.push(cur.trim()); return out;
  };
  const rows = s.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(splitCsv);
  if (!rows.length) throw new Error('차트 CSV 가 비었습니다.');
  let start = 0;
  if (rows[0].length >= 2 && numify(rows[0][1]) === null) start = 1; // 헤더
  const labels = [], values = [];
  for (let i = start; i < rows.length; i++) {
    const r = rows[i];
    if (r.length === 1) { labels.push(String(i + 1 - start)); values.push(numify(r[0])); }
    else { labels.push(r[0]); values.push(numify(r[1])); }
  }
  if (values.some(v => v === null)) throw new Error('차트 데이터에 숫자가 아닌 값이 있습니다: CSV 두 번째 열은 숫자여야 합니다.');
  return { labels, values };
}

/** 값 표기(단위 붙임, 1000 단위 쉼표) */
function fmtVal(v, unit) {
  if (!Number.isFinite(v)) return '';
  const abs = Math.abs(v);
  const s = abs >= 1000 ? Math.round(v).toLocaleString('en-US') : (Number.isInteger(v) ? String(v) : v.toFixed(1));
  return s + (unit || '');
}

function niceMax(v) {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / p;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return step * p;
}

/**
 * spec: {type, title, subtitle, unit, color, width, height, labels, values, theme:{bg,fg,panel,muted}}
 */
function chartHtml(spec) {
  const W = spec.width || 1920, H = spec.height || 1080;
  const type = spec.type || 'bar';
  const { labels, values } = spec;
  const unit = spec.unit || '';
  const theme = { bg: '#0b0d12', panel: '#141821', fg: '#f4f6fb', muted: '#8b93a7', line: '#232a38', ...(spec.theme || {}) };
  const accent = spec.color || PALETTE[0];
  const pad = Math.round(Math.min(W, H) * 0.075);
  const titleSize = Math.round(H * 0.058);
  const subSize = Math.round(H * 0.028);
  const labelSize = Math.round(H * 0.024);
  const valueSize = Math.round(H * 0.026);
  const top = pad + (spec.title ? titleSize * 1.35 : 0) + (spec.subtitle ? subSize * 1.6 : 0);
  const plotW = W - pad * 2, plotH = H - top - pad;

  let body = '';
  const head = `${spec.title ? `<div class="t" style="font-size:${titleSize}px">${esc(spec.title)}</div>` : ''}${spec.subtitle ? `<div class="s" style="font-size:${subSize}px">${esc(spec.subtitle)}</div>` : ''}`;

  if (type === 'progress') {
    const one = values[0] ?? 0, maxOne = spec.max != null ? Number(spec.max) : Math.max(1, one);
    const pct = Math.max(0, Math.min(1, one / maxOne));
    const bw = plotW * 0.78, bh = Math.max(24, Math.round(H * 0.045));
    const bx = (W - bw) / 2, by = top + plotH * 0.52;
    const r = bh / 2;
    body = `<div class="sub" style="font-size:${subSize}px">${esc(spec.subtitle || '')}</div>
      <svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
        <text x="${W / 2}" y="${by - H * 0.09}" text-anchor="middle" fill="${accent}" font-size="${Math.round(H * 0.13)}" font-weight="800">${esc(fmtVal(one, unit))}</text>
        <rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="${r}" fill="#1d2432"/>
        <rect x="${bx}" y="${by}" width="${Math.max(bh, bw * pct)}" height="${bh}" rx="${r}" fill="${accent}"/>
        <text x="${bx}" y="${by + bh + labelSize * 1.9}" fill="${theme.muted}" font-size="${labelSize}">${esc(labels[0] || '')}</text>
        <text x="${bx + bw}" y="${by + bh + labelSize * 1.9}" text-anchor="end" fill="${theme.muted}" font-size="${labelSize}">${esc(fmtVal(maxOne, unit))}</text>
      </svg>`;
  } else if (type === 'pie' || type === 'donut') {
    const total = values.reduce((a, b) => a + Math.max(0, b), 0) || 1;
    const cx = W * 0.36, cy = top + plotH / 2, R = Math.min(plotH, plotW * 0.62) * 0.46;
    const inner = type === 'donut' ? R * 0.56 : 0;
    let a0 = -Math.PI / 2, arcs = '';
    values.forEach((v, i) => {
      const frac = Math.max(0, v) / total;
      const a1 = a0 + frac * Math.PI * 2;
      const large = frac > 0.5 ? 1 : 0;
      const p = (a, r) => [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
      const [x0, y0] = p(a0, R), [x1, y1] = p(a1, R);
      const [ix1, iy1] = p(a1, inner), [ix0, iy0] = p(a0, inner);
      const d = inner ? `M${x0},${y0} A${R},${R} 0 ${large} 1 ${x1},${y1} L${ix1},${iy1} A${inner},${inner} 0 ${large} 0 ${ix0},${iy0} Z` : `M${cx},${cy} L${x0},${y0} A${R},${R} 0 ${large} 1 ${x1},${y1} Z`;
      arcs += `<path d="${d}" fill="${PALETTE[i % PALETTE.length]}" stroke="${theme.bg}" stroke-width="3"/>`;
      a0 = a1;
    });
    const legendX = W * 0.66;
    const rows = labels.map((l, i) => `<g transform="translate(${legendX},${top + plotH * 0.16 + i * (H * 0.075)})">
      <rect width="${H * 0.022}" height="${H * 0.022}" rx="4" fill="${PALETTE[i % PALETTE.length]}"/>
      <text x="${H * 0.038}" y="${H * 0.02}" fill="${theme.fg}" font-size="${labelSize}">${esc(l)}</text>
      <text x="${plotW * 0.28}" y="${H * 0.02}" text-anchor="end" fill="${theme.muted}" font-size="${labelSize}">${esc(fmtVal(values[i], unit))} (${Math.round(values[i] / total * 100)}%)</text></g>`).join('');
    body = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${arcs}${rows}</svg>`;
  } else {
    // bar / line 공통 좌표
    const n = Math.max(1, values.length);
    const maxV = spec.max != null ? Number(spec.max) : niceMax(Math.max(1, ...values));
    const minV = spec.min != null ? Number(spec.min) : Math.min(0, ...values);
    const y0 = top + plotH * 0.08, y1 = top + plotH * 0.86;
    const plotLeft = pad + (type === 'bar' || type === 'line' ? H * 0.055 : 0);
    const plotRight = W - pad;
    const gw = plotRight - plotLeft;
    const sy = v => y1 - (v - minV) / (maxV - minV || 1) * (y1 - y0);
    let grid = '';
    const ticks = 4;
    for (let i = 0; i <= ticks; i++) {
      const v = minV + (maxV - minV) * i / ticks;
      const y = sy(v);
      grid += `<line x1="${plotLeft}" x2="${plotRight}" y1="${y}" y2="${y}" stroke="${theme.line}" stroke-width="1"/>`;
      grid += `<text x="${plotLeft - H * 0.016}" y="${y + labelSize * 0.35}" text-anchor="end" fill="${theme.muted}" font-size="${labelSize * 0.9}">${esc(fmtVal(Math.round(v * 10) / 10))}</text>`;
    }
    let marks = '';
    if (type === 'bar') {
      const slot = gw / n, bw = Math.min(slot * 0.62, H * 0.09);
      values.forEach((v, i) => {
        const x = plotLeft + slot * (i + 0.5) - bw / 2;
        const y = Math.min(sy(Math.max(0, v)), sy(0)), h = Math.max(2, Math.abs(sy(v) - sy(0)));
        marks += `<rect x="${x}" y="${y1 === y ? y : Math.min(y, sy(0))}" width="${bw}" height="${h}" rx="${Math.min(8, bw / 3)}" fill="url(#g)"/>`;
        marks += `<text x="${x + bw / 2}" y="${Math.min(y, sy(0)) - valueSize * 0.45}" text-anchor="middle" fill="${theme.fg}" font-size="${valueSize}" font-weight="700">${esc(fmtVal(v, unit))}</text>`;
      });
    } else {
      const pts = values.map((v, i) => [plotLeft + gw * (n === 1 ? 0.5 : i / (n - 1)), sy(v)]);
      const line = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0]},${p[1]}`).join(' ');
      const area = `${line} L${pts[pts.length - 1][0]},${y1} L${pts[0][0]},${y1} Z`;
      marks += `<path d="${area}" fill="${accent}" opacity="0.14"/>`;
      marks += `<path d="${line}" fill="none" stroke="${accent}" stroke-width="${Math.max(3, H * 0.006)}" stroke-linejoin="round" stroke-linecap="round"/>`;
      pts.forEach((p, i) => { marks += `<circle cx="${p[0]}" cy="${p[1]}" r="${Math.max(5, H * 0.009)}" fill="${theme.bg}" stroke="${accent}" stroke-width="${Math.max(3, H * 0.005)}"/>`; marks += `<text x="${p[0]}" y="${p[1] - valueSize * 0.7}" text-anchor="middle" fill="${theme.fg}" font-size="${valueSize}" font-weight="700">${esc(fmtVal(values[i], unit))}</text>`; });
    }
    const maxLabels = Math.max(4, Math.floor(gw / (H * 0.16)));
    const stride = Math.ceil(n / maxLabels);
    let xlabels = '';
    values.forEach((_, i) => {
      if (i % stride) return;
      const x = type === 'line' ? plotLeft + gw * (n === 1 ? 0.5 : i / (n - 1)) : plotLeft + (gw / n) * (i + 0.5);
      xlabels += `<text x="${x}" y="${y1 + labelSize * 1.8}" text-anchor="middle" fill="${theme.muted}" font-size="${labelSize}">${esc(labels[i] ?? i + 1)}</text>`;
    });
    body = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${accent}"/><stop offset="1" stop-color="${accent}" stop-opacity="0.35"/></linearGradient></defs>
      ${grid}<line x1="${plotLeft}" x2="${plotRight}" y1="${sy(Math.max(0, minV))}" y2="${sy(Math.max(0, minV))}" stroke="${theme.muted}" stroke-opacity="0.4"/>${marks}${xlabels}</svg>`;
  }

  return `<!doctype html><html><head><meta charset="utf-8"><style>
    *{box-sizing:border-box;margin:0;padding:0}
    html,body{width:${W}px;height:${H}px;overflow:hidden;background:${theme.bg}}
    body{font-family:'Pretendard','Malgun Gothic','Apple SD Gothic Neo',system-ui,sans-serif;color:${theme.fg}}
    .wrap{position:relative;width:${W}px;height:${H}px;background:radial-gradient(120% 90% at 15% 0%, #1a2030 0%, ${theme.bg} 55%)}
    .pad{position:absolute;inset:${Math.round(H * 0.045)}px;border:1px solid ${theme.line};border-radius:${Math.round(H * 0.028)}px}
    .t{position:absolute;left:${pad}px;top:${pad}px;font-weight:800;letter-spacing:-.02em}
    .s{position:absolute;left:${pad}px;top:${pad}px;color:${theme.muted}}
    .badge{position:absolute;right:${pad}px;top:${pad}px;font-size:${Math.round(H * 0.02)}px;color:${theme.muted};letter-spacing:.18em}
    .sub{position:absolute;left:${pad}px;top:${top - subSize * 1.6}px;color:${theme.muted}}
  </style></head><body><div class="wrap"><div class="pad"></div>${spec.title ? `<div class="t">${esc(spec.title)}</div>` : ''}${spec.subtitle && type !== 'progress' ? `<div class="s" style="top:${pad + (spec.title ? titleSize * 1.35 : 0)}px">${esc(spec.subtitle)}</div>` : ''}<div class="badge">TRAY CUT</div>${body}</div></body></html>`;
}

module.exports = { chartHtml, parseChartData, fmtVal, PALETTE };
