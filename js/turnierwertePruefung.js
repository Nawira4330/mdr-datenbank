// Turnierwerte-Prüfung (turnierwertepruefung.html): zeigt eigene Pferde, bei denen
// KEINE Disziplin "gut" ist. Nutzerwunsch 2026-11-20, Regeln:
// - Eine Disziplin ist GUT, wenn ihr Wert die Grenze der LK erreicht (Grenze selbst zählt
//   als erreicht) UND das Interieur höchstens 2,33 beträgt: LK10 ab 150 (oder 140),
//   LK9 ab 200, LK8 ab 230; LK7 und besser haben keine Grenze (nur das Interieur zählt).
// - Reicht EINE gute Disziplin, ist das Pferd in Ordnung. Angezeigt werden nur Pferde ohne
//   gute Disziplin. Beide LK10-Grenzen (150 und 140) werden nebeneinander angegeben.
// - Pferde mit mindestens einer Disziplin ab dem "herausstechend"-Wert (Standard 240) werden
//   markiert, damit sie gesondert angeschaut werden (hohe Werte, aber z.B. Interieur zu hoch).
// - Pferde mit Zuchtzulassung (ZZL) werden standardmäßig ausgeblendet.
// - Filter "Nur Fohlen": nur Pferde, deren Name mit "Fohlen" beginnt (automatisch benannte
//   Fohlen wie "Fohlen_Mutter X Vater"), statt aller eigenen Pferde ohne ZZL.
// - Was der Filter ausschließt (ZZL-Pferde, Nicht-Fohlen), wird gar nicht erst geladen,
//   gezählt oder angezeigt (Nutzerwunsch 2026-11-20) - der Filter wirkt schon in der
//   Datenbankabfrage (spart Egress).
// Geprüft werden die gespeicherten Turnierwerte (horses.computed_tournament_values, siehe
// js/tournamentScoring.js); nur die eigenen Pferde werden geladen, und zwar erst auf Klick.

const TW_DEFAULTS = { lk10Strict: 150, lk10Loose: 140, lk9: 200, lk8: 230, intMax: 2.33, standout: 240 };

// Fohlen = Name beginnt mit "Fohlen" (z.B. "Fohlen_Aliada x ~Sun~ X ...").
function twIsFoal(name) {
  return /^\s*fohlen/i.test(String(name ?? ''));
}

function twRound2(n) {
  return Math.round(n * 100) / 100;
}

// Grenze der LK (null = keine Grenze, LK7 und besser).
function twLimit(lk, lk10Limit, opts) {
  if (lk === 10) return lk10Limit;
  if (lk === 9) return opts.lk9;
  if (lk === 8) return opts.lk8;
  return null;
}

function twIsGood(v, lk10Limit, opts) {
  const min = twLimit(v.lk, lk10Limit, opts);
  const reached = min == null || v.wert >= min;
  const intOk = v.interieur != null && twRound2(v.interieur) <= opts.intMax;
  return reached && intOk;
}

// Warum eine Disziplin nicht gut ist: 'wert' (unter der Grenze), 'int' (Interieur zu hoch), 'beides'.
function twWhyNotGood(v, lk10Limit, opts) {
  const min = twLimit(v.lk, lk10Limit, opts);
  const belowLimit = min != null && v.wert < min;
  const intBad = v.interieur == null || twRound2(v.interieur) > opts.intMax;
  if (belowLimit && intBad) return 'beides';
  if (belowLimit) return 'wert';
  if (intBad) return 'int';
  return null;
}

