// Turnierwerte-Prüfung (js/turnierwertePruefung.js) - Regeln laut Nutzerwunsch 2026-11-20.
// Ausführen mit: node --test tests/

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { TW_DEFAULTS, twIsGood, twWhyNotGood, evaluateTournamentCheck, twEscapeLike, twIsFoal } = require('../js/turnierwertePruefung.js');

const v = (name, wert, lk, interieur, complete = true) => ({ name, wert, lk, interieur, complete });
const horse = (name, values, extra = {}) => ({ id: name, name, gender: 'Hengst', breeding_allowed: false, computed_tournament_values: values, ...extra });
const opts = TW_DEFAULTS;

describe('twIsGood: Grenze UND Interieur', () => {
  test('Grenze selbst zählt als erreicht (LK9 genau 200, LK10 genau 150, LK8 genau 230)', () => {
    assert.equal(twIsGood(v('a', 200, 9, 2.0), 150, opts), true);
    assert.equal(twIsGood(v('a', 150, 10, 2.0), 150, opts), true);
    assert.equal(twIsGood(v('a', 230, 8, 2.0), 150, opts), true);
  });
  test('knapp unter der Grenze ist nicht gut', () => {
    assert.equal(twIsGood(v('a', 199, 9, 1.33), 150, opts), false);
    assert.equal(twIsGood(v('a', 149, 10, 1.33), 150, opts), false);
    assert.equal(twIsGood(v('a', 229, 8, 1.33), 150, opts), false);
  });
  test('Interieur 2,33 (=7/3) ist in Ordnung, 2,67 nicht - auch bei hohem Wert', () => {
    assert.equal(twIsGood(v('a', 210, 9, 7 / 3), 150, opts), true);
    assert.equal(twIsGood(v('a', 210, 9, 8 / 3), 150, opts), false);
    assert.equal(twIsGood(v('a', 210, 9, null), 150, opts), false);
  });
  test('LK7 und besser: keine Wertgrenze, nur Interieur', () => {
    assert.equal(twIsGood(v('a', 10, 7, 2.0), 150, opts), true);
    assert.equal(twIsGood(v('a', 400, 3, 3.0), 150, opts), false);
  });
  test('Grund: Wert, Interieur oder beides', () => {
    assert.equal(twWhyNotGood(v('a', 190, 9, 1.33), 150, opts), 'wert');
    assert.equal(twWhyNotGood(v('a', 210, 9, 2.67), 150, opts), 'int');
    assert.equal(twWhyNotGood(v('a', 190, 9, 2.67), 150, opts), 'beides');
    assert.equal(twWhyNotGood(v('a', 210, 9, 1.33), 150, opts), null);
  });
});

describe('evaluateTournamentCheck', () => {
  test('eine gute Disziplin reicht - Pferd taucht nicht auf', () => {
    const r = evaluateTournamentCheck([horse('ok', [v('x', 100, 10, 3.0), v('y', 201, 9, 2.0)])]);
    assert.equal(r.treffer.length, 0);
    assert.equal(r.geprueft, 1);
  });

  test('keine gute Disziplin -> Treffer; beide LK10-Grenzen werden angegeben', () => {
    // 144 (LK10, Int 1,33): erreicht 140, nicht 150
    const knapp = horse('knapp', [v('Racking', 144, 10, 1.33), v('Klassische Dressur', 184, 9, 2.0)]);
    // gar nichts gut
    const schlecht = horse('schlecht', [v('Racking', 120, 10, 1.33), v('Trail', 190, 9, 2.0)]);
    const r = evaluateTournamentCheck([knapp, schlecht]);
    assert.deepEqual(r.treffer.map((t) => t.name).sort(), ['knapp', 'schlecht']);
    assert.equal(r.treffer.find((t) => t.name === 'knapp').auchLocker, false);
    assert.equal(r.treffer.find((t) => t.name === 'schlecht').auchLocker, true);
    assert.equal(r.strict, 150);
    assert.equal(r.loose, 140);
  });

  test('Interieur zu hoch macht auch eine Disziplin über der Grenze nicht gut', () => {
    const r = evaluateTournamentCheck([horse('gala', [v('Trail', 235, 8, 3.33), v('Pleasure', 212, 8, 3.0)])]);
    assert.equal(r.treffer.length, 1);
    assert.equal(r.treffer[0].beste[0].grund, 'int');
  });

  test('herausstechend: Wert ab 240 markiert, sonst nicht', () => {
    const stark = horse('stark', [v('Trail', 243, 9, 2.67)]);
    const normal = horse('normal', [v('Trail', 199, 9, 1.33)]);
    const r = evaluateTournamentCheck([stark, normal]);
    assert.equal(r.treffer.find((t) => t.name === 'stark').herausstechend, true);
    assert.equal(r.treffer.find((t) => t.name === 'normal').herausstechend, false);
    const r250 = evaluateTournamentCheck([stark], { standout: 250 });
    assert.equal(r250.treffer[0].herausstechend, false);
  });

  test('ZZL-Pferde standardmäßig ausgeblendet, mit includeZzl mitgeprüft', () => {
    const zzl = horse('zzl', [v('Trail', 100, 9, 3.0)], { breeding_allowed: true });
    assert.equal(evaluateTournamentCheck([zzl]).ausgeblendetZZL, 1);
    assert.equal(evaluateTournamentCheck([zzl]).treffer.length, 0);
    assert.equal(evaluateTournamentCheck([zzl], { includeZzl: true }).treffer.length, 1);
  });

  test('Pferde ohne vollständige Turnierwerte werden gezählt, nicht bewertet', () => {
    const r = evaluateTournamentCheck([horse('leer', null), horse('unvollst', [v('x', 100, 9, 2, false)])]);
    assert.equal(r.ohneWerte, 2);
    assert.equal(r.geprueft, 0);
    assert.equal(r.treffer.length, 0);
  });

  test('vertauschte Grenzen (locker > streng) werden richtig einsortiert', () => {
    const r = evaluateTournamentCheck([horse('h', [v('x', 145, 10, 1.33)])], { lk10Strict: 140, lk10Loose: 150 });
    assert.equal(r.strict, 150);
    assert.equal(r.loose, 140);
  });
});

