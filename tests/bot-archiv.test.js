// Discord-Bot: Eltern-Anzeige bei gelöschten Pferden (Werte aus der erhaltenen Referenzkopie
// foal_reference_data). Nutzerwunsch 2026-12-10. Ausführen mit: node --test tests/

const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

// Nachgebauter Datenbank-Client (PostgREST-Teilmenge), statt ./supabaseClient zu laden
const tables = { horses: [], foal_reference_data: [] };
const calls = [];
function makeQuery(table) {
  const q = { table, filters: [], orderBy: null, lim: null };
  q.select = () => q;
  q.eq = (c, v) => { q.filters.push([c, v]); return q; };
  q.order = (c, o) => { q.orderBy = [c, o?.ascending !== false]; return q; };
  q.limit = (n) => { q.lim = n; return q; };
  const rows = () => {
    let r = tables[table].filter((x) => q.filters.every(([c, v]) => x[c] === v));
    if (q.orderBy) r = r.slice().sort((a, b) => (a[q.orderBy[0]] < b[q.orderBy[0]] ? 1 : -1) * (q.orderBy[1] ? -1 : 1));
    return q.lim ? r.slice(0, q.lim) : r;
  };
  q.maybeSingle = async () => { calls.push(table); return { data: rows()[0] ?? null, error: null }; };
  q.then = (res, rej) => { calls.push(table); return Promise.resolve({ data: rows(), error: null }).then(res, rej); };
  return q;
}

let horses;
before(() => {
  const clientPath = path.resolve(__dirname, '../discord-bot/src/supabaseClient.js');
  const origLoad = Module._load;
  Module._load = function (request, parent, ...rest) {
    if (parent && path.resolve(path.dirname(parent.filename), request) === clientPath.replace(/\.js$/, '')) {
      return { from: (t) => makeQuery(t) };
    }
    return origLoad.call(this, request, parent, ...rest);
  };
  horses = require('../discord-bot/src/horses.js');
  Module._load = origLoad;
});

describe('fetchHorseOrArchivedByName', () => {
  test('lebendes Pferd kommt aus horses, ohne Archiv-Kennzeichen und ohne zweite Abfrage', async () => {
    tables.horses = [{ id: 'h1', name: 'Lebt', gender: 'Stute' }];
    tables.foal_reference_data = [{ id: 'r1', name: 'Lebt', gender: 'alt', updated_at: '2026-01-01' }];
    calls.length = 0;
    const h = await horses.fetchHorseOrArchivedByName('Lebt');
    assert.equal(h.id, 'h1');
    assert.equal(h.archiviert, undefined);
    assert.deepEqual(calls, ['horses']);
  });

  test('gelöschtes Pferd: neueste Referenzkopie, als archiviert gekennzeichnet', async () => {
    tables.horses = [];
    tables.foal_reference_data = [
      { id: 'r1', name: 'Weg', gender: 'Hengst', updated_at: '2026-01-01', tournament_potential: { Gesamtpotenzial: 300 } },
      { id: 'r2', name: 'Weg', gender: 'Hengst', updated_at: '2026-06-01', tournament_potential: { Gesamtpotenzial: 351 } },
      { id: 'r3', name: 'Anderes', gender: 'Stute', updated_at: '2026-09-01' },
    ];
    const h = await horses.fetchHorseOrArchivedByName('Weg');
    assert.equal(h.archiviert, true);
    assert.equal(h.tournament_potential.Gesamtpotenzial, 351);
    assert.equal(h.name, 'Weg');
  });

  test('weder in horses noch in der Referenzkopie -> null (Karte zeigt nur den Namen)', async () => {
    tables.horses = [];
    tables.foal_reference_data = [];
    assert.equal(await horses.fetchHorseOrArchivedByName('Nie da'), null);
  });
});

describe('Eltern-Zeile im Embed', () => {
  test('archiviertes Elternteil: Zeile mit Werten und Hinweis "nicht mehr in der Datenbank"', () => {
    const { buildHorseEmbed } = require('../discord-bot/src/embeds.js');
    const kind = { id: 'k', name: 'Kind', gender: 'Stute', breed: 'American Paint Horse', owner: 'Ice', tags: [] };
    const vater = { id: 'r2', name: 'Weg', gender: 'Hengst', coat_color: 'Black', owner: 'Ice', archiviert: true, tournament_potential: { Gesamtpotenzial: 351 } };
    const embed = buildHorseEmbed(kind, { father: vater, fatherName: 'Weg', mother: null, motherName: 'Mutter X' }).toJSON();
    const eltern = embed.fields.find((f) => f.name === 'Eltern').value;
    assert.match(eltern, /\*\*Weg\*\*/);
    assert.match(eltern, /Vater, nicht mehr in der Datenbank/);
    assert.match(eltern, /GP: 351/);
    assert.match(eltern, /Mutter: Mutter X/);
  });
});
