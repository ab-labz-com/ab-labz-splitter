// Chi-square test: planned shares (percent) against actual counts.
// The threshold is strict, 0.001, because people look at the page many times during a test
export function srm(shares, counts) {
  const total = counts.reduce((a, n) => a + n, 0), ws = shares.map(w => w / 100);
  if (total * Math.min(...ws) < 5) return { state: 'wait' };
  const x = ws.reduce((a, w, i) => a + (counts[i] - total * w) ** 2 / (total * w), 0) / 2;
  const p = Math.min(1, Math.max(0, upperGamma((ws.length - 1) / 2, x)));
  return { state: p < 0.001 ? 'bad' : 'ok', p, text: p < 0.001 ? 'p < 0.001' : 'p = ' + p.toFixed(p < 0.1 ? 3 : 2) };
}

// Regularized upper incomplete gamma for s = 1/2, 1, 3/2, ..., built up from 1/2 or 1 in steps of one
function upperGamma(s, x) {
  let p, term;
  if (Number.isInteger(s)) {
    p = term = Math.exp(-x);
    for (let k = 1; k < s; k++) { term *= x / k; p += term; }
  } else {
    p = erfc(Math.sqrt(x));
    term = Math.exp(-x) * Math.sqrt(x) / (Math.sqrt(Math.PI) / 2);
    for (let k = 0.5; k < s; k++) { p += term; term *= x / (k + 1); }
  }
  return p;
}

// Complementary error function: Taylor series near zero, continued fraction further out
function erfc(z) {
  const root = Math.sqrt(Math.PI);
  if (z < 2.5) {
    let term = z, sum = z;
    for (let n = 1; n < 60; n++) { term *= -z * z / n; sum += term / (2 * n + 1); }
    return 1 - 2 / root * sum;
  }
  let f = z;
  for (let k = 60; k > 0; k--) f = z + k / 2 / f;
  return Math.exp(-z * z) / root / f;
}