describe('Filter "Nur Fohlen"', () => {
  const schwach = [v('Trail', 100, 9, 3.0)];
  const horses = [
    horse('Fohlen_Aliada x ~Sun~ X Milost* Fridolin Chári', schwach),
    horse('fohlen_klein geschrieben', schwach),
    horse('4Leafs Diamond Spark Rocket', schwach),
    horse('Fohlen_Mit ZZL', schwach, { breeding_allowed: true }),
  ];
  test('twIsFoal: Name beginnt mit "Fohlen" (Groß-/Kleinschreibung egal)', () => {
    assert.equal(twIsFoal('Fohlen_Aliada'), true);
    assert.equal(twIsFoal('  fohlen_x'), true);
    assert.equal(twIsFoal('4Leafs Fohlen Star'), false);
    assert.equal(twIsFoal(null), false);
  });
  test('ohne Filter: alle Pferde ohne ZZL', () => {
    const r = evaluateTournamentCheck(horses);
    assert.equal(r.geprueft, 3);
    assert.equal(r.keinFohlen, 0);
    assert.equal(r.ausgeblendetZZL, 1);
  });
  test('mit Filter: nur Fohlen, die übrigen werden gezählt statt geprüft', () => {
    const r = evaluateTournamentCheck(horses, { onlyFoals: true });
    assert.deepEqual(r.treffer.map((t) => t.name).sort(), ['Fohlen_Aliada x ~Sun~ X Milost* Fridolin Chári', 'fohlen_klein geschrieben']);
    assert.equal(r.keinFohlen, 1);
    assert.equal(r.ausgeblendetZZL, 1); // Fohlen mit ZZL bleibt ausgeblendet
    assert.equal(r.onlyFoals, true);
  });
  test('Fohlen mit ZZL werden mit includeZzl mitgeprüft', () => {
    const r = evaluateTournamentCheck(horses, { onlyFoals: true, includeZzl: true });
    assert.equal(r.geprueft, 3);
  });
});

describe('Abfrage-Filter (Fohlen/ZZL werden gar nicht geladen)', () => {
  test('Fohlen-Muster der Datenbankabfrage deckt twIsFoal ab', () => {
    // Die Abfrage nutzt ilike 'Fohlen%' - dieselben Namen muessen auch twIsFoal erfuellen
    for (const name of ['Fohlen_Aliada', 'fohlen_x', 'FOHLEN_Y']) {
      assert.equal(/^fohlen/i.test(name), true);
      assert.equal(twIsFoal(name), true);
    }
    assert.equal(twIsFoal('4Leafs Fohlen'), false);
  });
});

describe('twEscapeLike', () => {
  test('Unterstrich und Prozent werden entschärft', () => {
    assert.equal(twEscapeLike('Bella_99'), 'Bella\\_99');
    assert.equal(twEscapeLike('100%'), '100\\%');
    assert.equal(twEscapeLike('Ice'), 'Ice');
  });
});
