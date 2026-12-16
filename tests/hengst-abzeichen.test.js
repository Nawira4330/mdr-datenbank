// Hengst-Abzeichen: goldene Krone / Entthront (Söhne derselben Rasse) und silberne Krone / 🥉
// (Söhne einer anderen Rasse) - siehe stallionBadgeState in js/parser.js (2026-12-16).
// Ausführen mit: node --test tests/

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { stallionBadgeState } = require('../js/parser.js');

const APH = 'American Paint Horse';
const son = (breed, better = false) => ({ breed, better });
const state = (sons, breedingAllowed = true) => stallionBadgeState({ breed: APH, breedingAllowed, sons, isBetter: (s) => s.better });

describe('stallionBadgeState', () => {
  test('ZZL ohne jeden Sohn: nur goldene Krone', () => {
    assert.deepEqual(state([]), { type: 'crown', foreign: null });
  });

  test('nur Sohn derselben Rasse, nicht überall besser: kein Abzeichen', () => {
    assert.equal(state([son(APH)]), null);
  });

  test('Sohn derselben Rasse überall besser: Entthront', () => {
    assert.deepEqual(state([son(APH, true)]), { type: 'outclassed', foreign: null });
  });

  test('nur Söhne fremder Rasse: goldene (es fehlt die eigene Rasse) UND silberne Krone', () => {
    assert.deepEqual(state([son('Andalusier')]), { type: 'crown', foreign: 'silver' });
  });

  test('Söhne beider Rassen: nur silberne Krone', () => {
    assert.deepEqual(state([son(APH), son('Lusitano')]), { type: null, foreign: 'silver' });
  });

  test('Sohn fremder Rasse überall besser: Bronze statt Silber, Gold bleibt davon unberührt', () => {
    assert.deepEqual(state([son(APH), son('Lusitano', true)]), { type: null, foreign: 'bronze' });
    assert.deepEqual(state([son('Lusitano', true)]), { type: 'crown', foreign: 'bronze' });
    assert.deepEqual(state([son(APH, true), son('Lusitano', true)]), { type: 'outclassed', foreign: 'bronze' });
  });

  test('ohne ZZL: keine Kronen, aber Entthront und Bronze wie bisher bei 🥈', () => {
    assert.equal(state([], false), null);
    assert.equal(state([son('Andalusier')], false), null);
    assert.deepEqual(state([son(APH, true)], false), { type: 'outclassed', foreign: null });
    assert.deepEqual(state([son('Andalusier', true)], false), { type: null, foreign: 'bronze' });
  });
});
