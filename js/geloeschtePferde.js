// Gelöschte Pferde verwalten (geloeschte-pferde.html, nur Admin-Konten, Menüpunkt nur für Admins).
// Nutzerwunsch 2026-12-10: Die Referenzkopien (foal_reference_data) gelöschter Pferde bleiben
// erhalten; sie sollen nur vom Admin gelöscht oder bearbeitet werden (Zeilenregeln siehe
// migration_053) und in einem eigenen Admin-Bereich verwaltet werden. Hier:
// - Liste der gelöschten Pferde (Ansicht "geloeschte_pferde", migration_053), nur auf Klick
//   geladen (wie die übrigen Prüfungen in der Verwaltung), danach im Browser zwischengespeichert.
// - Wiederherstellen: legt das Pferd aus der Kopie wieder in "horses" an (neue ID), die alte Kopie
//   wird entfernt, damit Referenzdaten nicht doppelt zählen (das Speichern legt eine neue an).
// - Endgültig löschen: entfernt die Kopie(n) dieses Namens - danach fehlen die Werte auch im
//   Stammbaum der Nachkommen.
// Die reinen Funktionen (Auswahl der Wiederherstellungs-Felder, Filter, Sortierung) sind
// DOM-unabhängig und in tests/geloeschte-pferde.test.js getestet.

// Spalten der Kopie, die beim Wiederherstellen wieder in "horses" gehen (gleiche Namen/Typen).
// user_id setzt die Datenbank selbst (Standard: wiederherstellendes Admin-Konto); Schlagwörter und
// Geburtsdatum stehen nicht in der Kopie.
const RESTORE_COLUMNS = [
  'name', 'external_id', 'gender', 'breed', 'purebred_pct', 'breed_composition', 'coat_color', 'disease_free',
  'owner', 'breeding_allowed', 'hlp_slp', 'ico', 'genetic_diseases', 'disease_gene_overrides', 'colors',
  'color_gene_overrides', 'exterior_genetics', 'exterior_descriptive', 'temperament', 'disciplines', 'traits',
  'tournament_potential', 'pedigree', 'raw_text', 'notes', 'image_url',
];

// Spalten der Liste (Ansicht geloeschte_pferde): genug für Name/Rasse/Besitzer/GP/Ext/Int/Farbe.
const GP_LIST_COLUMNS = 'id, name, external_id, gender, breed, coat_color, owner, breeding_allowed, exterior_genetics, exterior_descriptive, temperament, tournament_potential, image_url, updated_at';

// Payload zum Wiederherstellen aus der vollständigen Kopie. Ein Bild im eigenen Speicher
// (horse-images) wurde beim Löschen des Pferds mit gelöscht und würde ins Leere zeigen - nur
// Links zum Spiel bleiben erhalten. ownBucketPrefix = öffentliche URL des Buckets (zum Erkennen).
function buildRestorePayload(copy, ownBucketPrefix) {
  const payload = {};
  for (const col of RESTORE_COLUMNS) {
    if (copy[col] !== undefined) payload[col] = copy[col];
  }
  const droppedImage = !!(payload.image_url && ownBucketPrefix && String(payload.image_url).startsWith(ownBucketPrefix));
  if (droppedImage) payload.image_url = null;
  return { payload, droppedImage };
}

// Filter + Sortierung der Liste. filters: { text, owner } (leer = alle); sort: { field, dir }.
function filterDeletedRows(rows, filters = {}) {
  const text = String(filters.text || '').trim().toLowerCase();
  const owner = String(filters.owner || '').toLowerCase();
  return (rows || []).filter((r) => {
    if (text && !`${r.name || ''} ${r.breed || ''} ${r.coat_color || ''}`.toLowerCase().includes(text)) return false;
    if (owner && String(r.owner || '').toLowerCase() !== owner) return false;
    return true;
  });
}

