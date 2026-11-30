import test from 'node:test';
import assert from 'node:assert/strict';

import {
  formatCompactPrice,
  formatDetailedPrice,
  getPriceTier,
  parsePriceSuggestions,
  selectPrimaryPrice,
} from '../extension/src/lib/pricing.js';

test('formatCompactPrice renders crisp circular-badge labels across scales', () => {
  assert.equal(formatCompactPrice(4.5, 'GBP'), '£4.5');
  assert.equal(formatCompactPrice(4.75, 'GBP'), '£4.75');
  assert.equal(formatCompactPrice(9, 'GBP'), '£9');
  assert.equal(formatCompactPrice(51.68, 'GBP'), '£52');
  assert.equal(formatCompactPrice(180.2, 'USD'), '$180');
  assert.equal(formatCompactPrice(1250, 'GBP'), '£1.3k');
  assert.equal(formatCompactPrice(null, 'GBP'), '—');
});

test('formatDetailedPrice formats decimals cleanly', () => {
  assert.equal(formatDetailedPrice(51.68, 'GBP'), '£51.68');
  assert.equal(formatDetailedPrice(12, 'EUR'), '€12.00');
  assert.equal(formatDetailedPrice(2400, 'JPY'), '¥2,400');
});

test('getPriceTier classifies prices consistently across currencies', () => {
  assert.equal(getPriceTier(8, 'GBP'), 'bargain');
  assert.equal(getPriceTier(32, 'GBP'), 'mid');
  assert.equal(getPriceTier(86, 'GBP'), 'pricey');
  assert.equal(getPriceTier(240, 'GBP'), 'grail');
  assert.equal(getPriceTier(10, 'USD'), 'bargain');
  assert.equal(getPriceTier(null, 'GBP'), 'none');
});

test('parsePriceSuggestions orders conditions and rounds values', () => {
  const parsed = parsePriceSuggestions({
    'Very Good Plus (VG+)': { currency: 'GBP', value: 86.21848 },
    'Mint (M)': { currency: 'GBP', value: 126.011 },
  });
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].short, 'M');
  assert.equal(parsed[0].value, 126.01);
  assert.equal(parsed[1].short, 'VG+');
  assert.equal(parsed[1].value, 86.22);
});

test('selectPrimaryPrice respects priceMode with graceful fallback', () => {
  const rec = {
    lowestPrice: { value: 51.68, currency: 'GBP' },
    suggestions: [{ short: 'VG+', value: 86.22, currency: 'GBP' }],
  };
  assert.equal(selectPrimaryPrice(rec, 'lowest').value, 51.68);
  assert.equal(selectPrimaryPrice(rec, 'vgplus').value, 86.22);

  const onlyLowest = { lowestPrice: { value: 18, currency: 'GBP' }, suggestions: [] };
  assert.equal(selectPrimaryPrice(onlyLowest, 'vgplus').value, 18);

  const onlyVg = { lowestPrice: null, suggestions: [{ short: 'VG+', value: 40, currency: 'GBP' }] };
  assert.equal(selectPrimaryPrice(onlyVg, 'lowest').value, 40);
});
