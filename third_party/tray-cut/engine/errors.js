'use strict';
/** 사용자에게 보여줄 한국어 오류. code/hint/candidates/line/time 을 함께 가진다. */
class CutError extends Error {
  constructor(message, extra = {}) {
    super(message);
    this.name = 'CutError';
    this.code = extra.code || 'CUT_ERROR';
    Object.assign(this, extra);
  }
  toJSON() {
    const { name, message, code, hint, line, time, candidates, path } = this;
    return { name, message, code, hint, line, time, candidates, path };
  }
}

function levenshtein(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}

/** 오타 후보("did-you-mean") */
function didYouMean(word, list, max = 3) {
  return list
    .map(c => ({ c, d: levenshtein(String(word).toLowerCase(), c.toLowerCase()) }))
    .filter(x => x.d <= Math.max(2, Math.floor(x.c.length / 3)))
    .sort((x, y) => x.d - y.d)
    .slice(0, max)
    .map(x => x.c);
}

module.exports = { CutError, levenshtein, didYouMean };
