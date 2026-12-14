// Abschnitt "Zuchtplaner-Vorlagen" in den Einstellungen: Vorlagen für den
// Verpaarungsratgeber (MDR-Planer) anlegen, bearbeiten, löschen und eine
// Standard-Vorlage wählen. Tabelle "zuchtplaner_presets" (migration_054).
// Das "settings"-Format und die Listen unten müssen zu mdr-planer passen
// (js/vorlagen.js, COLOR_WISH_OPTIONS in js/verpaarung.js, TAG_FILTER_NONE in
// js/tagFilter.js, Auswahllisten in zuchtplaner.html).
// Alles hier wirkt sofort, unabhängig vom "Speichern"-Knopf der Seite.

const ZP_COLOR_WISHES = [
  'Scheckung', 'Overo', 'Tobiano', 'Sabino', 'Roan', 'Champagne', 'Dun', 'Cream', 'Pearl (pl)',
  'Pearl reinerbig (plpl)', 'Grey', 'Silver', 'Splashed', 'Leopard/Appaloosa',
  'Flaxen (sichtbar)', 'Flaxen-Träger (auch über Elternteil)',
];
const ZP_TAG_NONE = '__none__';
const ZP_NEXT_STATE = { neutral: 'include', include: 'exclude', exclude: 'neutral' };
// Farbwünsche haben zusätzlich "und/oder" (mindestens eine der so markierten).
const ZP_NEXT_COLOR_STATE = { neutral: 'include', include: 'exclude', exclude: 'any', any: 'neutral' };

let zpUserId = null;
let zpVorlagen = [];
let zpEditingId = null;
// Erlaubte Mix-Rassen (Rasselos) lassen sich nur im Zuchtplaner wählen -
// beim Bearbeiten hier unverändert mitnehmen.
let zpMix = [];

