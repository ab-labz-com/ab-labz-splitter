import { createHash } from 'node:crypto';

// Uniform number in [0, 100) that is always the same for the same key
export function position(key) {
  return createHash('sha256').update(key).digest().readUIntBE(0, 6) / 2 ** 48 * 100;
}

// Index of the slice that holds the position, or -1 when it is past the last slice
export function pick(shares, at) {
  let end = 0;
  for (let i = 0; i < shares.length; i++) {
    end += shares[i];
    if (at < end) return i;
  }
  return -1;
}

// Which experiment of the layer a new user may enter. experiments: running experiments of one layer, in a fixed order
export function pickTest(tests, layerId, userId) {
  return tests[pick(tests.map(t => t.share), position(`layer:${layerId}:${userId}`))];
}

// The two hashes are independent, so an experiment's share of the layer does not affect its variants
export function pickVariant(test, userId) {
  const i = pick(test.variants.map(v => v.w), position(`test:${test.uid}:${userId}`));
  return i < 0 ? test.variants.length - 1 : i; // 33.33 * 3 leaves a tiny gap at the end
}
