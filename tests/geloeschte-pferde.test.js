// Gelöschte Pferde verwalten (js/geloeschtePferde.js) - reine Funktionen.
// Ausführen mit: node --test tests/

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { RESTORE_COLUMNS, buildRestorePayload, filterDeletedRows, sortDeletedRows } = require('../js/geloeschtePferde.js');

const PREFIX = 'https://x.supabase.co/storage/v1/object/public/horse-images/';

describe('buildRestorePayload', () => {
  const copy = {
    id: 'ref-1', horse_id: 'alt-id', kept: true, user_id: 'u1', pairing_id: 'p1', created_at: 'x', updated_at: 'y',
    name: 'Weg', owner: 'Ice', gender: 'Hengst', breed: 'American Paint Horse', colors: [{ label: 'Cream', value: 'CrCr' }],
    pedigree: { ancestors: [{ name: 'V' }] }, raw_text: 'Text', image_url: 'https://www.morning-dust-ranch.de/x/1_001.png',
  };

  test('übernimmt nur Spalten, die es in horses gibt (keine IDs, kept, user_id, Zeitstempel)', () => {
    const { payload } = buildRestorePayload(copy, PREFIX);
    for (const k of ['id', 'horse_id', 'kept', 'user_id', 'pairing_id', 'created_at', 'updated_at']) assert.equal(k in payload, false, k);
    assert.equal(payload.name, 'Weg');
    assert.deepEqual(payload.colors, [{ label: 'Cream', value: 'CrCr' }]);
    assert.equal(payload.raw_text, 'Text');
    assert.ok(Object.keys(payload).every((k) => RESTORE_COLUMNS.includes(k)));
  });

  test('Spiel-Link zum Bild bleibt erhalten', () => {
    const r = buildRestorePayload(copy, PREFIX);
    assert.equal(r.payload.image_url, copy.image_url);
    assert.equal(r.droppedImage, false);
  });

  test('Bild im eigenen Speicher wird entfernt (Datei wurde mit dem Pferd gelöscht)', () => {
    const r = buildRestorePayload({ ...copy, image_url: `${PREFIX}abc/123.png` }, PREFIX);
    assert.equal(r.payload.image_url, null);
    assert.equal(r.droppedImage, true);
  });

  test('ohne Bild: nichts entfernt, ohne Präfix-Angabe bleibt der Link', () => {
    assert.equal(buildRestorePayload({ ...copy, image_url: null }, PREFIX).droppedImage, false);
    assert.equal(buildRestorePayload({ ...copy, image_url: `${PREFIX}a.png` }, '').droppedImage, false);
  });
});

describe('filterDeletedRows / sortDeletedRows', () => {
  const rows = [
    { name: 'Zora', breed: 'Lusitano', coat_color: 'Grey', owner: 'Ice', updated_at: '2026-02-01', derived: { gp: 300, ext: 2.5, extPct: 50, int: 2 } },
    { name: 'Anton', breed: 'American Paint Horse', coat_color: 'Black Tobiano', owner: 'Tess', updated_at: '2026-03-01', derived: { gp: 350, ext: null, extPct: 60, int: 1.5 } },
    { name: 'Berta', breed: 'American Paint Horse', coat_color: 'Bay', owner: 'ice', updated_at: '2026-01-01', derived: { gp: null, ext: 3, extPct: 40, int: 2.5 } },
  ];

  test('Textsuche in Name, Rasse und Farbe, Besitzer ohne Groß-/Kleinschreibung', () => {
    assert.deepEqual(filterDeletedRows(rows, { text: 'tobiano' }).map((r) => r.name), ['Anton']);
    assert.deepEqual(filterDeletedRows(rows, { text: 'paint' }).map((r) => r.name), ['Anton', 'Berta']);
    assert.deepEqual(filterDeletedRows(rows, { owner: 'Ice' }).map((r) => r.name), ['Zora', 'Berta']);
    assert.equal(filterDeletedRows(rows, {}).length, 3);
  });

  test('Sortierung nach Name, GP absteigend (fehlende Werte ans Ende) und Datum', () => {
    assert.deepEqual(sortDeletedRows(rows, { field: 'name', dir: 'asc' }).map((r) => r.name), ['Anton', 'Berta', 'Zora']);
    assert.deepEqual(sortDeletedRows(rows, { field: 'gp', dir: 'desc' }).map((r) => r.name), ['Anton', 'Zora', 'Berta']);
    assert.deepEqual(sortDeletedRows(rows, { field: 'gp', dir: 'asc' }).map((r) => r.name), ['Zora', 'Anton', 'Berta']);
    assert.deepEqual(sortDeletedRows(rows, { field: 'updated_at', dir: 'desc' }).map((r) => r.name), ['Anton', 'Zora', 'Berta']);
  });
});