async function setupZuchtplanerVorlagen(userId) {
  zpUserId = userId;
  const statusEl = document.getElementById('zp-status');

  const breeds = [...document.querySelectorAll('#breed-checkboxes input[type="checkbox"]')].map((cb) => cb.value);
  zpRenderList('zp-breeds', breeds.map((b) => [b, b]));
  zpRenderList('zp-farben', ZP_COLOR_WISHES.map((c) => [c, c]));
  zpRenderList('zp-tags', [...HORSE_TAG_OPTIONS.map((t) => [t.label, t.label]), [ZP_TAG_NONE, 'Kein Schlagwort']]);

  const ownerSelect = document.getElementById('zp-owner');
  document.querySelectorAll('#custom-tile-owner option').forEach((o) => {
    if (o.value) ownerSelect.appendChild(o.cloneNode(true));
  });

  const form = document.getElementById('zp-form');
  form.addEventListener('click', (e) => {
    const item = e.target.closest('.checkdrop-tristate');
    if (item) zpCycle(item);
    const bulk = e.target.closest('[data-zp-bulk]');
    if (bulk) zpSetStates('zp-breeds', bulk.dataset.zpBulk === 'all' ? breeds : [], []);
  });
  form.addEventListener('keydown', (e) => {
    const item = e.target.closest('.checkdrop-tristate');
    if (!item || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    zpCycle(item);
  });
  document.getElementById('zp-breed-mode').addEventListener('change', zpUpdateVisibility);
  document.getElementById('zp-sort').addEventListener('change', zpUpdateVisibility);
  document.getElementById('zp-save-btn').addEventListener('click', zpSave);
  document.getElementById('zp-reset-btn').addEventListener('click', () => {
    zpFillForm(null);
    statusEl.textContent = '';
  });
  document.getElementById('zp-default-select').addEventListener('change', (e) => zpSetDefault(e.target.value));
  document.getElementById('zp-list').addEventListener('click', (e) => {
    const edit = e.target.closest('[data-zp-edit]');
    const del = e.target.closest('[data-zp-delete]');
    if (edit) zpFillForm(zpVorlagen.find((v) => v.id === edit.dataset.zpEdit));
    if (del) zpDelete(del.dataset.zpDelete);
  });

  zpFillForm(null);
  await zpLoad();
}

function zpCycle(item) {
  const next = item.closest('#zp-farben') ? ZP_NEXT_COLOR_STATE : ZP_NEXT_STATE;
  item.dataset.state = next[item.dataset.state] || 'neutral';
}

function zpRenderList(containerId, entries) {
  document.getElementById(containerId).innerHTML = entries.map(([value, label]) =>
    `<div class="checkdrop-item checkdrop-tristate" data-value="${escapeHtml(value)}" data-state="neutral" role="button" tabindex="0">
      <span class="tristate-box"></span><span>${escapeHtml(label)}</span>
    </div>`).join('');
}

function zpStates(containerId, state) {
  return [...document.querySelectorAll(`#${containerId} .checkdrop-tristate[data-state="${state}"]`)].map((el) => el.dataset.value);
}

function zpSetStates(containerId, include = [], exclude = [], any = []) {
  document.querySelectorAll(`#${containerId} .checkdrop-tristate`).forEach((el) => {
    el.dataset.state = include.includes(el.dataset.value) ? 'include'
      : exclude.includes(el.dataset.value) ? 'exclude'
        : any.includes(el.dataset.value) ? 'any' : 'neutral';
  });
}

function zpUpdateVisibility() {
  document.getElementById('zp-breed-fields').hidden = document.getElementById('zp-breed-mode').value !== 'custom';
  document.getElementById('zp-combo-fields').hidden = document.getElementById('zp-sort').value !== 'combo';
}

function zpFillForm(vorlage) {
  const s = vorlage?.settings || {};
  zpEditingId = vorlage?.id || null;
  zpMix = s.breeds?.mix || [];
  document.getElementById('zp-form-title').textContent = vorlage ? `Vorlage „${vorlage.name}“ bearbeiten` : 'Neue Vorlage';
  document.getElementById('zp-name').value = vorlage?.name || '';
  document.getElementById('zp-breed-mode').value = s.breeds ? 'custom' : 'auto';
  zpSetStates('zp-breeds', s.breeds?.include, s.breeds?.exclude);
  document.getElementById('zp-rasselos').value = s.breeds?.rasselos || '';
  document.getElementById('zp-schwerpunkt').value = s.schwerpunkt || 'gp';
  document.getElementById('zp-sort').value = s.sortMode || 'best';
  document.getElementById('zp-combo-second').value = s.comboSecond || 'extpct';
  document.getElementById('zp-combo-weight').value = s.comboWeight ?? 50;
  zpSetStates('zp-farben', s.farben?.include, s.farben?.exclude, s.farben?.any);
  zpSetStates('zp-tags', s.tags?.include, s.tags?.exclude);
  document.getElementById('zp-owner').value = s.owner || '';
  zpUpdateVisibility();
}

function zpCollect() {
  const weight = parseInt(document.getElementById('zp-combo-weight').value, 10);
  return {
    breeds: document.getElementById('zp-breed-mode').value === 'custom' ? {
      include: zpStates('zp-breeds', 'include'),
      exclude: zpStates('zp-breeds', 'exclude'),
      rasselos: document.getElementById('zp-rasselos').value,
      mix: zpMix,
    } : null,
    schwerpunkt: document.getElementById('zp-schwerpunkt').value,
    sortMode: document.getElementById('zp-sort').value,
    comboSecond: document.getElementById('zp-combo-second').value,
    comboWeight: Number.isFinite(weight) ? Math.min(100, Math.max(0, weight)) : 50,
    farben: { include: zpStates('zp-farben', 'include'), any: zpStates('zp-farben', 'any'), exclude: zpStates('zp-farben', 'exclude') },
    tags: { include: zpStates('zp-tags', 'include'), exclude: zpStates('zp-tags', 'exclude') },
    owner: document.getElementById('zp-owner').value,
  };
}

async function zpLoad() {
  const listEl = document.getElementById('zp-list');
  const { data, error } = await supabaseClient
    .from('zuchtplaner_presets')
    .select('id, name, settings, is_default')
    .eq('user_id', zpUserId)
    .order('name');
  if (error) {
    listEl.innerHTML = '<p class="error">Vorlagen konnten nicht geladen werden (falls die Tabelle fehlt: migration_054_zuchtplaner_vorlagen.sql im Supabase-Dashboard ausführen).</p>';
    return;
  }
  zpVorlagen = data;
  listEl.innerHTML = data.length ? data.map((v) =>
    `<div class="list-row">
      <span>${escapeHtml(v.name)}</span>
      <button type="button" class="secondary small" data-zp-edit="${v.id}">Bearbeiten</button>
      <button type="button" class="danger small" data-zp-delete="${v.id}">Löschen</button>
    </div>`).join('') : '<p class="muted small">Noch keine Zuchtplaner-Vorlagen gespeichert.</p>';

  const select = document.getElementById('zp-default-select');
  select.innerHTML = '<option value="">Keine (Standard-Einstellungen)</option>'
    + data.map((v) => `<option value="${v.id}">${escapeHtml(v.name)}</option>`).join('');
  select.value = data.find((v) => v.is_default)?.id || '';
}

async function zpSave() {
  const statusEl = document.getElementById('zp-status');
  const name = document.getElementById('zp-name').value.trim();
  if (!name) {
    statusEl.textContent = 'Bitte einen Namen für die Vorlage eingeben.';
    return;
  }
  statusEl.textContent = 'Speichert…';
  const settings = zpCollect();
  // Beim Bearbeiten über die Id (Umbenennen möglich), sonst überschreibt
  // derselbe Name die vorhandene Vorlage.
  const table = supabaseClient.from('zuchtplaner_presets');
  const { error } = zpEditingId
    ? await table.update({ name, settings }).eq('id', zpEditingId)
    : await table.upsert({ user_id: zpUserId, name, settings }, { onConflict: 'user_id,name' });
  if (error) {
    statusEl.textContent = 'Speichern fehlgeschlagen: ' + error.message;
    return;
  }
  zpFillForm(null);
  await zpLoad();
  statusEl.textContent = `✓ Vorlage „${name}“ gespeichert`;
}

async function zpSetDefault(id) {
  const statusEl = document.getElementById('zp-status');
  statusEl.textContent = 'Speichert…';
  // Erst alle zurücksetzen (höchstens eine Standard-Vorlage je Konto).
  let { error } = await supabaseClient.from('zuchtplaner_presets')
    .update({ is_default: false }).eq('user_id', zpUserId).eq('is_default', true);
  if (!error && id) {
    ({ error } = await supabaseClient.from('zuchtplaner_presets').update({ is_default: true }).eq('id', id));
  }
  await zpLoad();
  statusEl.textContent = error ? 'Speichern fehlgeschlagen: ' + error.message : '✓ Standard-Vorlage gespeichert';
}

async function zpDelete(id) {
  if (!(await showConfirmModal('Vorlage löschen', 'Diese Zuchtplaner-Vorlage wirklich löschen?', 'Löschen'))) return;
  const { error } = await supabaseClient.from('zuchtplaner_presets').delete().eq('id', id);
  if (error) {
    document.getElementById('zp-status').textContent = 'Löschen fehlgeschlagen: ' + error.message;
    return;
  }
  if (zpEditingId === id) zpFillForm(null);
  await zpLoad();
}
