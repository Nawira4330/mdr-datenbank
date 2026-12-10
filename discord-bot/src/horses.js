const supabase = require('./supabaseClient');

// Bewusst KEIN select(BOT_HORSE_COLUMNS): horses.raw_text (der komplette eingefügte
// Spieltext, wird seit Kurzem wieder mitgespeichert) ist groß und wird vom Bot
// nie angezeigt - bei /mdrdb pferd würde er sonst für das Pferd UND beide
// Eltern jedes Mal mitübertragen (Egress). Die Liste enthält genau die
// Spalten, die der Bot tatsächlich liest.
const BOT_HORSE_COLUMNS = [
  'id', 'name', 'external_id', 'gender', 'breed', 'breed_composition', 'purebred_pct',
  'coat_color', 'colors', 'color_gene_overrides', 'notes', 'owner',
  'exterior_genetics', 'exterior_descriptive', 'temperament', 'tournament_potential',
  'pedigree', 'breeding_allowed', 'hlp_slp', 'tags', 'birthdate', 'image_url',
].join(', ');

// Turnierwerte (computed_tournament_values, ca. 3 KB) nur fuer das Hauptpferd der
// Karte laden, nicht fuer Eltern/Treffer-Listen (Egress): withTournament: true.
async function fetchHorseByName(name, { withTournament = false } = {}) {
  const columns = withTournament ? `${BOT_HORSE_COLUMNS}, computed_tournament_values` : BOT_HORSE_COLUMNS;
  const { data, error } = await supabase.from('horses').select(columns).eq('name', name).maybeSingle();
  if (error) throw new Error(`Supabase-Fehler beim Laden von "${name}": ${error.message}`);
  return data;
}

// Gelöschtes Pferd mit Nachkommen: die Referenzkopie (foal_reference_data) bleibt beim Löschen
// erhalten - daraus die Werte für die Eltern-Anzeige holen (neueste Kopie je Name). Nur die
// Spalten, die es dort gibt (kein tags/birthdate). "archiviert" kennzeichnet den Datensatz.
const REFERENCE_PARENT_COLUMNS = [
  'id', 'name', 'external_id', 'gender', 'breed', 'breed_composition', 'purebred_pct',
  'coat_color', 'colors', 'color_gene_overrides', 'notes', 'owner',
  'exterior_genetics', 'exterior_descriptive', 'temperament', 'tournament_potential',
  'breeding_allowed', 'hlp_slp',
].join(', ');

async function fetchHorseOrArchivedByName(name) {
  const horse = await fetchHorseByName(name);
  if (horse) return horse;
  const { data, error } = await supabase
    .from('foal_reference_data')
    .select(REFERENCE_PARENT_COLUMNS)
    .eq('name', name)
    .order('updated_at', { ascending: false })
    .limit(1);
  if (error || !data?.length) return null;
  return { ...data[0], archiviert: true };
}

async function fetchHorseById(id) {
  const { data, error } = await supabase.from('horses').select(BOT_HORSE_COLUMNS).eq('id', id).maybeSingle();
  if (error) throw new Error(`Supabase-Fehler beim Laden von Pferd ${id}: ${error.message}`);
  return data;
}

// Namenssuche (Teilstring, nicht exakt) fuer die Mehrfachauswahl bei
// /mdrdb pferd, /mdrdb-verkaufen und /mdrdb-besitzer - liefert nur die
// fuer Anzeige/Filterung noetigen Spalten (kein select('*')), da bei
// mehreren Treffern ohnehin per fetchHorseByName nachgeladen wird, sobald
// tatsaechlich ausgewaehlte Pferde bearbeitet werden.
async function searchHorsesByName(query, limit = 50) {
  let q = supabase
    .from('horses')
    .select('name, breed, breeding_allowed, gender, owner')
    .order('name')
    .limit(limit);
  if (query?.trim()) q = q.ilike('name', `%${query.trim()}%`);
  const { data, error } = await q;
  if (error) throw new Error(`Supabase-Fehler bei der Namenssuche "${query}": ${error.message}`);
  return data || [];
}

module.exports = { fetchHorseByName, fetchHorseOrArchivedByName, fetchHorseById, searchHorsesByName };
