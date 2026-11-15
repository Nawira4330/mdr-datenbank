// Einheitliche Schreibweise von Besitzernamen (js/parser.js: buildOwnerIndex/canonicalOwnerName).
// Ausführen mit: node --test tests/

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { buildOwnerIndex, canonicalOwnerName, knownOwnerNames } = require('../js/parser.js');

const owners = [
  ...Array(143).fill('Nawira13'),
  ...Array(199).fill('Racheengelchen'), 'racheengelchen', 'racheengelchen',
  ...Array(129).fill('Victoria Leclerc'), ...Array(3).fill('Wilder Wolf'), null, '', '   ',
];
const index = buildOwnerIndex(owners);

describe('canonicalOwnerName', () => {
  test('klein geschriebener Login-Name wird zur vorhandenen Schreibweise', () => {
    assert.equal(canonicalOwnerName('nawira13', index), 'Nawira13');
    assert.equal(canonicalOwnerName('NAWIRA13', index), 'Nawira13');
    assert.equal(canonicalOwnerName('  victoria leclerc ', index), 'Victoria Leclerc');
  });

  test('bei mehreren Schreibweisen gewinnt die häufigste', () => {
    assert.equal(canonicalOwnerName('racheengelchen', index), 'Racheengelchen');
  });

  test('unbekannte Namen bleiben wie eingegeben (nur getrimmt), leer bleibt leer', () => {
    assert.equal(canonicalOwnerName(' NeueR_User ', index), 'NeueR_User');
    assert.equal(canonicalOwnerName('', index), '');
    assert.equal(canonicalOwnerName(null, index), '');
    assert.equal(canonicalOwnerName('x', undefined), 'x');
  });

  test('Gleichstand: Schreibweise mit Großbuchstaben, dann alphabetisch', () => {
    assert.equal(canonicalOwnerName('ice', buildOwnerIndex(['ice', 'Ice'])), 'Ice');
    assert.equal(canonicalOwnerName('ice', buildOwnerIndex(['ICE', 'Ice'])), 'Ice'); // nicht komplett gross
  });
});

describe('knownOwnerNames', () => {
  test('je Name einmal, sortiert', () => {
    assert.deepEqual(knownOwnerNames(index), ['Nawira13', 'Racheengelchen', 'Victoria Leclerc', 'Wilder Wolf']);
  });
});