// horses: { id, name, gender, birthdate, tags, breeding_allowed, computed_tournament_values }
// Rückgabe: { geprueft, ohneWerte, ausgeblendetZZL, treffer: [...] } - treffer enthält nur Pferde
// ohne gute Disziplin bei der STRENGEREN LK10-Grenze (ein Pferd ohne gute Disziplin bei der lockeren
// Grenze hat auch bei der strengeren keine); "auchLocker" sagt, ob es das auch bei der lockeren hat.
function evaluateTournamentCheck(horses, options = {}) {
  const opts = { ...TW_DEFAULTS, ...options };
  const includeZzl = !!opts.includeZzl;
  const strict = Math.max(opts.lk10Strict, opts.lk10Loose);
  const loose = Math.min(opts.lk10Strict, opts.lk10Loose);

  let ausgeblendetZZL = 0;
  let keinFohlen = 0;
  let ohneWerte = 0;
  let geprueft = 0;
  const treffer = [];

  for (const h of horses || []) {
    if (opts.onlyFoals && !twIsFoal(h.name)) { keinFohlen += 1; continue; }
    if (h.breeding_allowed === true && !includeZzl) { ausgeblendetZZL += 1; continue; }
    const all = (Array.isArray(h.computed_tournament_values) ? h.computed_tournament_values : [])
      .filter((v) => v && v.complete && v.lk != null && v.wert != null)
      .sort((a, b) => b.wert - a.wert);
    if (!all.length) { ohneWerte += 1; continue; }
    geprueft += 1;

    const goodStrict = all.filter((v) => twIsGood(v, strict, opts));
    if (goodStrict.length) continue;

    const goodLoose = all.filter((v) => twIsGood(v, loose, opts));
    treffer.push({
      id: h.id,
      name: h.name,
      gender: h.gender || '',
      birthdate: h.birthdate || null,
      zzl: h.breeding_allowed === true,
      tags: (h.tags || []).map((t) => t.label),
      auchLocker: goodLoose.length === 0,
      herausstechend: all.some((v) => v.wert >= opts.standout),
      beste: all.slice(0, 3).map((v) => ({ ...v, grund: twWhyNotGood(v, strict, opts) })),
      lockerGute: goodLoose.slice(0, 2),
    });
  }
  return { geprueft, ohneWerte, ausgeblendetZZL, keinFohlen, onlyFoals: !!opts.onlyFoals, treffer, strict, loose };
}

// --- Seite ---------------------------------------------------------------------

