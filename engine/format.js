/*
 * 코셀 · 숫자·날짜·통화 서식 (순수 함수, 원화 기본)
 *   format(type, value, opts) — number / percent / currency / date / time / text / pattern(엑셀 코드 일부)
 *   날짜는 엑셀 1900 일련번호(1900-03-01 이후 정확)로 저장하고 여기서 표시합니다.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TrayFormat = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DAY = 86400000;
  const EPOCH = Date.UTC(1899, 11, 30); // 엑셀 일련번호 0

  function toSerial(date) {
    const d = date instanceof Date ? date : new Date(date);
    return Math.floor((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - EPOCH) / DAY);
  }
  function fromSerial(serial) {
    const ms = EPOCH + Math.round(Number(serial) || 0) * DAY;
    const d = new Date(ms);
    return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds());
  }
  const pad = (n, w) => String(n).padStart(w || 2, '0');

  function groupThousands(intText) { return intText.replace(/\B(?=(\d{3})+(?!\d))/g, ','); }

  function fixed(n, decimals) {
    decimals = Math.max(0, Math.min(20, parseInt(decimals, 10) || 0));
    const neg = n < 0;
    const s = Math.abs(n).toFixed(decimals);
    return (neg && Number(s) !== 0 ? '-' : '') + s;
  }

  /** 사용자 정의 서식 코드(기본 기호 0 # , . % ; [red]) */
  function applyPattern(value, pattern, opts) {
    opts = opts || {};
    const sections = String(pattern).split(';');
    const n = typeof value === 'number' ? value : Number(value);
    if (isNaN(n)) return String(value == null ? '' : value);
    const neg = n < 0;
    let sec;
    if (neg && sections[1] != null) sec = sections[1];
    else if (n === 0 && sections[2] != null) sec = sections[2];
    else sec = sections[0];
    let color = '';
    const cm = /\[(red|blue|green|black|white|yellow|magenta|cyan)\]/i.exec(sec);
    if (cm) { color = cm[1].toLowerCase(); sec = sec.replace(cm[0], ''); }
    if (/[0#]/.test(sec) && sec.indexOf('"') < 0 && !/[ymd]/i.test(sec)) {
      // 숫자 서식 코드
      const pct = sec.indexOf('%') >= 0;
      const decPart = (sec.split('.')[1] || '');
      const decimals = (decPart.match(/[0#]/g) || []).length;
      let v = pct ? Math.abs(n) * 100 : Math.abs(n);
      let s = fixed(v, decimals);
      if (/(^|[^0#])#[,]+|0,/.test(sec) || /,#|,0|#,##|0,000/.test(sec) || /[0#],[0#]/.test(sec)) {
        const [ip, dp] = s.split('.');
        s = groupThousands(ip) + (dp != null ? '.' + dp : '');
      }
      s = s.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
      if (pct) s += '%';
      const prefix = /^[^0#,.%]+/.exec(sec);
      const suffix = /[^0#,.%]+$/.exec(sec);
      let out = (prefix ? prefix[0].replace(/[[\]]/g, '') : '') + s + (suffix && !/%$/.test(suffix[0]) ? suffix[0].replace(/[[\]]/g, '') : '');
      if (neg && sections[1] == null) out = '-' + out;
      return out;
    }
    // 날짜/시간 서식 코드
    return formatDateToken(n, sec);
  }

  function formatDateToken(serial, code) {
    const d = fromSerial(serial);
    const hasTime = /[hHsS]/.test(code);
    const tokens = [];
    code.replace(/"[^"]*"|\[[^\]]*\]|yyyy|yy|mmmm|mmm|mm|m|dd|d|hh|h|ss|s|AM\/PM|am\/pm|./g, m => tokens.push(m));
    let out = '';
    let sawHour = false;
    for (const t of tokens) {
      switch (t) {
        case 'yyyy': out += d.getFullYear(); break;
        case 'yy': out += pad(d.getFullYear() % 100); break;
        case 'mmmm': out += (d.getMonth() + 1) + '월'; break;
        case 'mmm': out += ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]; break;
        case 'mm': out += /[hs]/i.test(code) ? pad(d.getMinutes()) : pad(d.getMonth() + 1); break;
        case 'm': out += /[hs]/i.test(code) ? d.getMinutes() : (d.getMonth() + 1); break;
        case 'dd': out += pad(d.getDate()); break;
        case 'd': out += d.getDate(); break;
        case 'hh': out += pad(d.getHours()); sawHour = true; break;
        case 'h': out += d.getHours(); sawHour = true; break;
        case 'ss': out += pad(d.getSeconds()); break;
        case 's': out += d.getSeconds(); break;
        case 'AM/PM': case 'am/pm': out += d.getHours() < 12 ? 'AM' : 'PM'; break;
        default:
          if (t[0] === '"' || t[0] === '[') out += t.replace(/["\[\]]/g, '');
          else out += t;
      }
    }
    return out;
  }

  /**
   * fmt: {type, decimals, thousands, pattern, currency}
   * value: number | string | boolean | Date | null
   */
  function format(fmt, value, opts) {
    opts = opts || {};
    fmt = fmt || {};
    if (value === null || value === undefined || value === '') return '';
    if (typeof value === 'string') {
      if (fmt.type && fmt.type !== 'text' && fmt.type !== 'date' && fmt.type !== 'time') {
        const n = Number(value.replace(/,/g, ''));
        if (!isNaN(n) && value.trim() !== '') return format(fmt, n, opts);
      }
      return value;
    }
    if (fmt.pattern) return applyPattern(value, fmt.pattern, opts);
    const type = fmt.type || 'general';
    if (type === 'text') return String(value);
    if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
    const n = typeof value === 'number' ? value : toSerial(value);
    const dec = fmt.decimals == null ? (type === 'percent' ? 1 : 0) : parseInt(fmt.decimals, 10);
    switch (type) {
      case 'number': {
        let s = fixed(n, dec);
        if (fmt.thousands === true || fmt.thousands === 'true') { const [ip, dp] = s.split('.'); s = groupThousands(ip) + (dp != null ? '.' + dp : ''); }
        return s;
      }
      case 'percent': return fixed(n * 100, dec) + '%';
      case 'currency': {
        const SYM = { KRW: '₩', USD: '$', EUR: '€', JPY: '¥', GBP: '£', CNY: '¥' };
        let sym = fmt.currency || opts.currency || '₩';
        sym = SYM[String(sym).toUpperCase()] || sym;
        let s = fixed(n, dec);
        const [ip, dp] = s.split('.');
        s = groupThousands(ip) + (dp != null ? '.' + dp : '');
        return /^[A-Z]{3}$/.test(sym) ? sym + ' ' + s : sym + s;
      }
      case 'date': return formatDateToken(n, fmt.pattern || (fmt.format || 'yyyy-mm-dd'));
      case 'time': {
        const frac = n - Math.floor(n);
        const total = Math.round(frac * 86400);
        const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
        return fmt.pattern === 'hh:mm:ss' ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(h)}:${pad(m)}`;
      }
      default: {
        if (typeof value === 'number') return numText(n);
        return String(value);
      }
    }
  }
  function numText(n) {
    if (!isFinite(n)) return '#NUM!';
    const r = Number(n.toPrecision(15));
    return String(r);
  }

  /** TEXT 함수용: 엑셀 서식 코드 문자열 */
  function text(value, code) {
    if (value === null || value === undefined) return '';
    if (typeof value === 'number') return applyPattern(value, code);
    if (value instanceof Date) return formatDateToken(toSerial(value), code);
    const n = Number(String(value).replace(/,/g, ''));
    if (!isNaN(n) && String(value).trim() !== '') return applyPattern(n, code);
    return String(value);
  }

  return { format, text, applyPattern, toSerial, fromSerial, numText, groupThousands };
});
