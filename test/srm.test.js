import test from 'node:test';
import assert from 'node:assert/strict';
import { srm } from '../admin/srm.js';

test('SRM p-values match chi-square tables', () => {
  const near = (a, b) => assert.ok(Math.abs(a - b) < 5e-4, `${a} and ${b}`);
  // Critical values of chi-square at p = 0.05 for 1, 2, 3 and 4 degrees of freedom
  for (const [k, x] of [[2, 3.8415], [3, 5.9915], [4, 7.8147], [5, 9.4877]]) {
    // Two opposite deviations of d give chi-square 2 * d^2 / 1000
    const d = Math.sqrt(x * 1000 / 2), counts = Array(k).fill(1000);
    counts[0] += d; counts[1] -= d;
    near(srm(Array(k).fill(100 / k), counts).p, 0.05);
  }
  // Further out: chi-square 9 and 16 with 1 degree of freedom
  assert.ok(Math.abs(srm([50, 50], [5150, 4850]).p / 0.0026997960632602 - 1) < 1e-9);
  assert.ok(Math.abs(srm([50, 50], [5200, 4800]).p / 0.0000633424836662 - 1) < 1e-9);
  assert.equal(srm([50, 50], [5000, 5000]).state, 'ok');
  assert.equal(srm([50, 50], [5300, 4700]).state, 'bad');
  assert.equal(srm([50, 50], [3, 2]).state, 'wait');
});