function twEscape(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function twFmtInt(i) {
  return i == null ? '?' : twRound2(i).toFixed(2).replace('.', ',');
}

function twFmtDiscipline(v, opts) {
  const grund = { wert: 'unter der Grenze', int: 'Interieur zu hoch', beides: 'unter der Grenze und Interieur zu hoch' }[v.grund] || '';
  return `${twEscape(v.name)} <strong>${v.wert}</strong> (LK${v.lk}, Int ${twFmtInt(v.interieur)})${grund ? ` <span class="muted small">– ${grund}</span>` : ''}`;
}

function twRenderResult(result, opts) {
  const intro = `<p class="small muted">${result.onlyFoals ? 'Nur Fohlen: ' : ''}${result.geprueft} Pferd${result.geprueft === 1 ? '' : 'e'} geprüft` +
    (result.ohneWerte ? `, ${result.ohneWerte} ohne vollständige Turnierwerte übersprungen` : '') + '.</p>';
  if (!result.treffer.length) {
    return `${intro}<p>✅ Alle geprüften Pferde haben mindestens eine gute Disziplin.</p>`;
  }
  const rows = result.treffer.map((t) => {
    const age = t.birthdate && typeof formatAge === 'function' ? formatAge(t.birthdate) : '';
    const standout = t.herausstechend
      ? `<div class="small" style="color: var(--warning); font-weight: 600;">⭐ herausstechend (Wert ab ${opts.standout}) – bitte gesondert ansehen</div>`
      : '';
    return `<tr>
      <td data-label="Name"><a href="view.html?id=${encodeURIComponent(t.id)}">${twEscape(t.name)}</a>${t.zzl ? ' <span class="muted small">(ZZL)</span>' : ''}${standout}</td>
      <td data-label="Geschlecht/Alter">${twEscape(t.gender)}${age ? `, ${twEscape(age)}` : ''}</td>
      <td data-label="Schlagwörter">${twEscape(t.tags.join(', '))}</td>
      <td data-label="Beste Disziplinen">${t.beste.map((v) => `<div>${twFmtDiscipline(v, opts)}</div>`).join('')}</td>
      <td data-label="LK10 ab ${result.strict}">keine gute Disziplin</td>
      <td data-label="LK10 ab ${result.loose}">${t.auchLocker ? 'keine gute Disziplin' : `<span style="color: var(--success);">mit</span>${t.lockerGute.map((v) => `<div>${twEscape(v.name)} <strong>${v.wert}</strong> (LK${v.lk}, Int ${twFmtInt(v.interieur)})</div>`).join('')}`}</td>
    </tr>`;
  }).join('');
  return `${intro}
    <p><strong>${result.treffer.length}</strong> Pferd${result.treffer.length === 1 ? '' : 'e'} ohne gute Disziplin (bei LK10 ab ${result.strict}):</p>
    <div class="table-wrap"><table>
      <thead><tr><th>Name</th><th>Geschlecht/Alter</th><th>Schlagwörter</th><th>Beste Disziplinen</th><th>LK10 ab ${result.strict}</th><th>LK10 ab ${result.loose}</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>`;
}

function twReadOptions() {
  const num = (id, fallback) => {
    const v = parseFloat(String(document.getElementById(id).value).replace(',', '.'));
    return Number.isFinite(v) ? v : fallback;
  };
  return {
    lk10Strict: num('tw-lk10-strict', TW_DEFAULTS.lk10Strict),
    lk10Loose: num('tw-lk10-loose', TW_DEFAULTS.lk10Loose),
    lk9: num('tw-lk9', TW_DEFAULTS.lk9),
    lk8: num('tw-lk8', TW_DEFAULTS.lk8),
    intMax: num('tw-int-max', TW_DEFAULTS.intMax),
    standout: num('tw-standout', TW_DEFAULTS.standout),
    includeZzl: document.getElementById('tw-include-zzl').checked,
    onlyFoals: document.getElementById('tw-scope').value === 'fohlen',
  };
}

// LIKE-Sonderzeichen im Besitzernamen entschärfen (z.B. "Bella_99": "_" ist sonst ein Platzhalter).
function twEscapeLike(str) {
  return String(str).replace(/[\\%_]/g, (c) => `\\${c}`);
}

// Zuletzt geladene Pferde samt Auswahl, mit der sie geladen wurden. Die Grenzen wirken darauf,
// ohne erneut zu laden (Egress); ändert sich die Auswahl (Fohlen/ZZL), passen die Daten nicht mehr
// und es wird erst nach erneutem Klick auf "Prüfen" geladen.
let twLoaded = null; // { key, horses }

function twScopeKey(opts) {
  return `${opts.onlyFoals ? 'fohlen' : 'alle'}|${opts.includeZzl ? 'zzl' : 'ohneZzl'}`;
}

function twRender() {
  if (!twLoaded) return;
  const opts = twReadOptions();
  const resultEl = document.getElementById('tw-result');
  if (twLoaded.key !== twScopeKey(opts)) {
    resultEl.innerHTML = '<p class="muted small">Auswahl geändert – bitte auf „Prüfen“ klicken.</p>';
    return;
  }
  resultEl.innerHTML = twRenderResult(evaluateTournamentCheck(twLoaded.horses, opts), opts);
}

async function twRun(ownerName) {
  const statusEl = document.getElementById('tw-status');
  const resultEl = document.getElementById('tw-result');
  const btn = document.getElementById('tw-run-btn');
  btn.disabled = true;
  statusEl.textContent = 'Lade deine Pferde …';
  resultEl.innerHTML = '';
  try {
    // Nur die Spalten, die die Prüfung braucht, nur die eigenen Pferde und nur die, die der
    // Filter nicht ausschließt (Egress).
    const opts = twReadOptions();
    let query = supabaseClient.from('horses')
      .select('id, name, gender, breeding_allowed, birthdate, tags, computed_tournament_values')
      .ilike('owner', twEscapeLike(ownerName));
    if (!opts.includeZzl) query = query.or('breeding_allowed.is.null,breeding_allowed.eq.false');
    if (opts.onlyFoals) query = query.ilike('name', 'Fohlen%');
    const { data, error } = await fetchAllRows(query);
    if (error) throw new Error(error.message);
    twLoaded = { key: twScopeKey(opts), horses: data || [] };
    twRender();
    statusEl.textContent = `Geprüft ${new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr.`;
  } catch (e) {
    statusEl.textContent = '';
    resultEl.innerHTML = `<p class="error">Prüfung fehlgeschlagen: ${twEscape(e.message || e)}</p>`;
  } finally {
    btn.disabled = false;
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', async () => {
    if (!document.getElementById('tw-run-btn')) return;
    const session = await requireSession();
    if (!session) return;
    await renderSharedNav(session);
    const ownerName = await canonicalOwner(session.user.email.split('@')[0]);
    document.getElementById('tw-identity').textContent = ownerName;
    // Läuft nur auf Klick, nie automatisch beim Öffnen.
    document.getElementById('tw-run-btn').addEventListener('click', () => twRun(ownerName));
    // Filter/Grenzen ändern: nur neu auswerten, nicht neu laden.
    ['tw-scope', 'tw-include-zzl', 'tw-lk10-strict', 'tw-lk10-loose', 'tw-lk9', 'tw-lk8', 'tw-int-max', 'tw-standout']
      .forEach((id) => document.getElementById(id).addEventListener('change', twRender));
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { TW_DEFAULTS, twIsGood, twWhyNotGood, evaluateTournamentCheck, twEscapeLike, twIsFoal };
}