function sortDeletedRows(rows, sort = { field: 'name', dir: 'asc' }) {
  const factor = sort.dir === 'desc' ? -1 : 1;
  const value = (r) => {
    switch (sort.field) {
      case 'gp': return r.derived?.gp ?? null;
      case 'ext': return r.derived?.ext ?? null;
      case 'extPct': return r.derived?.extPct ?? null;
      case 'int': return r.derived?.int ?? null;
      case 'updated_at': return r.updated_at || '';
      default: return String(r[sort.field] ?? '').toLowerCase();
    }
  };
  return [...rows].sort((a, b) => {
    const va = value(a);
    const vb = value(b);
    if (va == null && vb == null) return 0;
    if (va == null) return 1; // fehlende Werte immer ans Ende
    if (vb == null) return -1;
    if (va < vb) return -1 * factor;
    if (va > vb) return 1 * factor;
    return String(a.name).localeCompare(String(b.name), 'de');
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { RESTORE_COLUMNS, GP_LIST_COLUMNS, buildRestorePayload, filterDeletedRows, sortDeletedRows };
}

// --- Seite ---------------------------------------------------------------------

if (typeof document !== 'undefined') {
  let deletedRows = [];
  let deletedVersion = null;
  let sort = { field: 'name', dir: 'asc' };

  const el = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));

  function derivedOf(r) {
    const gp = r.tournament_potential?.['Gesamtpotenzial'];
    return {
      gp: gp != null && gp !== '' ? Number(gp) : null,
      ext: averageScore(r.exterior_descriptive, scoreExteriorTerm),
      extPct: r.exterior_genetics?.percent ?? null,
      int: averageScore(r.temperament, scoreTemperamentTerm),
    };
  }

  // Abruf der Liste - eigene Funktion, damit sie sich testen/ersetzen lässt
  async function fetchDeletedRows() {
    const { data, error } = await fetchAllRows(supabaseClient.from('geloeschte_pferde').select(GP_LIST_COLUMNS));
    return { value: data, error };
  }

  async function loadList() {
    const status = el('gp-status');
    const btn = el('gp-load-btn');
    btn.disabled = true;
    status.textContent = 'Lade …';
    try {
      const res = await loadWithCache({
        cacheKey: 'geloeschte_pferde_liste_v1',
        tables: ['geloeschte_pferde'],
        sig: GP_LIST_COLUMNS,
        knownVersion: deletedRows.length ? deletedVersion : null,
        unknownMeansUnchanged: false,
        fetchFresh: fetchDeletedRows,
      });
      if (res.error) throw new Error(`${res.error.message} – wurde Migration 053 im SQL-Editor ausgeführt?`);
      if (!res.unchanged) {
        deletedRows = (res.value || []).map((r) => ({ ...r, derived: derivedOf(r) }));
        deletedVersion = res.version;
      }
      fillOwnerFilter();
      render();
      status.textContent = `Geladen ${new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr.`;
    } catch (e) {
      status.textContent = '';
      el('gp-result').innerHTML = `<p class="error">${esc(e.message || e)}</p>`;
    } finally {
      btn.disabled = false;
    }
  }

  function fillOwnerFilter() {
    const select = el('gp-owner');
    const keep = select.value;
    // je Name nur eine Schreibweise (alte Kopien haben z.B. "nawira13" statt "Nawira13")
    const owners = knownOwnerNames(buildOwnerIndex(deletedRows.map((r) => r.owner)));
    select.innerHTML = '<option value="">Alle Besitzer</option>' + owners.map((o) => `<option>${esc(o)}</option>`).join('');
    select.value = owners.includes(keep) ? keep : '';
  }

  function sortArrow(field) {
    return sort.field === field ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : '';
  }

  function render() {
    const rows = sortDeletedRows(filterDeletedRows(deletedRows, { text: el('gp-text').value, owner: el('gp-owner').value }), sort);
    const fmt = (n, d = 2) => (n == null ? '–' : Number(n).toFixed(d).replace('.', ','));
    const body = rows.map((r) => `<tr>
      <td data-label="Name">${esc(r.name)}${r.external_id ? ` <a href="https://www.morning-dust-ranch.de/index2.php?site=pferd&id=${encodeURIComponent(r.external_id)}" target="_blank" rel="noopener" title="Zum Pferd im Spiel">🔗</a>` : ''}</td>
      <td data-label="Geschlecht">${esc(r.gender)}</td>
      <td data-label="Rasse">${esc(normalizeBreed(r.breed) || 'Rasselos')}</td>
      <td data-label="Farbe">${esc(r.coat_color)}</td>
      <td data-label="Besitzer">${esc(r.owner)}</td>
      <td data-label="GP">${r.derived.gp ?? '–'}</td>
      <td data-label="Ext">${fmt(r.derived.ext)}</td>
      <td data-label="Ext%">${r.derived.extPct != null ? `${r.derived.extPct}%` : '–'}</td>
      <td data-label="Int">${fmt(r.derived.int)}</td>
      <td data-label="Zuletzt gespeichert">${r.updated_at ? esc(formatTimestamp(r.updated_at)) : ''}</td>
      <td data-label="Aktionen" class="actions-cell">
        <button type="button" class="secondary small" data-gp-restore="${esc(r.id)}">Wiederherstellen</button>
        <button type="button" class="danger small" data-gp-delete="${esc(r.id)}">Endgültig löschen</button>
      </td>
    </tr>`).join('');
    const th = (field, label) => `<th data-gp-sort="${field}" style="cursor:pointer">${label}${sortArrow(field)}</th>`;
    el('gp-result').innerHTML = `<p class="small muted">${rows.length} von ${deletedRows.length} gelöschten Pferden</p>
      <div class="table-wrap"><table>
        <thead><tr>${th('name', 'Name')}${th('gender', 'Geschlecht')}${th('breed', 'Rasse')}${th('coat_color', 'Farbe')}${th('owner', 'Besitzer')}${th('gp', 'GP')}${th('ext', 'Ext')}${th('extPct', 'Ext%')}${th('int', 'Int')}${th('updated_at', 'Zuletzt gespeichert')}<th>Aktionen</th></tr></thead>
        <tbody>${body || '<tr><td colspan="11">Keine gelöschten Pferde gefunden.</td></tr>'}</tbody>
      </table></div>`;
  }

  async function restoreRow(id) {
    const row = deletedRows.find((r) => r.id === id);
    if (!row) return;
    // Vollständige Kopie (eine einzelne Zeile): erst jetzt alle Spalten holen
    const { data: copy, error } = await supabaseClient.from('foal_reference_data').select('*').eq('id', id).maybeSingle();
    if (error || !copy) { alert('Kopie konnte nicht geladen werden: ' + (error?.message || 'nicht gefunden')); return; }
    const prefix = supabaseClient.storage.from(HORSE_IMAGE_BUCKET).getPublicUrl('').data.publicUrl;
    const { payload, droppedImage } = buildRestorePayload(copy, prefix);
    const hinweise = [
      'Das Pferd wird mit seinen gespeicherten Werten neu angelegt (neue ID).',
      'Schlagwörter und Geburtsdatum gehen nicht wieder mit (stehen nicht in der Kopie).',
      droppedImage ? 'Das Bild lag im eigenen Speicher und wurde mit dem Pferd gelöscht - es bleibt ohne Bild, bis du es neu einträgst.' : '',
    ].filter(Boolean).join('\n');
    if (!(await showConfirmModal('Pferd wiederherstellen', `„${row.name}“ wiederherstellen?\n\n${hinweise}`, 'Wiederherstellen'))) return;

    const { error: insertError } = await supabaseClient.from('horses').insert(payload);
    if (insertError) {
      alert(insertError.code === '23505'
        ? `Wiederherstellen nicht möglich: Ein Pferd mit dem Namen „${row.name}“ gibt es bereits.`
        : 'Wiederherstellen fehlgeschlagen: ' + insertError.message);
      return;
    }
    // Die neue Kopie legt der Datenbank-Trigger an; die alte entfernen, damit nichts doppelt zählt
    const { error: delError } = await supabaseClient.from('foal_reference_data').delete().eq('id', id);
    if (delError) console.warn('Alte Kopie konnte nicht entfernt werden:', delError.message);
    deletedRows = deletedRows.filter((r) => r.id !== id);
    deletedVersion = null;
    render();
    el('gp-status').textContent = `„${row.name}“ wiederhergestellt.`;
  }

  async function deleteRow(id) {
    const row = deletedRows.find((r) => r.id === id);
    if (!row) return;
    const ok = await showConfirmModal(
      'Endgültig löschen',
      `Die gespeicherte Kopie von „${row.name}“ endgültig löschen?\n\nDanach fehlen die Werte dieses Pferds auch im Stammbaum seiner Nachkommen und in den Referenzdaten für die Fohlenschätzung. Das lässt sich nicht rückgängig machen.`,
      'Endgültig löschen',
    );
    if (!ok) return;
    // Alle behaltenen Kopien dieses Namens (ältere Kopien früherer IDs gehören dazu)
    const { error } = await supabaseClient.from('foal_reference_data').delete().eq('name', row.name).eq('kept', true);
    if (error) { alert('Löschen fehlgeschlagen: ' + error.message); return; }
    deletedRows = deletedRows.filter((r) => r.id !== id);
    deletedVersion = null;
    render();
    el('gp-status').textContent = `Kopie von „${row.name}“ gelöscht.`;
  }

  document.addEventListener('DOMContentLoaded', async () => {
    if (!el('gp-load-btn')) return;
    const session = await requireSession();
    if (!session) return;
    if (!isAdminSession(session)) { window.location.href = 'index.html'; return; }
    await renderSharedNav(session);
    // Nur auf Klick laden, nie automatisch beim Öffnen
    el('gp-load-btn').addEventListener('click', loadList);
    ['gp-text', 'gp-owner'].forEach((id) => el(id).addEventListener('input', render));
    el('gp-result').addEventListener('click', (e) => {
      const restore = e.target.closest('[data-gp-restore]');
      const del = e.target.closest('[data-gp-delete]');
      const th = e.target.closest('[data-gp-sort]');
      if (restore) restoreRow(restore.dataset.gpRestore);
      else if (del) deleteRow(del.dataset.gpDelete);
      else if (th) {
        const field = th.dataset.gpSort;
        sort = sort.field === field ? { field, dir: sort.dir === 'asc' ? 'desc' : 'asc' } : { field, dir: 'asc' };
        render();
      }
    });
  });
}
