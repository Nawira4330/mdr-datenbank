// Spalten, die die Übersichtstabelle/Filter/Sortierung/CSV-Export/
// Dashboard-Kacheln tatsächlich lesen (siehe loadAllHorsesCache weiter
// unten, der EINZIGE Server-Abruf des kompletten Bestands) - bewusst statt
// select('*'), das zusätzlich u.a.
// "raw_text" (den kompletten eingefügten Spieltext, potenziell mehrere KB
// je Pferd), "disciplines", "traits", "ico", "purebred_pct" und "user_id"
// mitgeladen hätte, obwohl keins davon hier gebraucht wird - bei ~1150
// Pferden und mehreren Abfragen je Seitenaufruf ein spürbarer Anteil am
// Egress-Volumen. "created_at" fehlt bewusst (nur checkAgeNotices braucht
// es, mit eigener, bereits schlanker Abfrage). Wird ein Feld hier künftig
// gebraucht, muss es zuerst in diese Liste aufgenommen werden, sonst bleibt
// es in den geladenen Zeilen einfach undefined.
//
// "exterior_genetics:exterior_genetics->overall" (statt der vollen Spalte)
// spart hier den mit Abstand größten Brocken (Egress-Audit 2026-10-04,
// Nutzerwunsch "Egress reduzieren"): quickPerfStats/computeDerived lesen
// aus dem kompletten Bestand ausschließlich .overall.percent (Ext%),
// NIE .rows (die 14-zeilige Genotyp-Tabelle je Pferd, ~1,27 MB/1000
// Zeilen - nur auf der einzelnen Pferdeseite gebraucht, die weiterhin
// select('*') nutzt und die Zeilen dort unverändert bekommt). Der
// PostgREST-Pfadausdruck liefert dadurch direkt {score, percent} statt
// {overall: {score, percent}, rows: [...]} - die beiden Lesestellen unten
// greifen deshalb bewusst auf .percent statt .overall.percent zu.
// "pedigree_father/_mother: pedigree->ancestors->0/1" (statt der vollen
// Spalte) - zweiter großer Egress-Hebel nach exterior_genetics
// (Egress-Audit 2026-10-04): loadBestChildBadges/parentRecordsForRow
// brauchen aus dem kompletten Bestand nur Vater- und Mutter-Name (die
// ersten zwei von bis zu 14 Stammbaum-Einträgen je Pferd), nie die
// restliche Ahnentafel - die zeigt weiterhin nur die einzelne
// Pferdeseite, die select('*') nutzt. Geprüft (2026-10-04): alle ~1236
// Pferde liegen aktuell im {ancestors:[...]}-Format vor, das ältere reine
// Array-Format (siehe auskommentierte Fallback-Logik in
// loadBestChildBadges/parentRecordsForRow) kommt in der Praxis nicht mehr
// vor und wird vom aktuellen Parser auch nicht mehr erzeugt - ein
// hypothetisches Pferd in altem Format bekäme hier einfach kein
// Vater/Mutter-Objekt (pedigree_father/_mother bleiben null), fiele also
// nur aus der Bestes-Kind-Gruppierung raus, genau wie ein Pferd ganz ohne
// Stammbaum-Daten.
const HORSE_LIST_COLUMNS = 'id, name, external_id, gender, breed, breed_composition, coat_color, disease_free, birthdate, owner, breeding_allowed, hlp_slp, genetic_diseases, disease_gene_overrides, colors, color_gene_overrides, exterior_genetics:exterior_genetics->overall, exterior_descriptive, temperament, tournament_potential, pedigree_father:pedigree->ancestors->0, pedigree_mother:pedigree->ancestors->1, notes, image_url, tags, updated_at';

let currentSort = { field: 'name', dir: 'asc' };
let selectedIds = new Set();
let lastRenderedRows = [];
let pendingDeleteIds = [];
// Id der in den Einstellungen gewählten Standard-Filtervorlage (siehe
// migration_028_default_filter_preset.sql) - null = keine, Übersicht
// startet wie bisher ungefiltert (dann greift höchstens noch
// LAST_SORT_STORAGE_KEY als Fallback für die Sortierung, siehe init()).
let defaultFilterPresetId = null;
// Id der in den Einstellungen gewählten Standard-Sortier-Vorlage (siehe
// migration_030_default_sort_preset.sql) - null = keine. Greift nur, wenn
// KEINE Standard-Filtervorlage gesetzt ist (die bringt ihre eigene
// Sortierung schon mit), siehe applyInitialFilterState().
let defaultSortPresetId = null;
// localStorage-Schlüssel für die zuletzt manuell gewählte Sortierung
// (Spaltenklick oder mobiles Sortier-Dropdown, siehe wireSortableHeaders) -
// rein geräte-lokal (kein Server-Roundtrip bei jedem Klick nötig), wird nur
// angewendet, wenn keine Standard-Filtervorlage gesetzt ist (die bringt
// ihre eigene, mit gespeicherte Sortierung schon mit, siehe applyFilterState).
const LAST_SORT_STORAGE_KEY = 'mdr_last_sort';
// Bevorzugte Rassen aus den persönlichen Einstellungen (siehe
// einstellungen.html) - null/leer = keine Einschränkung. Nur bei der
// Standardauswahl "Alle" im Rasse-Filter wirksam (siehe
// applyClientFilters), nicht bei "Alle (auch außerhalb meiner Auswahl)"
// oder einer konkret gewählten einzelnen Rasse.
let preferredBreeds = null;
// Ø-Vergleich (Checkbox "Ø-Vergleich anzeigen", siehe wireCompareAvg) -
// null = aus, sonst {gp, ext, extPercent, int} als Vergleichsbasis für
// die Grün/Rot-Markierung in rowHtml.
let compareBaseline = null;
// Persönliche Toleranzwerte für den Ø-Vergleich (Einstellungen, siehe
// migration_027_compare_tolerances.sql) - {gp, ext, extPercent, int},
// jeweils "wie viel schlechter als der Durchschnitt zählt noch als
// akzeptabel" (0/fehlend = keine Toleranz, wie bisher). Siehe cmpClass.
let compareTolerances = {};
// Häkchen "Toleranz berücksichtigen" (siehe wireCompareAvg) - bei false
// wirkt effectiveTolerance() überall wie 0, d.h. keine grüne Toleranzzone,
// nur noch strikt besser (grün) / schlechter (rot) wie vor diesem Feature.
let compareToleranceEnabled = true;
// Eingeloggtes Konto - wird u.a. von saveFilterPreset() gebraucht (siehe
// wireFilterPresets), sonst nur lokal in init() gebraucht.
let currentSession = null;
// Als Favorit markierte Pferde-IDs des eingeloggten Kontos (siehe
// migration_031_favorites_dashboard_tiles.sql) - rein persönlich, wirkt
// sich nur auf das ☆/★-Symbol in rowHtml und die "Favoriten"-Kachel aus.
let favoriteHorseIds = new Set();
// Sichtbarkeit/Reihenfolge der Kennzahlen-Kacheln (siehe
// migration_031_favorites_dashboard_tiles.sql, renderDashboardTiles) -
// leer = DEFAULT_DASHBOARD_TILES.
let dashboardTiles = [];
// Selbst angelegte, angepinnte Kacheln (Filtervorlage oder direkte
// Rasse/Geschlecht/ZZL/Alter-Kriterien, siehe
// migration_033_custom_dashboard_tiles.sql) - Definitionen (Kriterien +
// Metrik), unabhängig von dashboardTiles (das nur Reihenfolge/Sichtbarkeit
// alle Kacheln-Ids hält, siehe mergeDashboardTiles in parser.js).
let customDashboardTiles = [];
// Einzeln in den Einstellungen ausgeblendete Hinweise der Übersicht
// (siehe migration_034_notice_toggles.sql, checkAgeNotices) - enthält
// die Keys "foalStall"/"age3"/"age25". "Fehlende Daten" und
// "Vorgeschlagene Schlagwörter" sind bewusst nicht abschaltbar (direkt
// handlungsrelevant) und stehen deshalb nie in dieser Menge.
let hiddenNotices = new Set();
// "Bestes Kind"-Abzeichen (Nutzerwunsch): Pferde-ID -> Array von
// {key, symbol, label, state, childValue, parentValue, childLabel,
// parentLabel} (siehe assignBestChildBadges) - nur bei den Pferden
// gesetzt, die bei mindestens einem Wert unter ihren gleichgeschlechtigen
// Geschwistern am besten abschneiden (siehe loadBestChildBadges), alle
// anderen Pferde kommen in dieser Map gar nicht vor. Bleibt eine leere
// Map, solange die Funktion in den Einstellungen abgeschaltet ist (siehe
// bestChildBadgesEnabled).
let bestChildBadges = new Map();
// "Entthront"/"Krone"-Abzeichen für Hengste (Nutzerwunsch, siehe
// loadBestChildBadges) - Pferde-ID -> {type: 'outclassed'|'crown'}, nur
// bei Hengsten gesetzt, die die jeweilige Bedingung erfüllen. Läuft mit
// demselben Ein-/Ausschalter wie bestChildBadges (bestChildBadgesEnabled).
let stallionBadges = new Map();
// Aus den Einstellungen (siehe migration_036) - schaltet die komplette
// "Bestes Kind"-Funktion ab (Spalte/Filter/Berechnung), falls gewünscht.
let bestChildBadgesEnabled = true;
// Aus den Einstellungen (siehe migration_038) - Übersicht startet
// standardmäßig mit dem Besitzer-Filter auf das eigene Konto gesetzt,
// außer hier auf false gestellt (siehe applyDefaultOwnerFilter).
let defaultOwnerFilterEnabled = true;
// Ungefilterter Gesamtbestand für die Berechnung angepinnter Kacheln (die
// unabhängig vom gerade aktiven Tabellenfilter sein sollen) - einmalig
// geladen (siehe loadAllHorsesCache), nicht bei jedem Tabellen-Filtern neu.
let allHorsesCache = null;
// Benutzername (vor dem @) des eingeloggten Kontos - fuer den
// "Nur meine"-Schnellfilter beim Besitzer (siehe onOnlyMyHorses).
let currentIdentity = null;
let currentIsAdmin = false;
// Namens-Index (Name -> {colors, coat_color, notes, color_gene_overrides})
// über den KOMPLETTEN Bestand, für die Eltern-Hinweise bei der
// Farbgenetik (siehe genesOfRow/loadGeneIndex) - z.B. damit ein Fohlen
// eines nachweislich flfl-Elternteils in der Übersicht/beim Filtern
// ebenfalls (mindestens) als "fl"-Träger gilt, auch wenn das Fohlen selbst
// keinen eigenen Text-Hinweis liefert (analog zum Genetik-Tab eines
// einzelnen Pferds, siehe fetchParentColorHints in horseForm.js).
let geneIndex = null;

document.addEventListener('DOMContentLoaded', init);

async function init() {
  const session = await requireSession();
  if (!session) return;
  currentSession = session;
  currentIdentity = session.user.email.split('@')[0];
  currentIsAdmin = isAdminSession(session);
  if (!currentIsAdmin) {
    // Der einzelne ✗-Button je Zeile bleibt dem Admin vorbehalten - versteckt
    // per CSS (siehe style.css), damit rowHtml() nicht zwei verschiedene
    // Markup-Varianten pflegen muss. Mehrfach-Löschen ("Ausgewählte löschen")
    // steht allen offen, aber nur für die eigenen Pferde (siehe onBulkDelete).
    document.body.classList.add('hide-delete');
  }
  wireFilterForm();
  wireListStatePersistence();
  wireDashboardTileClicks();
  wireSortableHeaders();
  wireSelection();
  wireFavorites();
  wireCheckDropdowns();
  wireDeleteModal();
  wireExportCsv();
  wireCompareAvg();
  wireFilterPresets();
  wireSortPresets();
  wireScrollTop();
  showFlashBanner();

  // Gruppe A: voneinander unabhängige Supabase-Abfragen parallel statt
  // seriell (Nutzerwunsch 2026-09-09, "Ladezeit weiter beschleunigen") -
  // liefen bisher alle acht strikt nacheinander, obwohl bis auf
  // checkAgeNotices (braucht hiddenNotices aus loadUserSettings) keine
  // von einer anderen abhängt. renderSharedNav macht selbst nur einen
  // einzelnen, schreibgeschützten user_settings-Query (Verpaarungs-Log-
  // Sichtbarkeit) und kann ebenfalls uneingeschränkt mitlaufen.
  const userSettingsPromise = loadUserSettings(session);
  const horsesCachePromise = loadAllHorsesCache();
  const formerParentsPromise = loadFormerParents(); // läuft parallel, ändert nichts am Rest
  await Promise.all([
    renderSharedNav(session),
    userSettingsPromise,
    horsesCachePromise,
    showMissingDataNotice(session),
    userSettingsPromise.then(() => checkAgeNotices(session)),
    loadTagSuggestions(),
    loadFilterPresets(),
    loadSortPresets(),
  ]);

  // loadAllHorsesCache() ist jetzt der EINZIGE Server-Abruf des kompletten
  // Bestands für die ganze Seite (siehe dortiger Kommentar) - schlägt er
  // fehl, zeigt applyInitialFilterState()/renderFilteredTable() später
  // sonst fälschlich "Keine Pferde gefunden" statt einer echten
  // Fehlermeldung (allHorsesCache wäre dann einfach eine leere Liste,
  // nicht unterscheidbar von einem echten leeren Bestand) - deshalb hier
  // sofort geprüft und bei Fehler abgebrochen, wie zuvor das (inzwischen
  // entfernte) eigene Fehler-Handling in loadHorses()/buildQuery().
  const { error: horsesCacheError } = await horsesCachePromise;
  if (horsesCacheError) {
    document.querySelector('#horse-table tbody').innerHTML =
      `<tr><td colspan="21" class="error">Fehler beim Laden: ${escapeHtml(horsesCacheError.message)}</td></tr>`;
    document.querySelector('#result-count').textContent = '';
    return;
  }

  // Gruppe B: hängt von Gruppe A ab (allHorsesCache/bestChildBadgesEnabled),
  // läuft rein synchron auf dem bereits geladenen Cache (siehe Kommentar
  // bei loadAllHorsesCache) - kein weiterer Netzwerk-Abruf nötig.
  document.body.classList.toggle('hide-best-child', !bestChildBadgesEnabled);
  await formerParentsPromise;
  loadGeneIndex();
  if (bestChildBadgesEnabled) loadBestChildBadges();
  showPedigreeErrorNotice(session);
  populateFilterOptions();

  // Gruppe C: muss zuletzt laufen, braucht defaultFilterPresetId/
  // defaultSortPresetId (loadUserSettings), die Vorlagen-Dropdowns
  // (loadFilterPresets/loadSortPresets) und den Pferde-Cache.
  await applyInitialFilterState();
}

// Entscheidet, mit welchem Zustand die Übersicht startet - in dieser
// Reihenfolge:
// 1. Standard-Filtervorlage aus den Einstellungen (siehe
//    defaultFilterPresetId/migration_028), falls gesetzt - bringt ihre
//    eigene, mit gespeicherte Sortierung gleich mit. Entscheidet damit
//    auch selbst über den Besitzer-Filter (auch wenn die Vorlage dort gar
//    nichts einträgt) - Schritt 2-4 setzen den Besitzer-Filter zusätzlich
//    standardmäßig auf das eigene Konto (Nutzerwunsch, siehe
//    applyDefaultOwnerFilter/migration_038), NUR WENN keine eigene
//    Standard-Filtervorlage bereits (wie auch immer) entschieden hat.
// 2. Sonst die Standard-Sortier-Vorlage aus den Einstellungen (siehe
//    defaultSortPresetId/migration_030), falls gesetzt.
// 3. Sonst die zuletzt manuell gewählte Sortierung aus diesem Browser
//    (siehe LAST_SORT_STORAGE_KEY/saveLastSort).
// 4. Sonst der Programmstandard (Name aufsteigend).
async function applyInitialFilterState() {
  // Hat Vorrang vor Standard-Filtervorlage/-Sortierung unten - stellt den
  // zuletzt TATSÄCHLICH gesehenen Zustand wieder her (z.B. nach dem
  // Ansehen eines Pferdeprofils per "Zurück" oder "Zur Übersicht"), nicht
  // nur einen generischen Standard (Nutzerwunsch 2026-09-07).
  if (await restoreListReturnState()) return;

  // Bugfix (Nutzerfeedback 2026-09-09): eine Standard-Filtervorlage
  // "gewann" bisher IMMER gegen eine eigenstaendig gesetzte
  // Standard-Sortierung, weil dieser Block vorher direkt zurueckkehrte,
  // ohne die Sortierung unten je zu pruefen - dabei blieb es einfach bei
  // der Sortierung, die zufaellig aktiv war, als die Filtervorlage
  // gespeichert wurde (Filtervorlagen speichern ueber collectFilterState()
  // ebenfalls sortField/sortDir mit ab). "filterApplied" merkt sich nur,
  // ob wir schon geladen haben - die eigentliche Standard-Sortierung wird
  // trotzdem noch geprueft und hat als eigenstaendige Einstellung Vorrang.
  let filterApplied = false;
  if (defaultFilterPresetId) {
    const { data, error } = await supabaseClient
      .from('filter_presets')
      .select('filters')
      .eq('id', defaultFilterPresetId)
      .maybeSingle();
    if (!error && data?.filters) {
      await applyFilterState(data.filters);
      // Zeigt in "Vorlage laden…" an, welche Vorlage gerade aktiv ist -
      // nur kosmetisch, wirkt sich nicht auf die Filterung selbst aus.
      const presetSelect = document.querySelector('#filter-preset-select');
      if ([...presetSelect.options].some((o) => o.value === defaultFilterPresetId)) {
        presetSelect.value = defaultFilterPresetId;
      }
      filterApplied = true;
    }
  }

  if (defaultSortPresetId) {
    const { data, error } = await supabaseClient
      .from('sort_presets')
      .select('sort_field, sort_dir')
      .eq('id', defaultSortPresetId)
      .maybeSingle();
    if (!error && data?.sort_field) {
      currentSort = { field: data.sort_field, dir: data.sort_dir };
      syncMobileSortControls();
      // Zeigt in "Sortierung laden…" an, welche Vorlage gerade aktiv ist -
      // nur kosmetisch, wirkt sich nicht auf die Sortierung selbst aus.
      const sortPresetSelect = document.querySelector('#sort-preset-select');
      if ([...sortPresetSelect.options].some((o) => o.value === defaultSortPresetId)) {
        sortPresetSelect.value = defaultSortPresetId;
      }
      applyDefaultOwnerFilter();
      // Erneutes Rendern noetig, damit die jetzt korrigierte Sortierung
      // auch wirklich greift (applyDefaultOwnerFilter ist ungefaehrlich
      // erneut aufrufbar - setzt nur, wenn das Besitzer-Feld noch leer
      // ist). allHorsesCache ist zu diesem Zeitpunkt schon geladen (Gruppe
      // A in init()), ein echter Server-Abruf ist hier nicht mehr nötig.
      renderFilteredTable();
      return;
    }
  }

  if (filterApplied) return;

  try {
    const saved = JSON.parse(localStorage.getItem(LAST_SORT_STORAGE_KEY));
    if (saved?.field) {
      currentSort = saved;
      syncMobileSortControls();
    }
  } catch {
    // Ungültiger/fehlender localStorage-Wert - beim Programmstandard bleiben.
  }
  applyDefaultOwnerFilter();
  renderFilteredTable();
}

// Lädt die in einstellungen.html gewählten persönlichen Einstellungen für
// das eingeloggte Konto (siehe migration_017/018) und wendet die
// bevorzugten Rassen an (preferredBreeds, siehe applyClientFilters). Das
// Aus-/Einblenden des "Verpaarungs-Log"-Menüpunkts übernimmt zentral
// renderSharedNav() (js/nav.js), da das jetzt auf jeder Seite gilt, nicht
// nur hier.
async function loadUserSettings(session) {
  const { data, error } = await supabaseClient
    .from('user_settings')
    .select('preferred_breeds, compare_tolerances, default_filter_preset_id, default_sort_preset_id, favorite_horse_ids, dashboard_tiles, custom_dashboard_tiles, hidden_notices, best_child_badges_enabled, default_owner_filter_enabled')
    .eq('user_id', session.user.id)
    .maybeSingle();
  preferredBreeds = (!error && data?.preferred_breeds?.length) ? data.preferred_breeds : null;
  compareTolerances = (!error && data?.compare_tolerances) || {};
  defaultFilterPresetId = (!error && data?.default_filter_preset_id) || null;
  defaultSortPresetId = (!error && data?.default_sort_preset_id) || null;
  favoriteHorseIds = new Set((!error && data?.favorite_horse_ids) || []);
  customDashboardTiles = (!error && data?.custom_dashboard_tiles) || [];
  dashboardTiles = mergeDashboardTiles(!error ? data?.dashboard_tiles : null, customDashboardTiles);
  hiddenNotices = new Set((!error && data?.hidden_notices) || []);
  // NOT NULL DEFAULT true - fehlt nur, solange nie gespeichert.
  bestChildBadgesEnabled = !error && data?.best_child_badges_enabled != null ? data.best_child_badges_enabled : true;
  defaultOwnerFilterEnabled = !error && data?.default_owner_filter_enabled != null ? data.default_owner_filter_enabled : true;
}

// Einmaliger, ungefilterter Voll-Abruf über den kompletten Bestand -
// gemeinsam genutzt von angepinnten Dashboard-Kacheln (computeCustomTileValue),
// den Farbgenetik-Eltern-Hinweisen (geneIndex) UND den "Bestes Kind"/
// Hengst-Status-Abzeichen (loadBestChildBadges). Bugfix (Nutzerfeedback
// 2026-09-09): das waren bisher DREI unabhängige, sich stark überschneidende
// Vollabfragen des gesamten (>1200 Pferde umfassenden) Bestands bei jedem
// Aufruf der Übersicht - spürbar langsam, weil jede davon eigene, über das
// serverseitige 1000-Zeilen-Limit paginierte Anfragen brauchte.
// HORSE_LIST_COLUMNS deckt als bewusst breite Spaltenliste alle drei
// Verwendungszwecke gleichzeitig ab (und inzwischen auch loadHorses()/
// renderFilteredTable() selbst, siehe dort - EIN fetchAllRows()-Durchlauf
// pro tatsächlicher Datenänderung genügt jetzt für den kompletten
// Seitenaufruf statt vormals mehrerer unabhängiger Vollabfragen).
// Gibt den Fehler zurück (statt ihn nur stillschweigend zu verschlucken),
// damit loadHorses() bei einem fehlgeschlagenen Abruf weiterhin die
// gewohnte Fehlermeldung in der Tabelle anzeigen kann (siehe dort) - diese
// Funktion bleibt trotzdem die EINZIGE Stelle, die allHorsesCache setzt.
//
// Egress (Nutzerwunsch 2026-10-08): ein Abruf kostet ~3,7 MB und passierte bei
// JEDEM Aufruf der Übersicht. Jetzt über js/horsesCache.js (loadWithCache): der
// Bestand liegt im Browser (IndexedDB) und wird nur dann neu vom Server geholt,
// wenn sich laut winziger Prüfabfrage (updated_at + Anzahl der Pferde)
// etwas geändert hat - das ist seit migration_046 zuverlässig, weil updated_at
// nur noch bei ECHTEN Änderungen springt. Nach einem eigenen Speichern/
// Löschen/Bulk-Update (loadHorses) wird dadurch ganz normal neu geladen.
// Kann die Prüfung nicht beantwortet werden, wird voll geladen
// (unknownMeansUnchanged: false) - nach einer eigenen Änderung darf die
// Liste nie stillschweigend veraltet bleiben.
let allHorsesVersion = null;

async function loadAllHorsesCache() {
  const res = await loadWithCache({
    cacheKey: 'overview_horses_v1',
    tables: ['horses'],
    sig: HORSE_LIST_COLUMNS,
    knownVersion: allHorsesCache ? allHorsesVersion : null,
    unknownMeansUnchanged: false,
    fetchFresh: async () => {
      const { data, error } = await fetchAllRows(supabaseClient.from('horses').select(HORSE_LIST_COLUMNS));
      return { value: data, error };
    },
  });
  if (res.error) {
    allHorsesCache = [];
    allHorsesVersion = null;
    return { error: res.error };
  }
  if (!res.unchanged) {
    allHorsesCache = res.value || [];
    allHorsesVersion = res.version;
  }
  return { error: null };
}

// Werte GELÖSCHTER Pferde, die in der Datenbank noch Nachkommen haben (Nutzerwunsch
// 2026-12-10): ihre Referenzkopie (foal_reference_data) bleibt beim Löschen erhalten, die
// Ansicht "ehemalige_eltern" (migration_052) liefert sie je Name. Damit bleiben für die
// Kinder Farbgenetik-Hinweise und die Bestes-Kind-Vergleiche mit dem Elternteil erhalten.
// Über den IndexedDB-Zwischenspeicher (nur winzige Prüfabfrage, solange sich nichts ändert).
// Fehlt die Ansicht (Migration noch nicht ausgeführt), läuft alles wie bisher.
const FORMER_PARENT_COLUMNS = 'id, name, gender, breed, coat_color, notes, colors, color_gene_overrides, exterior_descriptive, exterior_genetics, temperament, tournament_potential, owner, breeding_allowed, updated_at';
let formerParents = [];
let formerParentsVersion = null;
let formerParentsUnavailable = false;

async function loadFormerParents() {
  if (formerParentsUnavailable) return;
  try {
    const res = await loadWithCache({
      cacheKey: 'ehemalige_eltern_v1',
      tables: ['ehemalige_eltern'],
      sig: FORMER_PARENT_COLUMNS,
      knownVersion: formerParents.length ? formerParentsVersion : null,
      fetchFresh: async () => {
        const { data, error } = await fetchAllRows(supabaseClient.from('ehemalige_eltern').select(FORMER_PARENT_COLUMNS));
        return { value: data, error };
      },
    });
    if (res.error) { formerParentsUnavailable = true; return; }
    if (!res.unchanged) { formerParents = res.value || []; formerParentsVersion = res.version; }
  } catch {
    formerParentsUnavailable = true;
  }
}

// Name -> Pferd für Eltern-Nachschlagen: lebende Pferde zuerst, ehemalige Eltern (gelöschte
// Pferde mit Nachkommen) nur, wo kein lebendes Pferd mit diesem Namen existiert.
function buildParentIndex() {
  const index = new Map((allHorsesCache || []).map((h) => [h.name, h]));
  for (const f of formerParents) {
    if (!index.has(f.name)) index.set(f.name, { ...f, ehemalig: true });
  }
  return index;
}

// Baut den Farbgenetik-Eltern-Hinweis-Index aus dem bereits geladenen
// allHorsesCache (siehe dortiger Kommentar) - läuft IMMER, unabhängig von
// eigenen Dashboard-Kacheln, da Tabelle/Filter/Kacheln die
// Farbgenetik-Anzeige gleichermaßen brauchen. Kein eigener Netzwerk-Abruf
// mehr nötig, deshalb jetzt synchron.
function loadGeneIndex() {
  geneIndex = buildParentIndex();
}

// --- "Bestes Kind"-Abzeichen (Nutzerwunsch) ---
//
// Je Elternteil und je Wert (GP/Ext/Ext%/Int) EINZELN ausgewertet: das
// Symbol dieses einen Werts erscheint nur bei dem/den gleichgeschlechtigen
// Geschwistern, der/die bei GENAU DIESEM Wert am besten unter den
// Geschwistern abschneidet - nicht zwangsläufig bei allen 4 Werten
// dasselbe Pferd (z.B. kann ein Bruder das beste GP haben, ein anderer
// das beste Ext%). Farbe zeigt, ob dieser Bestwert besser/gleich/
// schlechter als der jeweils gleichgeschlechtige Elternteil ist: Söhne
// werden mit dem Vater verglichen, Töchter mit der Mutter. Läuft komplett
// über den Gesamtbestand (nicht nur die eigenen/gefilterten Pferde), da
// Eltern und Geschwister unterschiedlichen Konten gehören können.
//
// "Männlicher Nachkomme" = Hengst/Hengstfohlen/Wallach, "weiblicher
// Nachkomme" = Stute/Stutfohlen (jeweils jedes Alter, Nutzervorgabe) -
// ursprünglich nur auf "Hengstfohlen" beschränkt, aber dieser
// Geschlecht-Wert kommt beim automatischen Auslesen praktisch nie vor
// (das Spiel zeigt ihn offenbar nur in einem sehr kurzen Zeitfenster),
// wodurch die Funktion mit den echten Bestandsdaten nie ausgelöst hätte.
//
// Nutzerwunsch 2026-11-28: nur Pferde DERSELBEN RASSE werden verglichen -
// die Geschwister eines Elternteils werden je Rasse getrennt ausgewertet
// (bester APH-Sohn und bester Rasselos-Sohn bekommen je ihren Stern).
// "Entthront"/"Krone" zählen ebenso nur Söhne derselben Rasse wie der Hengst.
//
// Komplett abschaltbar über die Einstellungen (siehe
// migration_036_best_child_badges_toggle.sql, bestChildBadgesEnabled) -
// läuft dann weder die Berechnung noch wird Spalte/Filter angezeigt.

// Rasse für den Vergleich (leer = Rasselos, Kürzel wie "APH" normalisiert).
function bestChildBreedKey(h) {
  return normalizeBreed(h.breed) || 'Rasselos';
}

// Dieselbe Richtung wie beim Ø-Vergleich (siehe overallCmpClass): GP/Ext%
// sind besser, je höher, Ext/Int besser, je niedriger. Je Wert ein eigenes,
// per CSS einfärbbares Symbol (bewusst schlichte geometrische Zeichen statt
// Emoji - Emoji behalten meist ihre eigene feste Farbe, unabhängig von
// color), damit sich auf einen Blick sowohl der Wert (Symbol) als auch
// besser/gleich/schlechter (Farbe) ablesen lässt - alle 4 zusammen in
// einer einzigen Spalte (siehe rowHtml).
// Dasselbe Symbol (★) für alle 4 Werte (Nutzerwunsch) - steht direkt in
// der jeweiligen Wert-Spalte hinter der Zahl (siehe rowHtml), statt wie
// vorher gesammelt mit 4 verschiedenen Symbolen in einer eigenen Spalte.
const BEST_CHILD_METRICS = [
  { key: 'gp', lowerIsBetter: false, symbol: '★', label: 'GP' },
  { key: 'extAvg', lowerIsBetter: true, symbol: '★', label: 'Ext' },
  { key: 'extPercent', lowerIsBetter: false, symbol: '★', label: 'Ext%' },
  { key: 'intAvg', lowerIsBetter: true, symbol: '★', label: 'Int' },
];

// Formatiert einen einzelnen Leistungswert für die Symbol-Tooltips (siehe
// rowHtml) - dieselbe Darstellung wie in den GP/Ext/Ext%/Int-Spalten.
function formatBestChildValue(key, value) {
  if (value == null) return '?';
  if (key === 'gp') return String(value);
  if (key === 'extPercent') return value + '%';
  return value.toFixed(2);
}

// Wie computeDerived, aber nur die 4 Leistungswerte - ohne die (hier nicht
// gebrauchte) Farbgenetik-Ableitung, damit dieser Massen-Vergleich nicht
// unnötig oft geneIndex/die Eltern-Suche anstößt.
function quickPerfStats(h) {
  const gpRaw = h.tournament_potential?.['Gesamtpotenzial'];
  return {
    gp: gpRaw != null && gpRaw !== '' ? Number(gpRaw) : null,
    extAvg: averageScore(h.exterior_descriptive, scoreExteriorTerm),
    // Kein .overall.percent: allHorsesCache liefert hier nur noch das
    // bereits auf .overall zugeschnittene Objekt direkt, siehe
    // HORSE_LIST_COLUMNS.
    extPercent: h.exterior_genetics?.percent ?? null,
    intAvg: averageScore(h.temperament, scoreTemperamentTerm),
  };
}

// Ermittelt für eine Gruppe gleichgeschlechtiger Geschwister (Söhne EINES
// Vaters ODER Töchter EINER Mutter) je Wert einzeln, wer unter den
// Geschwistern am besten abschneidet, vergleicht diesen Bestwert mit dem
// Elternteil und trägt das Ergebnis in "badges" ein - bei echtem
// Gleichstand bekommen alle mit dem Bestwert das Symbol (nicht nur
// eines), verschiedene Werte können so bei verschiedenen Geschwistern
// landen. childLabel/parentLabel ("Sohn"/"Vater" bzw. "Tochter"/"Mutter")
// stehen später im Tooltip (siehe rowHtml).
function assignBestChildBadges(children, parentStats, badges, childLabel, parentLabel) {
  for (const metric of BEST_CHILD_METRICS) {
    const values = children.map((c) => c.stats[metric.key]).filter((v) => v != null);
    if (!values.length) continue; // keins der Geschwister hat überhaupt einen Wert -> kein Sieger ermittelbar
    const bestValue = metric.lowerIsBetter ? Math.min(...values) : Math.max(...values);
    // Elternwert unbekannt (Elternteil fehlt komplett in der DB, siehe
    // loadBestChildBadges, ODER Elternteil vorhanden, aber dieser eine
    // Wert nicht erfasst) - der/die beste(n) Geschwister wird trotzdem
    // ermittelt und bekommt das Symbol, nur eben ohne Farbaussage
    // besser/gleich/schlechter (siehe .best-child-unknown in style.css,
    // Nutzerwunsch: hellblau statt gar kein Symbol).
    const pv = parentStats[metric.key];
    let state;
    if (pv == null) {
      state = 'unknown';
    } else {
      const childBetter = metric.lowerIsBetter ? bestValue < pv : bestValue > pv;
      const parentBetter = metric.lowerIsBetter ? pv < bestValue : pv > bestValue;
      state = childBetter ? 'better' : (parentBetter ? 'worse' : 'equal');
    }
    for (const c of children) {
      if (c.stats[metric.key] !== bestValue) continue;
      const list = badges.get(c.id) || [];
      list.push({ ...metric, state, childValue: bestValue, parentValue: pv ?? null, childLabel, parentLabel });
      badges.set(c.id, list);
    }
  }
}

// Einmaliger, ungefilterter Voll-Abruf über den Gesamtbestand (siehe
// geneIndex oben) - nur die für die Leistungswerte und den Stammbaum
// nötigen Spalten. Wird in init() nur aufgerufen, wenn die Funktion in
// den Einstellungen nicht abgeschaltet ist (siehe bestChildBadgesEnabled).
function loadBestChildBadges() {
  // Liest aus dem bereits geladenen allHorsesCache (siehe dortiger
  // Kommentar zur Konsolidierung) statt einem eigenen Netzwerk-Abruf -
  // HORSE_LIST_COLUMNS deckt alle hier benötigten Felder bereits ab.
  const data = allHorsesCache;
  if (!data) {
    bestChildBadges = new Map();
    stallionBadges = new Map();
    return;
  }
  // Eltern auch dann, wenn sie selbst gelöscht sind (Werte aus der Referenzkopie, siehe loadFormerParents)
  const byName = buildParentIndex();
  const sonsByFather = new Map();
  const daughtersByMother = new Map();
  for (const h of data) {
    // Vater-/Mutter-Name kommen direkt aus den bereits auf die ersten
    // zwei Stammbaum-Einträge zugeschnittenen Spalten (siehe
    // HORSE_LIST_COLUMNS) statt aus der vollen pedigree-Spalte.
    const group = genderGroup(h.gender);
    if (group === 'male') {
      const fatherName = h.pedigree_father?.name;
      if (!fatherName) continue;
      const list = sonsByFather.get(fatherName) || [];
      list.push({ id: h.id, stats: quickPerfStats(h), breed: bestChildBreedKey(h) });
      sonsByFather.set(fatherName, list);
    } else if (group === 'female') {
      const motherName = h.pedigree_mother?.name;
      if (!motherName) continue;
      const list = daughtersByMother.get(motherName) || [];
      list.push({ id: h.id, stats: quickPerfStats(h), breed: bestChildBreedKey(h) });
      daughtersByMother.set(motherName, list);
    }
  }
  // Leere Stats (alle Werte null), falls der Elternteil selbst nicht in
  // der Datenbank steht - assignBestChildBadges ermittelt den/die besten
  // Geschwister dann trotzdem, nur ohne Farbaussage (state "unknown",
  // siehe dort). Vorher wurde die ganze Gruppe hier übersprungen, wodurch
  // ohne erfassten Elternteil GAR KEIN Symbol erschien, obwohl sich die
  // Geschwister untereinander sehr wohl vergleichen lassen.
  // Je Elternteil UND Rasse eine eigene Geschwistergruppe (nur gleiche Rasse wird verglichen).
  const byBreed = (children) => {
    const groups = new Map();
    for (const c of children) {
      if (!groups.has(c.breed)) groups.set(c.breed, []);
      groups.get(c.breed).push(c);
    }
    return groups.values();
  };
  const badges = new Map();
  for (const [fatherName, sons] of sonsByFather) {
    const father = byName.get(fatherName);
    const fatherStats = father ? quickPerfStats(father) : {};
    for (const group of byBreed(sons)) assignBestChildBadges(group, fatherStats, badges, 'Sohn', 'Vater');
  }
  for (const [motherName, daughters] of daughtersByMother) {
    const mother = byName.get(motherName);
    const motherStats = mother ? quickPerfStats(mother) : {};
    for (const group of byBreed(daughters)) assignBestChildBadges(group, motherStats, badges, 'Tochter', 'Mutter');
  }
  bestChildBadges = badges;

  // Hengst-Abzeichen (Nutzerwunsch, siehe stallionBadgeState in parser.js und rowHtml) - nutzt
  // dieselbe sonsByFather-Gruppierung wie oben, deshalb hier im selben Durchlauf statt einer
  // weiteren eigenen Abfrage. "Überall besser" setzt alle 4 Werte bei Vater UND Sohn voraus.
  const stallions = new Map();
  for (const h of data) {
    if (h.gender !== 'Hengst') continue;
    const fatherStats = quickPerfStats(h);
    const state = stallionBadgeState({
      breed: bestChildBreedKey(h),
      breedingAllowed: h.breeding_allowed,
      sons: sonsByFather.get(h.name) || [],
      isBetter: (s) => isBetterInEveryMetric(s.stats, fatherStats),
    });
    if (state) stallions.set(h.id, state);
  }
  stallionBadges = stallions;
}

// Prüft, ob "a" bei ALLEN BEST_CHILD_METRICS-Werten besser als "b"
// abschneidet - verlangt bewusst, dass jeder der 4 Werte bei BEIDEN
// bekannt ist (fehlt einer, ist "überall besser" nicht verlässlich
// feststellbar, siehe loadBestChildBadges), anders als die
// Einzelwert-Sterne, wo fehlende Werte pro Wert einzeln übersprungen
// werden.
function isBetterInEveryMetric(a, b) {
  for (const { key, lowerIsBetter } of BEST_CHILD_METRICS) {
    if (a[key] == null || b[key] == null) return false;
    const better = lowerIsBetter ? a[key] < b[key] : a[key] > b[key];
    if (!better) return false;
  }
  return true;
}

// Direkte Eltern eines Pferds (erste zwei Stammbaum-Einträge, siehe
// fetchParentRecords in horseForm.js) aus dem geneIndex nachgeschlagen -
// ohne eigene Abfrage, da geneIndex bereits den kompletten Bestand enthält.
function parentRecordsForRow(row) {
  if (!geneIndex) return [];
  // Vater-/Mutter-Name direkt aus den zugeschnittenen Spalten (siehe
  // HORSE_LIST_COLUMNS) statt aus der vollen pedigree-Spalte.
  const parentNames = [row.pedigree_father?.name, row.pedigree_mother?.name].filter(Boolean);
  return parentNames.map((n) => geneIndex.get(n)).filter(Boolean);
}

// Wie presentGenesSummary, aber inklusive Eltern-Hinweisen (parentHints/
// parentMightHavePearl, siehe parser.js) - damit z.B. ein Fohlen eines
// flfl-Elternteils auch in der Übersichtstabelle/beim Filtern/bei den
// Dashboard-Kacheln (mindestens) als Flaxen-Träger gilt, nicht nur im
// Genetik-Tab des einzelnen Pferds (dort übernimmt das horseForm.js
// eigenständig, siehe fetchParentColorHints).
//
// Pro Render-/Filterdurchgang wird dieselbe Zeile bis zu 5x angefragt
// (computeDerived, hasPearlGene, hasPearlGeneDoubled, hasFlaxenGene,
// hasFlaxenGeneDoubled) - ein WeakMap-Cache je Zeilen-Objekt erspart die
// mehrfache Neuberechnung (inkl. Eltern-Suche). Da loadHorses() bei jeder
// neuen Abfrage frische Zeilen-Objekte liefert, veraltet der Cache nie:
// alte Einträge werden mit den alten Objekten einfach vom Garbage
// Collector entsorgt, ganz ohne manuelles Leeren.
const genesCache = new WeakMap();
function genesOfRow(row) {
  if (genesCache.has(row)) return genesCache.get(row);
  const parents = parentRecordsForRow(row);
  const hints = parents.length
    ? [...parentColorHints(parents), ...pintoParentHints(parents, row.coat_color, row.notes, row.name)]
    : [];
  const parentMightHavePearl = parents.length ? parentsMightHavePearl(parents) : false;
  const genes = presentGenesSummary(row.colors, row.coat_color, row.notes, row.name, hints, row.color_gene_overrides, parentMightHavePearl);
  genesCache.set(row, genes);
  return genes;
}

// Zeigt einen Hinweis über den Filtern, wenn bei den EIGENEN Pferden
// (Besitzer-Feld entspricht dem eingeloggten Benutzernamen) noch Daten
// fehlen (siehe missingDataLabels in parser.js) - z.B. weil beim Kopieren
// aus dem Spiel nicht die ganze Seite markiert wurde. Andere Nutzer*innen
// sehen diesen Hinweis nur für ihre eigenen Pferde, nicht für die anderer.
async function showMissingDataNotice(session) {
  const identity = session.user.email.split('@')[0];
  const { data, error } = await supabaseClient
    .from('horses')
    .select('id, name, birthdate, exterior_genetics, pedigree, tournament_potential, disciplines, breed, purebred_pct, breed_composition')
    .ilike('owner', identity);
  if (error || !data) return;

  const incomplete = data
    .map((h) => ({ id: h.id, name: h.name, missing: missingDataLabels(h) }))
    .filter((h) => h.missing.length);
  if (!incomplete.length) return;

  // Bearbeiten-Stift vor dem Namen (wie in der Uebersichtstabelle), damit
  // sich das betroffene Pferd direkt aus dem Hinweis heraus oeffnen laesst,
  // ohne erst in der Liste danach suchen zu muessen.
  const list = incomplete
    .map((h) => `<li><a class="btn secondary icon-btn" href="horse.html?id=${h.id}" title="Bearbeiten">✏️</a> ${escapeHtml(h.name)} - ${escapeHtml(h.missing.join(', '))}</li>`)
    .join('');
  const notice = document.querySelector('#missing-data-notice');
  notice.innerHTML = `<summary><strong>Hinweis:</strong> Es fehlen noch Daten bei ${incomplete.length} Pferd${incomplete.length === 1 ? '' : 'en'}</summary><p>Es fehlen noch folgende Daten:</p><ul>${list}</ul>`;
  notice.hidden = false;
}

// Hinweis für Besitzer*innen: bei welchen EIGENEN Pferden ist der gespeicherte
// Stammbaum vermutlich fehlerhaft (Name und Rasse eines Vorfahren vertauscht,
// Fehler aus einem älteren Einlese-Stand, siehe findPedigreeSuspects in
// parser.js - dieselbe Prüfung wie in der Verwaltung). Da der Rohtext bei diesen (älteren) Pferden
// nicht aufbewahrt wurde, hilft nur, die Spielseite des Pferdes erneut zu
// kopieren und einzufügen. Läuft rein auf dem bereits geladenen
// kompletten Bestand (allHorsesCache), kein zusätzlicher Abruf. Die
// Heuristik braucht den GANZEN Bestand (Rasse-Werte aller Pferde), zeigt
// hier aber nur die eigenen Pferde.
function showPedigreeErrorNotice(session) {
  const identity = session.user.email.split('@')[0].toLowerCase();
  // Die Uebersichtsliste laedt aus Egress-Gruenden nur Vater und Mutter
  // (pedigree_father/pedigree_mother = Vorfahren 0 und 1), nicht den ganzen
  // Stammbaum. Das genuegt hier: ein verrutschter Stammbaum betrifft ALLE
  // Eintraege ab der verrutschten Stelle, also immer auch Vater UND Mutter
  // (Mindestanzahl 2 Treffer, siehe PEDIGREE_AUDIT_MIN_HITS).
  const probes = (allHorsesCache || []).map((h) => ({
    ...h,
    pedigree: { ancestors: [h.pedigree_father, h.pedigree_mother].filter(Boolean) },
  }));
  const { suspects } = findPedigreeSuspects(probes);
  const own = suspects
    .filter((s) => (s.horse.owner || '').toLowerCase() === identity)
    .map((s) => ({ ...s.horse, _why: s.details.map((d) => `${d.name} (Rasse-Feld: ${d.breed || '–'})`).join('; ') }))
    .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'de'));
  if (!own.length) return;

  const list = own.map((h) => {
    const gameLink = h.external_id
      ? ` <a href="https://www.morning-dust-ranch.de/index2.php?site=pferd&id=${encodeURIComponent(h.external_id)}" target="_blank" rel="noopener" title="Zum Pferd im Spiel">🔗 Spiel</a>`
      : '';
    return `<li title="${escapeHtml('Verdächtig: ' + h._why)}"><a class="btn secondary icon-btn" href="horse.html?id=${h.id}" title="Bearbeiten">✏️</a> ${escapeHtml(h.name || '(ohne Name)')}${gameLink}</li>`;
  }).join('');
  const notice = document.querySelector('#pedigree-error-notice');
  notice.innerHTML = `<summary><strong>Hinweis:</strong> Bei ${own.length} Pferd${own.length === 1 ? '' : 'en'} ist der Stammbaum vermutlich fehlerhaft</summary>
    <p>Bei den folgenden Pferden sind im gespeicherten Stammbaum vermutlich Name und Rasse eines Vorfahren vertauscht (Fehler aus einem älteren Einlese-Stand). Bitte die Seite des Pferdes im Spiel <strong>nochmal neu kopieren</strong> und im Bearbeiten-Formular unter „Automatisch auslesen“ <strong>einfügen und speichern</strong>:</p>
    <ul>${list}</ul>`;
  notice.hidden = false;
}

// Drei Alters-Hinweise (Geburtsdatum -> Spieljahre/-monate, siehe
// gameAgeYearsMonths in parser.js), wie showMissingDataNotice nur für
// die eigenen Pferde:
// - Fohlen, die genau 6 Spielmonate alt sind (noch im 1. Spieljahr) -
//   Erinnerung, dass sie einen Stall brauchen, verschwindet von selbst
//   wieder mit 7 Monaten.
// - Pferde, die genau 3 Spieljahre alt sind (ihr viertes Spieljahr läuft
//   gerade) - im Spiel ändert sich das Pferdebild meist mit 3 Jahren,
//   der Hinweis verschwindet von selbst wieder, sobald das Pferd 4 wird.
// - Pferde ab 25 Spieljahren - bekommen automatisch das Schlagwort
//   "GBH" zugewiesen, falls noch nicht vorhanden, und werden hier als
//   Bestätigung aufgelistet.
async function checkAgeNotices(session) {
  const identity = session.user.email.split('@')[0];
  const { data, error } = await supabaseClient
    .from('horses')
    .select('id, name, birthdate, tags, created_at, updated_at, external_id, foal_stall_confirmed')
    .ilike('owner', identity);
  if (error || !data) return;

  const withAge = data
    .map((h) => ({ ...h, age: gameAgeYearsMonths(h.birthdate) }))
    .filter((h) => h.age != null);

  // "Erledigt" (siehe onConfirmFoalStall) blendet ein einzelnes Fohlen
  // sofort aus, ohne auf das natürliche Verschwinden mit 7 Monaten zu
  // warten müssen.
  const needsStall = withAge.filter((h) => h.age.years === 0 && h.age.months === 6 && !h.foal_stall_confirmed);
  renderAgeNoticeIfEnabled(
    'foalStall',
    '#foal-stall-notice',
    needsStall,
    `${needsStall.length} Fohlen ${needsStall.length === 1 ? 'ist' : 'sind'} 6 Monate alt`,
    '<p>Fohlen brauchen ab 6 Monaten einen eigenen Stall:</p>',
    onConfirmFoalStall,
  );

  renderAge2Notice(withAge);

  // "Ist 3 geworden" gilt technisch das ganze 4. Spieljahr (30 Tage) -
  // zwei Einschränkungen, damit der Hinweis nur bei tatsächlich neu
  // relevanten Fällen erscheint:
  // - das Formular erneut zu speichern (z.B. nach dem Bild-Update) gilt
  //   als "erledigt": bleibt das Pferd seitdem unangetastet (updated_at
  //   vor dem 3.-Geburtstag), wird der Hinweis gezeigt, sonst
  //   verschwindet er sofort statt erst nach Ablauf des ganzen
  //   Spieljahres.
  // - neu eingetragene Pferde, die schon bei der Ersteingabe älter als
  //   3 Jahre waren (created_at nach dem 3.-Geburtstag), bekommen den
  //   Hinweis gar nicht erst - die haben vermutlich schon ein aktuelles
  //   Bild, das "Bild ändert sich mit 3 Jahren" ist hier nicht relevant.
  const turningThree = withAge.filter((h) => {
    if (h.age.years !== 3) return false;
    const turnedThreeAt = new Date(h.birthdate).getTime() + 3 * REAL_DAYS_PER_GAME_YEAR * 86400000;
    const createdAt = h.created_at ? new Date(h.created_at).getTime() : 0;
    if (createdAt >= turnedThreeAt) return false;
    const savedAt = h.updated_at ? new Date(h.updated_at).getTime() : 0;
    return savedAt < turnedThreeAt;
  });
  renderAgeNoticeIfEnabled(
    'age3',
    '#age3-notice',
    turningThree,
    `${turningThree.length} Pferd${turningThree.length === 1 ? '' : 'e'} ${turningThree.length === 1 ? 'ist' : 'sind'} 3 Jahre alt geworden`,
    '<p>Im Spiel ändert sich das Pferdebild meist mit 3 Jahren - bitte prüfen und ggf. aktualisieren:</p>',
  );

  const over25 = withAge.filter((h) => h.age.years >= 25);
  for (const h of over25) {
    if (!(h.tags || []).some((t) => t.label === 'GBH')) {
      const merged = [...(h.tags || []), { label: 'GBH' }];
      const { error: updateError } = await supabaseClient.from('horses').update({ tags: merged }).eq('id', h.id);
      if (!updateError) h.tags = merged;
    }
  }
  renderAgeNoticeIfEnabled(
    'age25',
    '#age25-notice',
    over25,
    `${over25.length} Pferd${over25.length === 1 ? '' : 'e'} ab 25 Jahren - automatisch mit „GBH" markiert`,
    '<p>Pferde ab 25 Jahren gelten als zu alt für Zucht/Turnier und wurden deshalb automatisch mit dem Schlagwort „GBH" (Gnadenbrot) markiert:</p>',
  );
}

// Zeigt einen der 3 einzeln abschaltbaren Alters-Hinweise nur, wenn er
// nicht in den Einstellungen ausgeblendet wurde (siehe hiddenNotices) -
// die zugrunde liegende Automatik (z.B. GBH-Vergabe bei "Ab 25 Jahren")
// läuft unabhängig davon immer, betroffen ist nur die Anzeige.
function renderAgeNoticeIfEnabled(key, selector, horses, summaryText, introHtml, confirmable) {
  if (hiddenNotices.has(key)) {
    document.querySelector(selector).hidden = true;
    return;
  }
  renderAgeNotice(selector, horses, summaryText, introHtml, confirmable);
}

function renderAgeNotice(selector, horses, summaryText, introHtml, confirmable) {
  const notice = document.querySelector(selector);
  if (!horses.length) {
    notice.hidden = true;
    return;
  }
  const list = horses
    .map((h) => {
      const linkBtn = h.external_id
        ? `<a class="btn secondary icon-btn" href="https://www.morning-dust-ranch.de/index2.php?site=pferd&id=${encodeURIComponent(h.external_id)}" target="_blank" rel="noopener" title="Zum Pferd im Spiel">🔗</a>`
        : '';
      // "✓ Erledigt" gibt es nur beim Fohlenstall-Hinweis (confirmable,
      // siehe checkAgeNotices) - blendet dieses eine Pferd sofort aus,
      // z.B. wenn der Stall schon vergeben ist, ohne auf das natürliche
      // Verschwinden mit 7 Monaten warten zu müssen.
      const confirmBtn = confirmable
        ? `<button type="button" class="secondary small" data-confirm-notice="${h.id}">✓ Erledigt</button>`
        : '';
      return `<li><a class="btn secondary icon-btn" href="horse.html?id=${h.id}" title="Bearbeiten">✏️</a> ${escapeHtml(h.name)} ${linkBtn} ${confirmBtn}</li>`;
    })
    .join('');
  notice.innerHTML = `<summary><strong>Hinweis:</strong> ${summaryText}</summary>${introHtml}<ul>${list}</ul>`;
  notice.hidden = false;
  if (confirmable) {
    notice.querySelectorAll('[data-confirm-notice]').forEach((btn) => {
      btn.addEventListener('click', () => confirmable(btn.dataset.confirmNotice));
    });
  }
}

// Hinweis "2 Jahre alt" (Nutzerwunsch 2026-12-16): nur, wenn in den Einstellungen angeklickt
// (Standard: aus). Gespeichert wird das als Merker "showAge2" in user_settings.hidden_notices -
// anders als die übrigen Einträge dort (ausgeblendete Hinweise) ein Einschalt-Merker, so braucht
// es keine neue Datenbank-Spalte. "✓ Erledigt" merkt sich der Browser (je Konto); ohne Abhaken
// verschwindet ein Pferd mit dem 3. Geburtstag.
function age2DoneKey() {
  return `mdr_age2_done:${(currentIdentity || '').toLowerCase()}`;
}

function age2DoneIds() {
  try {
    const list = JSON.parse(localStorage.getItem(age2DoneKey()));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function renderAge2Notice(withAge) {
  const notice = document.querySelector('#age2-notice');
  if (!hiddenNotices.has('showAge2')) {
    notice.hidden = true;
    return;
  }
  const due = horsesAgedTwo(withAge, age2DoneIds());
  renderAgeNotice(
    '#age2-notice',
    due,
    `${due.length} Pferd${due.length === 1 ? ' ist' : 'e sind'} 2 Jahre alt`,
    '<p>Diese Pferde sind 2 Jahre alt (abhaken mit „✓ Erledigt"):</p>',
    (id) => {
      try {
        localStorage.setItem(age2DoneKey(), JSON.stringify([...new Set([...age2DoneIds(), id])]));
      } catch { /* ohne Speicher bleibt der Eintrag stehen */ }
      renderAge2Notice(withAge);
    },
  );
}

// Markiert ein einzelnes Fohlen als "Stall erledigt" (siehe
// migration_035_foal_stall_confirmed.sql) und lädt die Alters-Hinweise
// neu, damit es sofort aus der Liste verschwindet.
async function onConfirmFoalStall(id) {
  const { error } = await supabaseClient.from('horses').update({ foal_stall_confirmed: true }).eq('id', id);
  if (!error) await checkAgeNotices(currentSession);
}

// Vorgeschlagene Schlagwörter (Staging-Tabelle "tag_suggestions", siehe
// migration_023_tag_suggestions.sql) - z.B. vom MDR-Planer eingetragen.
// Wirken sich NICHT sofort auf horses.tags aus, sondern erscheinen hier
// zum manuellen Übernehmen oder Verwerfen. Nutzerwunsch: nur für das
// eigene Pferd sichtbar (horses.owner === currentIdentity, case-
// insensitiv wie bei onOnlyMyHorses), nicht für alle Konten - andere
// Vorschläge existieren zwar weiter in der Tabelle, werden hier aber
// ausgefiltert.
async function loadTagSuggestions() {
  const notice = document.querySelector('#tag-suggestions-notice');
  const { data, error } = await supabaseClient
    .from('tag_suggestions')
    .select('id, horse_id, label, note, source, horses(name, owner)')
    .order('created_at');
  const own = (data || []).filter((s) => (s.horses?.owner || '').toLowerCase() === currentIdentity.toLowerCase());
  if (error || !own.length) {
    notice.hidden = true;
    return;
  }

  const list = own.map((s) => {
    const horseName = s.horses?.name || '(unbekanntes Pferd)';
    const badgeText = s.note ? `${s.label}: ${s.note}` : s.label;
    const sourceText = s.source ? ` <span class="muted small">(aus ${escapeHtml(s.source)})</span>` : '';
    return `<li>
      <span class="horse-tag-badge" style="background:${tagColor(s.label)}">${escapeHtml(badgeText)}</span>
      für <a href="horse.html?id=${s.horse_id}">${escapeHtml(horseName)}</a>${sourceText}
      <button type="button" class="secondary icon-btn" data-accept-suggestion="${s.id}" title="Übernehmen">✓</button>
      <button type="button" class="secondary icon-btn" data-discard-suggestion="${s.id}" title="Verwerfen">✗</button>
    </li>`;
  }).join('');

  notice.innerHTML = `<summary><strong>Hinweis:</strong> ${own.length} vorgeschlagene${own.length === 1 ? 's' : ''} Schlagwort${own.length === 1 ? '' : 'e'} aus dem MDR-Planer</summary><ul>${list}</ul>`;
  notice.hidden = false;

  notice.querySelectorAll('[data-accept-suggestion]').forEach((btn) => {
    btn.addEventListener('click', () => onAcceptTagSuggestion(btn.dataset.acceptSuggestion));
  });
  notice.querySelectorAll('[data-discard-suggestion]').forEach((btn) => {
    btn.addEventListener('click', () => onDiscardTagSuggestion(btn.dataset.discardSuggestion));
  });
}

// Übernimmt einen Vorschlag ins eigentliche horses.tags (nach Label
// zusammengeführt - ein gleichlautendes bereits vorhandenes Schlagwort
// wird durch den Vorschlag samt seinem Zusatztext ersetzt, andere
// bleiben erhalten) und entfernt ihn danach aus der Staging-Tabelle.
async function onAcceptTagSuggestion(id) {
  const { data: suggestion, error: fetchError } = await supabaseClient
    .from('tag_suggestions')
    .select('horse_id, label, note')
    .eq('id', id)
    .single();
  if (fetchError || !suggestion) return;

  const { data: horse, error: horseError } = await supabaseClient
    .from('horses')
    .select('tags')
    .eq('id', suggestion.horse_id)
    .single();
  if (horseError || !horse) return;

  const newTag = suggestion.note ? { label: suggestion.label, note: suggestion.note } : { label: suggestion.label };
  const merged = new Map((horse.tags || []).map((t) => [t.label, t]));
  merged.set(newTag.label, newTag);

  const { error: updateError } = await supabaseClient
    .from('horses')
    .update({ tags: [...merged.values()] })
    .eq('id', suggestion.horse_id);
  if (updateError) {
    alert('Übernehmen fehlgeschlagen: ' + updateError.message);
    return;
  }
  await supabaseClient.from('tag_suggestions').delete().eq('id', id);
  await loadTagSuggestions();
  await loadHorses();
}

async function onDiscardTagSuggestion(id) {
  await supabaseClient.from('tag_suggestions').delete().eq('id', id);
  await loadTagSuggestions();
}

// Zeigt nach dem Anlegen/Aktualisieren eines Pferds (siehe horseForm.js)
// einmalig einen Banner mit dessen Namen. "Einmalig" heißt: sofort nach
// dem Anzeigen aus dem sessionStorage entfernt (ein erneutes Laden der
// Seite zeigt ihn also nicht nochmal), und zusätzlich bei der nächsten
// Interaktion (Filtern, Sortieren, Auswählen, Klick irgendwo) sofort
// ausgeblendet.
function showFlashBanner() {
  const raw = sessionStorage.getItem('mdr_flash');
  if (!raw) return;
  sessionStorage.removeItem('mdr_flash');

  let flash;
  try {
    flash = JSON.parse(raw);
  } catch {
    return;
  }
  const banner = document.querySelector('#flash-banner');
  const verb = flash.action === 'updated' ? 'aktualisiert' : 'neu angelegt';
  // Massenerfassung (siehe "Speichern & nächstes Pferd" in horseForm.js):
  // statt nur des zuletzt gespeicherten Pferds werden alle in dieser
  // Sitzung neu angelegten Pferde aufgelistet.
  let text = flash.bulkNames?.length
    ? `${flash.bulkNames.length} Pferde neu angelegt: ${flash.bulkNames.map((n) => `„${n}"`).join(', ')}.`
    : `„${flash.name}" wurde ${verb}.`;
  // Nur beim Aktualisieren sinnvoll (bei einer Neuanlage ist ohnehin
  // "alles neu") - zeigt, welche Felder sich durch diesen Speichervorgang
  // gegenüber dem vorherigen Stand tatsächlich geändert haben (siehe
  // computeChangedFields in horseForm.js).
  if (flash.action === 'updated' && flash.changedFields?.length) {
    text += ` Geändert: ${flash.changedFields.join(', ')}.`;
  }
  // Siehe autoUpdateParentCarriers in horseForm.js: automatische
  // Trägerschaft (Flaxen/Pearl) bei den Eltern, wenn dieses Pferd sichtbar
  // reinerbig für das jeweilige Merkmal ist.
  for (const entry of flash.carrierUpdatedParents || []) {
    text += ` Elternteil${entry.names.length > 1 ? 'e' : ''} automatisch als ${entry.trait}-Träger markiert: ${entry.names.join(', ')}.`;
  }
  for (const entry of flash.carrierWarningParents || []) {
    text += ` ⚠️ Widerspruch: ${entry.names.join(', ')} ${entry.names.length > 1 ? 'sind' : 'ist'} als "${entry.trait} nicht vorhanden" markiert, müsste laut diesem Fohlen aber Träger sein - bitte manuell prüfen.`;
  }
  // Siehe autoInheritFromParents in horseForm.js: Gegenrichtung - dieses
  // Pferd selbst automatisch als Träger markiert, weil ein Elternteil
  // sichtbar reinerbig für das jeweilige Merkmal ist.
  for (const entry of flash.ownCarrierInherited || []) {
    text += ` Automatisch als ${entry.trait}-Träger markiert (Elternteil „${entry.from}" ist ${entry.trait}).`;
  }
  for (const entry of flash.ownCarrierWarning || []) {
    text += ` ⚠️ Widerspruch: Dieses Pferd ist als "${entry.trait} nicht vorhanden" markiert, müsste laut Elternteil „${entry.from}" (${entry.trait}) aber Träger sein - bitte manuell prüfen.`;
  }
  banner.textContent = text;
  banner.hidden = false;

  const dismiss = () => { banner.hidden = true; };
  document.addEventListener('click', dismiss, { once: true });
  document.addEventListener('change', dismiss, { once: true });
  document.addEventListener('submit', dismiss, { once: true });
}

function populateFilterOptions() {
  // Liest aus dem bereits geladenen allHorsesCache (siehe Kommentar bei
  // loadAllHorsesCache) statt einem eigenen weiteren Vollabruf - deckt
  // dieselben Spalten (owner/gender/breed/genetic_diseases/colors)
  // bereits ab, kein separater Netzwerk-Request mehr nötig.
  const data = allHorsesCache;
  if (!data) return;

  // Besitzer je Name nur einmal, in der richtigen Schreibweise (siehe canonicalOwnerName)
  const ownerNames = knownOwnerNames(buildOwnerIndex(data.map((d) => d.owner)));
  fillSelect('#f-owner', ownerNames);
  // Für das Freitextfeld "Besitzer wechseln" (siehe wireBulkOwnerChange) -
  // schlägt bekannte Besitzernamen vor, erlaubt aber auch neue.
  const knownOwners = document.querySelector('#known-owners');
  if (knownOwners) {
    knownOwners.innerHTML = ownerNames
      .map((o) => `<option value="${escapeHtml(o)}"></option>`).join('');
  }
  fillSelect('#f-gender', [...new Set(data.map((d) => d.gender).filter(Boolean))].sort());
  // Kürzel wie "APH" werden zusätzlich auf den vollen Namen normalisiert
  // (siehe normalizeBreed), falls noch nicht normalisierte Altdaten
  // vorkommen. "Rasselos" gehört fest dazu, auch wenn keine Zeile den
  // Wert wörtlich trägt (siehe applyClientFilters: deckt zusätzlich
  // breed=null ab).
  const breeds = new Set(data.map((d) => normalizeBreed(d.breed)).filter(Boolean));
  breeds.add('American Paint Horse');
  breeds.add('Rasselos');
  // Ist in den persönlichen Einstellungen (einstellungen.html) eine
  // Rassen-Auswahl getroffen, zeigt der Filter selbst nur noch diese
  // Rassen als Option an (statt aller vorkommenden) - "Alle (auch
  // außerhalb meiner Auswahl)" bleibt als einzige Möglichkeit, Pferde
  // außerhalb der Auswahl zu sehen.
  const breedFilterOptions = preferredBreeds ? [...breeds].filter((b) => preferredBreeds.includes(b)) : [...breeds];
  fillSelect('#f-breed', breedFilterOptions.sort());

  // Vergleichsbasis-Auswahl für den Ø-Vergleich (siehe wireCompareAvg) -
  // eigene Selects, unabhängig von den obigen Übersichts-Filtern, da sie
  // festlegen, welche Pferde in die Durchschnittsberechnung einfließen,
  // nicht welche in der Tabelle angezeigt werden. Bewusst NICHT auf die
  // bevorzugten Rassen eingeschränkt, da sie hier eine bewusste
  // Vergleichsbasis festlegen, nicht die Standardanzeige.
  fillSelect('#cmp-breed', [...breeds].sort());
  fillSelect('#cmp-owner', [...new Set(data.map((d) => d.owner).filter(Boolean))].sort());
  fillSelect('#cmp-gender', [...new Set(data.map((d) => d.gender).filter(Boolean))].sort());

  const diseaseLabels = new Set();
  const locusLabels = new Set();
  for (const row of data) {
    for (const d of row.genetic_diseases || []) diseaseLabels.add(d.label);
    for (const c of row.colors || []) locusLabels.add(c.label);
  }
  populateCheckDropdown('f-ekh-drop', [...diseaseLabels].sort(), { noneOption: 'Keine', tristate: true });
  // "KIT" selbst wird nicht als Option angeboten, da es ein Sammel-Locus
  // für mehrere unabhängige Merkmale (Tobiano/Sabino/Roan/Dominant White)
  // ist - stattdessen einzeln als Sabino/Roan/Tobiano weiter unten.
  locusLabels.delete('KIT');
  // Pearl und Flaxen sind Sonderfälle: Pearl teilt sich den Cream-Locus
  // (ein "pl" im Rohwert zeigt es auch mischerbig/als Träger an, feiner
  // als die einfache Ja/Nein-Prüfung der generischen "Cream"-Option), und
  // Flaxen wird vom Spiel gar nicht als eigener Locus getestet, sondern
  // nur aus Fellfarbe/Notiz/Name abgeleitet (siehe hasPearlGene/
  // hasFlaxenGene) - daher als feste Zusatzoptionen statt aus den
  // vorhandenen "colors"-Labels abgeleitet.
  populateCheckDropdown('f-genetik-drop', [...locusLabels].sort(), {
    extra: [
      { value: '__pearl__', label: 'pl – Pearl (mind. 1x)' },
      { value: '__pearl_doubled__', label: 'plpl – Pearl (reinerbig)' },
      { value: '__flaxen__', label: 'fl – Flaxen (mind. 1x)' },
      { value: '__flaxen_doubled__', label: 'flfl – Flaxen (reinerbig)' },
      { value: '__kit_sb__', label: 'Sabino' },
      { value: '__kit_rn__', label: 'Roan' },
      { value: '__kit_to__', label: 'Tobiano' },
    ],
    tristate: true,
  });

  // Feste Liste statt aus vorhandenen Daten abgeleitet (siehe
  // HORSE_TAG_OPTIONS in parser.js) - alle Schlagwörter sollen als
  // Filteroption wählbar sein, auch wenn sie aktuell bei keinem Pferd
  // vergeben sind.
  populateCheckDropdown('f-tag-drop', HORSE_TAG_OPTIONS.map((t) => t.label), { noneOption: 'Kein Schlagwort', tristate: true });
}

function fillSelect(selector, values) {
  const sel = document.querySelector(selector);
  for (const v of values) {
    const opt = document.createElement('option');
    opt.value = v;
    opt.textContent = v;
    sel.appendChild(opt);
  }
}

function colorCodeOf(row) {
  return (row.colors || []).map((c) => c.value).join(' ');
}

// GP/Ext/Ext%/Int existieren nicht als eigene Spalten in der Datenbank,
// sondern werden aus den bereits geladenen JSON-Feldern berechnet - hier
// zentral, damit Anzeige (rowHtml) und Filterung (applyClientFilters)
// exakt dieselben Werte verwenden.
function computeDerived(h) {
  const gpRaw = h.tournament_potential?.['Gesamtpotenzial'];
  const genes = genesOfRow(h);
  return {
    colorCode: colorCodeOf(h),
    presentGenes: genes.map((g) => g.alleles).join(' '),
    gp: gpRaw != null && gpRaw !== '' ? Number(gpRaw) : null,
    extAvg: averageScore(h.exterior_descriptive, scoreExteriorTerm),
    // Kein .overall.percent: allHorsesCache liefert hier nur noch das
    // bereits auf .overall zugeschnittene Objekt direkt, siehe
    // HORSE_LIST_COLUMNS.
    extPercent: h.exterior_genetics?.percent ?? null,
    intAvg: averageScore(h.temperament, scoreTemperamentTerm),
  };
}

// --- Ø-Vergleich (Checkbox "Ø-Vergleich anzeigen") ---

function wireCompareAvg() {
  const toggle = document.querySelector('#compare-avg-toggle');
  const panel = document.querySelector('#compare-avg-panel');
  const toleranceToggle = document.querySelector('#compare-tolerance-toggle');
  const recompute = async () => {
    if (!toggle.checked) return;
    compareBaseline = await computeCompareBaseline();
    renderCompareAvgValues();
    renderFilteredTable();
  };
  toggle.addEventListener('change', async () => {
    panel.hidden = !toggle.checked;
    compareBaseline = toggle.checked ? await computeCompareBaseline() : null;
    renderCompareAvgValues();
    updateCompareHintBadge();
    renderFilteredTable();
  });
  ['#cmp-breed', '#cmp-zzl', '#cmp-owner', '#cmp-gender'].forEach((sel) => {
    document.querySelector(sel).addEventListener('change', async () => {
      updateCompareHintBadge();
      await recompute();
    });
  });
  updateCompareHintBadge();
  toleranceToggle.addEventListener('change', async () => {
    compareToleranceEnabled = toleranceToggle.checked;
    renderCompareAvgValues();
    renderFilteredTable();
  });
}

// Wie weit ein Wert schlechter als der Durchschnitt sein darf und trotzdem
// nicht als "richtig schlecht" (cmp-bad), sondern nur als "durch Toleranz
// akzeptabel" (cmp-tolerance) gilt - 0, wenn das Toleranz-Häkchen aus ist
// oder für den jeweiligen Wert keine Toleranz hinterlegt ist.
function effectiveTolerance(key) {
  return compareToleranceEnabled ? (compareTolerances[key] || 0) : 0;
}

// Zeigt die aus der aktuellen Vergleichsbasis berechneten Ø-Werte neben den
// Basis-Dropdowns an, inkl. der jeweils wirksamen Toleranz in Klammern
// (siehe effectiveTolerance) - nur informativ, ohne Einfluss auf die
// Berechnung selbst (die passiert weiterhin in cmpClass/overallCmpClass).
function renderCompareAvgValues() {
  const el = document.querySelector('#compare-avg-values');
  if (!compareBaseline) {
    el.hidden = true;
    el.textContent = '';
    return;
  }
  const part = (label, value, decimals, suffix, tolerance) => {
    if (value == null) return `${label} <b>–</b>`;
    const val = value.toFixed(decimals) + (suffix || '');
    const tolText = tolerance ? ` (±${tolerance.toFixed ? tolerance.toFixed(decimals) : tolerance}${suffix || ''})` : '';
    return `${label} <b>${val}${tolText}</b>`;
  };
  el.innerHTML = [
    part('Ø GP', compareBaseline.gp, 0, '', effectiveTolerance('gp')),
    part('Ø Ext', compareBaseline.ext, 2, '', effectiveTolerance('ext')),
    part('Ø Ext%', compareBaseline.extPercent, 0, '%', effectiveTolerance('extPercent')),
    part('Ø Int', compareBaseline.int, 2, '', effectiveTolerance('int')),
  ].join(' · ');
  el.hidden = false;
}

// "Nach oben"-Pfeil (siehe .scroll-top-btn in style.css) - je nach
// Bildschirmbreite scrollt entweder nur die Tabelle selbst (Desktop, "nur
// die Tabelle scrollt"-Layout weiter unten) oder die ganze Seite
// (Tablet/Handy) - deshalb auf beide möglichen Scroll-Quellen hören und
// bei Klick beide zurücksetzen (das jeweils nicht betroffene scrollTo ist
// dann einfach wirkungslos).
function wireScrollTop() {
  const btn = document.querySelector('#scroll-top-btn');
  const tableWrap = document.querySelector('.table-wrap');
  const threshold = 400;
  const updateVisibility = () => {
    const scrolled = window.scrollY > threshold || tableWrap.scrollTop > threshold;
    btn.hidden = !scrolled;
  };
  window.addEventListener('scroll', updateVisibility);
  tableWrap.addEventListener('scroll', updateVisibility);
  btn.addEventListener('click', () => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    tableWrap.scrollTo({ top: 0, behavior: 'smooth' });
  });
}

// Durchschnitt von GP/Ext/Ext%/Int über die per Rasse/ZZL/Besitzer/
// Geschlecht eingeschränkte Vergleichsbasis (eigene Auswahl, unabhängig
// von den Übersichts-Filtern) - wie durchschnitt.js, aber nur die vier
// hier gebrauchten Werte statt der vollen Ergebnis-Tabelle.
async function computeCompareBaseline() {
  // exterior_genetics:exterior_genetics->overall statt der vollen Spalte -
  // unten wird nur .percent gelesen, nicht die 14-zeilige Genotyp-Tabelle
  // (siehe gleiche Begründung bei HORSE_LIST_COLUMNS, Egress-Audit 2026-10-04).
  let q = supabaseClient.from('horses').select('tournament_potential, exterior_descriptive, exterior_genetics:exterior_genetics->overall, temperament');
  const breed = document.querySelector('#cmp-breed').value;
  const zzl = document.querySelector('#cmp-zzl').value;
  const owner = document.querySelector('#cmp-owner').value;
  const gender = document.querySelector('#cmp-gender').value;
  if (breed === 'Rasselos') q = q.or('breed.eq.Rasselos,breed.is.null');
  else if (breed) q = q.eq('breed', breed);
  if (zzl === 'true') q = q.eq('breeding_allowed', true);
  else if (zzl === 'false') q = q.or('breeding_allowed.eq.false,breeding_allowed.is.null');
  if (owner) q = q.eq('owner', owner);
  if (gender) q = q.eq('gender', gender);

  // fetchAllRows statt eines einzelnen .select() - bei breiter/leerer
  // Vergleichsbasis (z.B. "Alle") sonst ein auf den ersten 1000 Zeilen
  // verfälschter Ø-Wert.
  const { data, error } = await fetchAllRows(q);
  if (error || !data || !data.length) return null;

  const avg = (values) => {
    const nums = values.filter((v) => v != null && !Number.isNaN(v));
    return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null;
  };
  return {
    gp: avg(data.map((h) => {
      const raw = h.tournament_potential?.['Gesamtpotenzial'];
      return raw != null && raw !== '' ? Number(raw) : null;
    })),
    ext: avg(data.map((h) => averageScore(h.exterior_descriptive, scoreExteriorTerm))),
    extPercent: avg(data.map((h) => h.exterior_genetics?.percent ?? null)),
    int: avg(data.map((h) => averageScore(h.temperament, scoreTemperamentTerm))),
  };
}

// Klasse für eine einzelne Werte-Zelle (GP/Ext/Ext%/Int) - grün, wenn der
// Wert im Vergleich zur Basis "besser" ist, rot wenn "schlechter". Bei GP
// und Ext% ist ein höherer Wert besser; bei Ext und Int ist es dagegen ein
// NIEDRIGERER Wert (Skala 1=exzellent...4/5=schlecht, siehe
// scoreExteriorTerm/scoreTemperamentTerm) - daher "lowerIsBetter" je
// Aufruf mitgeben. Nichts bei fehlendem Wert auf einer der beiden Seiten.
// "tolerance" (siehe compareTolerances/Einstellungen, effectiveTolerance)
// verschiebt nur die "schlechter"-Schwelle, nicht die "besser"-Schwelle:
// ein Wert, der bis zu "tolerance" schlechter als der Durchschnitt ist,
// gilt dann als "durch Toleranz akzeptabel" (eigener Grünton, cmp-tolerance)
// statt rot - für eine großzügigere Auswahl in der Übersicht, ohne die
// Definition von "besser" (cmp-good) zu verwässern. Ist der Wert weiter als
// "tolerance" schlechter, bleibt es bei rot (cmp-bad).
function cmpClass(value, baseline, lowerIsBetter, tolerance = 0) {
  if (!compareBaseline || value == null || baseline == null) return '';
  const better = lowerIsBetter ? value < baseline : value > baseline;
  if (better) return 'cmp-good';
  const worse = lowerIsBetter ? value > baseline : value < baseline;
  if (!worse) return '';
  const beyondTolerance = lowerIsBetter ? value > baseline + tolerance : value < baseline - tolerance;
  return beyondTolerance ? 'cmp-bad' : 'cmp-tolerance';
}

// Klasse für die Name-Zelle - ab 2 von 4 Werten in derselben Kategorie
// wird die Zelle in deren Farbe eingefärbt (rot ab 2 "schlechter", blau/
// Toleranzfarbe ab 2 "toleriert", grün ab 2 "besser"), Priorität rot vor
// blau vor grün bei mehrdeutigen Fällen (z.B. 2 rot + 2 grün -> rot,
// als deutlicherer Hinweis statt gar keiner Farbe). Nutzerwunsch: "rot ab
// 2 rot, blau ab 2 blau, grün ab 2 grün" statt der vorherigen echten
// Mehrheitsregel (>50%), bei der ein 2-2-Gleichstand ungefärbt blieb.
function overallCmpClass(d) {
  if (!compareBaseline) return '';
  const pairs = [
    [d.gp, compareBaseline.gp, false, effectiveTolerance('gp')],
    [d.extAvg, compareBaseline.ext, true, effectiveTolerance('ext')],
    [d.extPercent, compareBaseline.extPercent, false, effectiveTolerance('extPercent')],
    [d.intAvg, compareBaseline.int, true, effectiveTolerance('int')],
  ].filter(([v, b]) => v != null && b != null);
  if (!pairs.length) return '';
  const classes = pairs.map(([v, b, lowerIsBetter, tolerance]) => cmpClass(v, b, lowerIsBetter, tolerance));
  const good = classes.filter((c) => c === 'cmp-good').length;
  const bad = classes.filter((c) => c === 'cmp-bad').length;
  const tolerated = classes.filter((c) => c === 'cmp-tolerance').length;
  if (bad >= 2) return 'cmp-bad';
  if (tolerated >= 2) return 'cmp-tolerance';
  if (good >= 2) return 'cmp-good';
  return '';
}

// Pearl liegt auf demselben Locus wie Cream (siehe parser.js) - ein
// getesteter Rohwert wie "Crpl" (Cream+Pearl-Trägerin) oder "plpl"
// (reinerbig Pearl) soll hier also schon bei einem bloßen "pl"-Vorkommen
// zählen, unabhängig von Groß-/Kleinschreibung und auch mischerbig -
// anders als LOCUS_DOMINANT_CHECK.Cream, das nur die sichtbare Ausprägung
// prüft. Ist Cream nicht getestet, zählt zusätzlich eine aus Fellfarbe/
// Notiz/Name abgeleitete Pearl-Vermutung (presentGenesSummary).
function hasPearlGene(row) {
  const entry = (row.colors || []).find((c) => c.label === 'Cream');
  if (entry && !isUntestedLocusValue(entry.value) && /pl/i.test(entry.value)) return true;
  const genes = genesOfRow(row);
  return genes.some((g) => g.locus === 'Cream' && /pl/i.test(g.alleles));
}

// Wie hasPearlGene, aber nur reinerbig ("plpl") statt schon bei einer
// einzelnen Kopie - für die separate "plpl"-Filteroption.
function hasPearlGeneDoubled(row) {
  const entry = (row.colors || []).find((c) => c.label === 'Cream');
  if (entry && !isUntestedLocusValue(entry.value) && /^plpl$/i.test(entry.value)) return true;
  const genes = genesOfRow(row);
  return genes.some((g) => g.locus === 'Cream' && /^plpl$/i.test(g.alleles));
}

// Flaxen wird vom Spiel nicht als eigener Locus getestet (siehe
// parser.js) - daher ausschließlich aus Fellfarbe/Notiz/Name ableitbar,
// sowohl als Träger (fl) als auch reinerbig (flfl).
function hasFlaxenGene(row) {
  const genes = genesOfRow(row);
  return genes.some((g) => g.locus === 'Flaxen');
}

// Wie hasFlaxenGene, aber nur reinerbig ("flfl") - für die separate
// "flfl"-Filteroption.
function hasFlaxenGeneDoubled(row) {
  const genes = genesOfRow(row);
  return genes.some((g) => g.locus === 'Flaxen' && /^flfl$/i.test(g.alleles));
}

// KIT ist ein Sammel-Locus für mehrere unabhängige Merkmale (Tobiano/
// Sabino/Roan/Dominant White), die im Rohwert als aneinandergereihte
// Zwei-Buchstaben-Kürzel stehen (z.B. "RnTO" = Roan + Tobiano). Für die
// Filterung wird daher gezielt nach dem jeweiligen Kürzel gesucht statt
// nur pauschal "irgendetwas vorhanden" (KIT wird deshalb auch gar nicht
// als generische Genetik-Filteroption angeboten, siehe populateFilterOptions).
function hasKitTrait(row, code) {
  const entry = (row.colors || []).find((c) => c.label === 'KIT');
  if (!entry || isUntestedLocusValue(entry.value)) return false;
  return new RegExp(code, 'i').test(entry.value);
}

// Bugfix (29.08.2026): prüfte bisher NUR den rohen, tatsächlich
// getesteten Wert (row.colors) - ein nur aus Fellfarbe/Notiz/Name
// abgeleitetes, manuell bestätigtes oder von einem Elternteil vererbtes
// Merkmal (z.B. ein Hengst mit "Classic Champagne" im Namen, aber ohne
// getesteten Champagne-Rohwert) wurde beim Ausschließen dieses Merkmals
// trotzdem weiter angezeigt - obwohl genau dasselbe abgeleitete Merkmal
// in der Genetik-Spalte der Tabelle bereits sichtbar war. genesOfRow
// (siehe oben) bündelt getestet/manuell/abgeleitet/vererbt bereits
// einheitlich (mit korrekter Rangfolge: ein getesteter Rohwert sticht
// immer eine Ableitung) und wird deshalb jetzt auch hier verwendet,
// statt die Rohwert-Prüfung separat zu duplizieren.
function matchesGenetikLocus(row, locusName) {
  if (locusName === '__pearl__') return hasPearlGene(row);
  if (locusName === '__pearl_doubled__') return hasPearlGeneDoubled(row);
  if (locusName === '__flaxen__') return hasFlaxenGene(row);
  if (locusName === '__flaxen_doubled__') return hasFlaxenGeneDoubled(row);
  if (locusName === '__kit_sb__') return hasKitTrait(row, 'sb');
  if (locusName === '__kit_rn__') return hasKitTrait(row, 'rn');
  if (locusName === '__kit_to__') return hasKitTrait(row, 'to');
  return genesOfRow(row).some((g) => g.locus === locusName);
}

// Mehrere eingeschlossene Gene gelten als UND (z.B. Champagne UND Dun) - die
// beiden Varianten DESSELBEN Gens (pl/plpl, fl/flfl) aber als ODER: "mind. 1x"
// enthaelt "reinerbig" als Teilmenge, per UND blieben bei "pl + plpl" sonst nur
// die reinerbigen Pferde uebrig (Nutzerreport 2026-10-30).
const GENETIK_VARIANT_GROUPS = {
  __pearl__: 'pearl', __pearl_doubled__: 'pearl',
  __flaxen__: 'flaxen', __flaxen_doubled__: 'flaxen',
};

function matchesGenetikIncludes(row, includeLoci) {
  const groups = new Map();
  for (const locus of includeLoci) {
    const key = GENETIK_VARIANT_GROUPS[locus] || locus;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(locus);
  }
  return [...groups.values()].every((loci) => loci.some((locus) => matchesGenetikLocus(row, locus)));
}

// Ein Erbkrankheiten-Locuswert gilt als unauffällig, wenn er (ohne die
// "/"-Trenner) ausschließlich aus großem "N" (normal) besteht - jede
// Abweichung bedeutet Träger/betroffen. Wichtig: das Risikoallel-Kürzel
// ist nicht immer klein geschrieben (z.B. "LF/NN" bei LFS, komplett groß)
// - ein reiner Kleinbuchstaben-Check (wie zuvor) übersieht solche Fälle.
function isDiseaseClear(value) {
  const cleaned = (value || '').replace(/\//g, '');
  return cleaned === '' || /^N+$/.test(cleaned);
}

// Zusätzlich zu tatsächlich getesteten (und auffälligen) Erbkrankheiten
// auch manuell als Träger/betroffen bestätigte, noch nicht getestete
// Krankheiten mit einbeziehen (siehe diseaseOverrideBadge in
// horseForm.js) - "frei"/unbekannt zählt dagegen nicht als betroffen.
function affectedDiseaseLabels(row) {
  // Manche Datensätze enthalten pro Krankheit auch dann eine Zeile, wenn
  // sie gar nicht getestet wurde (Rohwert wörtlich "Nicht getestet" statt
  // fehlender Zeile, siehe diseaseTableHtml in horseForm.js) - die zählen
  // hier weder als getestet noch als betroffen.
  const diseases = (row.genetic_diseases || []).filter((d) => !isUntestedLocusValue(d.value));
  const tested = diseases.filter((d) => !isDiseaseClear(d.value)).map((d) => d.label);
  const testedCodes = new Set(diseases.map((d) => d.label));
  const ov = row.disease_gene_overrides || {};
  const manual = Object.keys(ov).filter((code) => (ov[code] === 'het' || ov[code] === 'hom') && !testedCodes.has(code));
  return [...tested, ...manual];
}

function matchesEkh(row, codes) {
  return codes.some((code) => {
    if (code === '__none__') return row.disease_free === true;
    return affectedDiseaseLabels(row).includes(code);
  });
}

function compareValue(value, op, targetStr) {
  if (targetStr === '') return true;
  if (value === null || value === undefined || Number.isNaN(value)) return false;
  const target = Number(targetStr);
  return op === 'lt' ? value < target : value > target;
}

function applyClientFilters(rows) {
  // Name/Besitzer/Geschlecht/Rasse(exakt)/ZZL liefen bisher als
  // Server-Filter in buildQuery() (siehe dortige frühere Fassung) - jetzt
  // Teil der clientseitigen Filterung, da loadHorses() nur noch EINMAL
  // den kompletten, ungefilterten Bestand lädt (allHorsesCache) statt bei
  // jeder Filteränderung neu vom Server zu fragen (Egress). Semantik 1:1
  // wie zuvor per SQL (ilike/eq/or-is-null), nur clientseitig nachgebaut.
  const name = document.querySelector('#f-name').value.trim().toLowerCase();
  const owner = document.querySelector('#f-owner').value;
  const gender = document.querySelector('#f-gender').value;
  const zzl = document.querySelector('#f-zzl').value;
  const breed = document.querySelector('#f-breed').value;
  const genetikState = getCheckDropdownTristate('f-genetik-drop');
  const ekhState = getCheckDropdownTristate('f-ekh-drop');
  const tagState = getCheckDropdownTristate('f-tag-drop');
  const tagNote = document.querySelector('#f-tag-note').value.trim().toLowerCase();

  const gpOp = document.querySelector('#f-gp-op').value;
  const gpVal = document.querySelector('#f-gp-val').value;
  const extOp = document.querySelector('#f-ext-op').value;
  const extVal = document.querySelector('#f-ext-val').value;
  const extpctOp = document.querySelector('#f-extpct-op').value;
  const extpctVal = document.querySelector('#f-extpct-val').value;
  const intOp = document.querySelector('#f-int-op').value;
  const intVal = document.querySelector('#f-int-val').value;
  const favoritesOnly = document.querySelector('#f-favorites').checked;
  const bestChild = document.querySelector('#f-best-child')?.dataset.state || 'neutral';
  const stallionOutclassed = document.querySelector('#f-stallion-outclassed')?.dataset.state || 'neutral';
  const stallionCrown = document.querySelector('#f-stallion-crown')?.dataset.state || 'neutral';
  const stallionForeign = document.querySelector('#f-stallion-foreign')?.dataset.state || 'neutral';
  const ageMinStr = document.querySelector('#f-age-min').value;
  const ageMaxStr = document.querySelector('#f-age-max').value;
  const ageMin = ageMinStr === '' ? null : Number(ageMinStr);
  const ageMax = ageMaxStr === '' ? null : Number(ageMaxStr);

  return rows.filter((row) => {
    // Günstige Gleichheits-/Substring-Prüfungen zuerst, vor dem teureren
    // computeDerived() weiter unten (spart die Berechnung für Zeilen, die
    // ohnehin schon hier rausfallen).
    if (name && !(row.name || '').toLowerCase().includes(name)) return false;
    if (owner && (row.owner || '').toLowerCase() !== owner.toLowerCase()) return false;
    if (gender && row.gender !== gender) return false;
    if (zzl === 'true' && row.breeding_allowed !== true) return false;
    if (zzl === 'false' && row.breeding_allowed !== false && row.breeding_allowed != null) return false;
    // "Rasselos" deckt zusätzlich Pferde ohne jeglichen Rasse-Eintrag mit ab
    // (null) - beides bedeutet praktisch dasselbe ("keine Rasse bekannt").
    // "__unrestricted__" ("Alle (auch außerhalb meiner Auswahl)") und die
    // Standardauswahl "" (Alle) bekommen hier bewusst KEINE harte
    // Rasse-Einschränkung - die bevorzugten Rassen aus den Einstellungen
    // wirken stattdessen nur bei "" weiter unten als eigener, weicherer
    // Filter.
    if (breed === 'Rasselos') { if (row.breed !== 'Rasselos' && row.breed != null) return false; }
    else if (breed && breed !== '__unrestricted__') { if (row.breed !== breed) return false; }

    const d = computeDerived(row);

    if (favoritesOnly && !favoriteHorseIds.has(row.id)) return false;
    if (bestChild === 'include' && !bestChildBadges.has(row.id)) return false;
    if (bestChild === 'exclude' && bestChildBadges.has(row.id)) return false;
    if (stallionOutclassed === 'include' && stallionBadges.get(row.id)?.type !== 'outclassed') return false;
    if (stallionOutclassed === 'exclude' && stallionBadges.get(row.id)?.type === 'outclassed') return false;
    if (stallionCrown === 'include' && stallionBadges.get(row.id)?.type !== 'crown') return false;
    if (stallionCrown === 'exclude' && stallionBadges.get(row.id)?.type === 'crown') return false;
    if (stallionForeign === 'include' && !stallionBadges.get(row.id)?.foreign) return false;
    if (stallionForeign === 'exclude' && stallionBadges.get(row.id)?.foreign) return false;

    // Nur bei der Standardauswahl "Alle" (kein konkreter Rasse-Filter
    // gewählt) wirken die bevorzugten Rassen aus den Einstellungen -
    // "Alle (auch außerhalb meiner Auswahl)" (__unrestricted__) und eine
    // konkret gewählte Rasse überstimmen sie bewusst.
    if (breed === '' && preferredBreeds) {
      const rowBreed = normalizeBreed(row.breed) || 'Rasselos';
      if (!preferredBreeds.includes(rowBreed)) return false;
    }
    if (genetikState.include.length && !matchesGenetikIncludes(row, genetikState.include)) return false;
    if (genetikState.exclude.some((locus) => matchesGenetikLocus(row, locus))) return false;
    if (ekhState.include.length && !matchesEkh(row, ekhState.include)) return false;
    if (ekhState.exclude.some((code) => matchesEkh(row, [code]))) return false;
    // Wie beim EKH-Filter: "einer der angewählten Schlagwörter" (ODER),
    // nicht "alle gleichzeitig" (UND) - sonst ließe sich z.B. "Verkauf"
    // + "Reserviert" nicht kombiniert als "eins von beiden" filtern.
    // "Keine" (__none__) findet Pferde ganz ohne Schlagwort. Ausschlüsse
    // wirken dagegen einzeln (UND) - ein ausgeschlossenes Schlagwort darf
    // nie vorkommen, unabhängig von anderen Ausschlüssen.
    if (tagState.include.length && !matchesTags(row, tagState.include)) return false;
    if (tagState.exclude.some((label) => matchesTags(row, [label]))) return false;
    // Freitextsuche über die optionalen Zusatztexte der Schlagwörter (z.B.
    // "Reserviert: Bella_99" nach "Bella_99" durchsuchen) - unabhängig von
    // der An-/Ausschluss-Auswahl oben, findet ein Pferd sobald IRGENDEIN
    // Schlagwort eine passende Notiz trägt.
    if (tagNote && !(row.tags || []).some((t) => (t.note || '').toLowerCase().includes(tagNote))) return false;
    if (!compareValue(d.gp, gpOp, gpVal)) return false;
    if (!compareValue(d.extAvg, extOp, extVal)) return false;
    if (!compareValue(d.extPercent, extpctOp, extpctVal)) return false;
    if (!compareValue(d.intAvg, intOp, intVal)) return false;
    if (ageMin != null || ageMax != null) {
      const age = row.birthdate ? gameAgeYears(row.birthdate) : null;
      if (age == null) return false;
      if (ageMin != null && age < ageMin) return false;
      if (ageMax != null && age > ageMax) return false;
    }

    return true;
  });
}

function sortValue(row, field) {
  switch (field) {
    case 'name': return (row.name || '').toLowerCase();
    // Alphabetisch über die angezeigten Schlagwort-Texte (wie die anderen
    // Text-Spalten Rasse/Farbe/Geschlecht/Besitzer) - Pferde ganz ohne
    // Schlagwort landen wie üblich (null) unabhängig von der Richtung
    // immer am Ende (siehe applySort).
    case 'tags': return (row.tags && row.tags.length) ? row.tags.map((t) => t.label).join(', ').toLowerCase() : null;
    case 'gender': return (row.gender || '').toLowerCase();
    case 'breed': return (row.breed || '').toLowerCase();
    case 'coat_color': return (row.coat_color || '').toLowerCase();
    case 'owner': return (row.owner || '').toLowerCase();
    case 'gp': return computeDerived(row).gp;
    case 'ext': return computeDerived(row).extAvg;
    case 'extpct': return computeDerived(row).extPercent;
    case 'int': return computeDerived(row).intAvg;
    case 'hlpslp': {
      const n = Number(hlpSlpDisplay(row.hlp_slp));
      return Number.isNaN(n) ? null : n;
    }
    case 'zzl': return row.breeding_allowed == null ? null : (row.breeding_allowed ? 1 : 0);
    case 'birthdate': return row.birthdate || null;
    case 'updated_at': return row.updated_at || null;
    default: return null;
  }
}

// Fehlende Werte (null) landen unabhängig von der Richtung immer am Ende,
// damit A-Z/Z-A bzw. 1-x/x-1 nicht durch Lücken durcheinandergeraten.
function applySort(rows) {
  const { field, dir } = currentSort;
  const mult = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const va = sortValue(a, field);
    const vb = sortValue(b, field);
    if (va == null && vb == null) return 0;
    if (va == null) return 1;
    if (vb == null) return -1;
    if (typeof va === 'string') return va.localeCompare(vb, 'de') * mult;
    return (va - vb) * mult;
  });
}

// Rendert die Tabelle NUR aus allHorsesCache (kein Netzwerk-Zugriff) - für
// ALLES, was sich rein clientseitig auswirkt: Filteränderungen (Name/
// Besitzer/Geschlecht/Rasse/ZZL/Genetik/EKH/Schlagwort/Werte/Alter/
// Favoriten/Abzeichen - siehe applyClientFilters), Sortierung, Ø-Vergleich
// (compareBaseline/-Toleranz), und der abschließende Render-Schritt von
// loadHorses() selbst (siehe dortiger Aufruf). Bugfix (Egress, 2026-09-25):
// allHorsesCache ist seitdem die EINZIGE Quelle für den kompletten Bestand
// - vorher luden loadAllHorsesCache() (Abzeichen/Dashboard-Kacheln) UND
// loadHorses() (buildQuery(), eigene Server-Filter) bei praktisch jedem
// Seitenaufruf/jeder Interaktion unabhängig voneinander denselben breiten
// Bestand (HORSE_LIST_COLUMNS) komplett neu vom Server.
function renderFilteredTable() {
  const tbody = document.querySelector('#horse-table tbody');
  const countEl = document.querySelector('#result-count');

  const filtered = applySort(applyClientFilters(allHorsesCache));
  renderDashboardTiles(filtered);

  if (!filtered.length) {
    tbody.innerHTML = '<tr><td colspan="21">Keine Pferde gefunden.</td></tr>';
    countEl.textContent = '0 Pferde';
    lastRenderedRows = [];
    return;
  }

  countEl.textContent = `${filtered.length} Pferd${filtered.length === 1 ? '' : 'e'}`;
  lastRenderedRows = filtered;
  tbody.innerHTML = filtered.map(rowHtml).join('');
  tbody.querySelectorAll('[data-delete]').forEach((btn) => {
    btn.addEventListener('click', () => onDelete(btn.dataset.delete));
  });
  tbody.querySelectorAll('[data-select]').forEach((cb) => {
    cb.addEventListener('change', () => onRowSelect(cb.dataset.select, cb.checked));
  });
  document.querySelectorAll('#select-all, #select-all-mobile').forEach((box) => { box.checked = false; });
}

// Echter Server-Abruf (lädt allHorsesCache komplett neu) - nur noch nötig,
// wenn sich der Datenbestand selbst geändert hat (Speichern/Löschen/
// Bulk-Update). Reine Filter-/Sortier-/Ø-Vergleich-Änderungen rufen
// stattdessen direkt renderFilteredTable() auf (kein Netzwerk-Zugriff,
// siehe dortiger Kommentar).
async function loadHorses() {
  const tbody = document.querySelector('#horse-table tbody');
  const countEl = document.querySelector('#result-count');
  tbody.innerHTML = '<tr><td colspan="21">Lade…</td></tr>';
  selectedIds = new Set();
  updateBulkBar();

  const { error } = await loadAllHorsesCache();
  if (error) {
    tbody.innerHTML = `<tr><td colspan="21" class="error">Fehler beim Laden: ${escapeHtml(error.message)}</td></tr>`;
    countEl.textContent = '';
    return;
  }

  renderFilteredTable();
}

// "data-label" wird nur für die mobile Kartenansicht gebraucht (siehe
// style.css) - dort ersetzt CSS-generierter Inhalt (attr(data-label)) die
// sonst fehlenden Spaltenüberschriften, da <thead> dort ausgeblendet ist.
function rowHtml(h) {
  const d = computeDerived(h);
  const affected = affectedDiseaseLabels(h);
  const ekhText = affected.length ? affected.join(', ') : '-';

  // Name öffnet die reine Ansichtsseite (view.html) - Bearbeiten passiert
  // über den eigenen Stift-Button in der Aktionen-Spalte, der externe
  // Spiel-Link über den eigenen 🔗-Button (nur falls external_id gesetzt).
  // .name-cell selbst bleibt ein normales table-cell-Element (display:flex
  // DIREKT auf einem <td> nimmt es aus dem Tabellen-Zeilenlayout heraus -
  // es wuerde dann nicht mehr automatisch auf die Zeilenhoehe der
  // Geschwister-Zellen gestreckt, wodurch seine eigene Trennlinie
  // "hoeher" als der Rest der Zeile sass, siehe Nutzer-Feedback). Die
  // Flex-Anordnung sitzt deshalb auf einem inneren Span statt auf dem
  // <td> selbst.
  const nameCell = `<span class="name-cell-inner"><a href="view.html?id=${h.id}">${escapeHtml(h.name || '(ohne Name)')}</a></span>`;
  const nameTitle = h.name || '(ohne Name)';
  // Schlagwort-Badges (siehe HORSE_TAG_OPTIONS in parser.js) in einer
  // eigenen Spalte statt direkt neben dem Namen (Design-Vorschlag, siehe
  // MixD.dc.html).
  const tagTitle = (h.tags || []).map((t) => t.note ? `${t.label}: ${t.note}` : t.label).join(' – ');
  const linkCell = h.external_id
    ? `<a class="btn secondary icon-btn" href="https://www.morning-dust-ranch.de/index2.php?site=pferd&id=${encodeURIComponent(h.external_id)}" target="_blank" rel="noopener" title="Zum Pferd im Spiel">🔗</a>`
    : '';
  const imageCell = h.image_url
    ? `<a href="view.html?id=${h.id}"><img class="table-thumb" src="${escapeHtml(horseImageThumbUrl(h.image_url))}" alt="" loading="lazy" /></a>`
    : '';
  const nameCls = ['name-cell', overallCmpClass(d)].filter(Boolean).join(' ');
  const isFavorite = favoriteHorseIds.has(h.id);
  // "Bestes Kind"-Abzeichen (siehe loadBestChildBadges) - nur bei Pferden
  // gesetzt, die bei mindestens einem Wert unter ihren gleichgeschlechtigen
  // Geschwistern am besten abschneiden. Der ★ steht direkt in der
  // jeweiligen Wert-Spalte (GP/Ext/Ext%/Int) hinter der Zahl, gefärbt
  // danach, ob das Kind bei GENAU DIESEM Wert besser/gleich/schlechter als
  // der gleichgeschlechtige Elternteil (Sohn->Vater, Tochter->Mutter) ist
  // (bzw. hellblau, falls kein Vergleich möglich, siehe best-child-unknown
  // in style.css). Die vordere ★-Spalte zeigt nur noch einen einzelnen,
  // ungefärbten Stern als Sammel-Hinweis, wenn IRGENDEIN Wert einen Stern
  // hat - Nutzerwunsch, statt dort selbst 1-4 Symbole gesammelt zu zeigen.
  const bestChildStateLabels = { better: 'besser', equal: 'gleichauf', worse: 'schlechter' };
  const bestChildByKey = new Map((bestChildBadges.get(h.id) || []).map((m) => [m.key, m]));
  const bestChildStar = (key) => {
    const m = bestChildByKey.get(key);
    if (!m) return '';
    // "unknown" (siehe assignBestChildBadges): bestes Geschwister zwar
    // ermittelt, aber kein Vergleich möglich, weil der Elternteil (noch)
    // nicht in der Datenbank steht oder dort dieser eine Wert fehlt.
    const title = m.state === 'unknown'
      ? `${m.label}: ${m.childLabel} beste(r) unter den Geschwistern (Vergleich mit ${m.parentLabel} nicht möglich - fehlt in der Datenbank oder ohne diesen Wert)`
      : `${m.label}: ${m.childLabel} ${formatBestChildValue(m.key, m.childValue)} ${bestChildStateLabels[m.state]} als ${m.parentLabel} ${formatBestChildValue(m.key, m.parentValue)}`;
    return ` <span class="best-child-symbol best-child-${m.state}" title="${escapeHtml(title)}">${m.symbol}</span>`;
  };
  const bestChildSummaryStar = bestChildByKey.size ? '<span class="best-child-symbol" title="Bestes Kind bei mindestens einem Wert - siehe ★ hinter GP/Ext/Ext%/Int">★</span>' : '';
  // "Entthront"/"Krone" (siehe loadBestChildBadges) - eigene Symbole für
  // Hengste, unabhängig vom ★-Sammel-Hinweis oben, beide können
  // gleichzeitig auftreten (z.B. ein Hengst ist selbst "Bestes Kind" UND
  // wurde von einem eigenen Sohn übertroffen).
  const stallionBadge = stallionBadges.get(h.id);
  const STALLION_BADGE_HTML = {
    crown: '<span class="stallion-badge stallion-crown" title="Goldene Krone: hat ZZL, aber noch keinen männlichen Nachkommen derselben Rasse in der Datenbank">👑</span>',
    outclassed: '<span class="stallion-badge stallion-outclassed" title="Entthront: mindestens ein männlicher Nachkomme derselben Rasse ist bei GP/Ext/Ext%/Int ausnahmslos besser als dieser Hengst">🥈</span>',
    silver: '<span class="stallion-badge stallion-crown-foreign" title="Silberne Krone: hat männliche Nachkommen einer anderen Rasse (keiner davon ist überall besser)">👑</span>',
    bronze: '<span class="stallion-badge stallion-bronze" title="Ein männlicher Nachkomme einer anderen Rasse ist bei GP/Ext/Ext%/Int ausnahmslos besser als dieser Hengst">🥉</span>',
  };
  const stallionCell = stallionBadge
    ? (STALLION_BADGE_HTML[stallionBadge.type] || '') + (STALLION_BADGE_HTML[stallionBadge.foreign] || '')
    : '';
  const bestChildCell = bestChildSummaryStar + stallionCell;

  return `<tr>
    <td data-label="Auswählen"><input type="checkbox" data-select="${h.id}" /></td>
    <td data-label="Favorit"><button type="button" class="icon-btn favorite-btn${isFavorite ? ' is-favorite' : ''}" data-favorite="${h.id}" title="${isFavorite ? 'Favorit entfernen' : 'Als Favorit markieren'}">${isFavorite ? '♥' : '♡'}</button></td>
    <td data-label="Bild">${imageCell}</td>
    <td data-label="Link">${linkCell}</td>
    <td data-label="Bestes Kind">${bestChildCell}</td>
    <td data-label="Name" class="${nameCls}" title="${escapeHtml(nameTitle)}">${nameCell}</td>
    <td data-label="Schlagwörter" title="${escapeHtml(tagTitle)}">${tagsBadgesHtml(h.tags)}</td>
    <td data-label="Geschlecht">${escapeHtml(h.gender || '')}</td>
    <td data-label="Rasse" title="${escapeHtml(normalizeBreed(h.breed) || 'Rasselos')}">${escapeHtml(normalizeBreed(h.breed) || 'Rasselos')}</td>
    <td data-label="Farbe" title="${escapeHtml(h.coat_color || '')}">${escapeHtml(h.coat_color || '')}</td>
    <td data-label="Genetik" class="small genetik-cell" style="font-family: ui-monospace, monospace;" title="${escapeHtml(d.presentGenes)}">${escapeHtml(d.presentGenes)}</td>
    <td data-label="GP" class="${cmpClass(d.gp, compareBaseline?.gp, false, effectiveTolerance('gp'))}">${d.gp != null ? escapeHtml(String(d.gp)) : ''}${bestChildStar('gp')}</td>
    <td data-label="Ext" class="${cmpClass(d.extAvg, compareBaseline?.ext, true, effectiveTolerance('ext'))}">${d.extAvg != null ? d.extAvg.toFixed(2) : ''}${bestChildStar('extAvg')}</td>
    <td data-label="Ext%" class="${cmpClass(d.extPercent, compareBaseline?.extPercent, false, effectiveTolerance('extPercent'))}">${d.extPercent != null ? d.extPercent + '%' : ''}${bestChildStar('extPercent')}</td>
    <td data-label="Int" class="${cmpClass(d.intAvg, compareBaseline?.int, true, effectiveTolerance('int'))}">${d.intAvg != null ? d.intAvg.toFixed(2) : ''}${bestChildStar('intAvg')}</td>
    <td data-label="HLP/SLP">${escapeHtml(hlpSlpDisplay(h.hlp_slp))}</td>
    <td data-label="ZZL">${zzlDisplay(h.breeding_allowed)}</td>
    <td data-label="EKH">${escapeHtml(ekhText)}</td>
    <td data-label="Alter">${h.birthdate ? escapeHtml(formatAge(h.birthdate)) : ''}</td>
    <td data-label="Zuletzt bearbeitet">${h.updated_at ? escapeHtml(formatTimestamp(h.updated_at)) : ''}</td>
    <td data-label="Besitzer" title="${escapeHtml(h.owner || '')}">${escapeHtml(h.owner || '')}</td>
    <td data-label="Aktionen" class="actions-cell">
      <a class="btn secondary icon-btn" href="horse.html?id=${h.id}" title="Bearbeiten">✏️</a>
      <button class="danger icon-btn" data-delete="${h.id}" title="Löschen">✗</button>
    </td>
  </tr>`;
}

// Zeigt die HLP/SLP-Punktzahl, falls im Text eine Zahl steht (bestandene
// Prüfung), sonst "-" (z.B. bei "nicht bestanden"/"nicht absolviert").
function hlpSlpDisplay(text) {
  if (!text) return '-';
  const m = text.match(/\d+([.,]\d+)?/);
  return m ? m[0] : '-';
}

function zzlDisplay(breedingAllowed) {
  if (breedingAllowed === true) return 'Ja';
  if (breedingAllowed === false) return 'Nein';
  return '-';
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function onDelete(id) {
  const row = lastRenderedRows.find((r) => r.id === id);
  openDeleteModal(row ? [row] : [{ id, name: '(unbekannt)', owner: '' }]);
}

// --- Lösch-Bestätigung (Popup statt native confirm()) ---

function wireDeleteModal() {
  document.querySelector('#delete-modal-cancel').addEventListener('click', closeDeleteModal);
  document.querySelector('#delete-modal-confirm').addEventListener('click', confirmDelete);
  document.querySelector('#delete-modal').addEventListener('click', (e) => {
    if (e.target.id === 'delete-modal') closeDeleteModal();
  });
}

function openDeleteModal(rows, foreignCount = 0) {
  pendingDeleteIds = rows.map((r) => r.id);
  const list = document.querySelector('#delete-modal-list');
  list.innerHTML = rows.map((r) => {
    const owner = r.owner ? ` — Besitzer: ${escapeHtml(r.owner)}` : '';
    return `<li>${escapeHtml(r.name || '(ohne Name)')}${owner}</li>`;
  }).join('');
  const foreignNote = foreignCount
    ? ` (${foreignCount} fremde${foreignCount === 1 ? 's Pferd wird' : ' Pferde werden'} nicht gelöscht)`
    : '';
  document.querySelector('#delete-modal-count').textContent =
    (rows.length === 1 ? '1 Pferd wirklich unwiderruflich löschen?' : `${rows.length} Pferde wirklich unwiderruflich löschen?`) + foreignNote;
  document.querySelector('#delete-modal').hidden = false;
}

function closeDeleteModal() {
  document.querySelector('#delete-modal').hidden = true;
  pendingDeleteIds = [];
}

async function confirmDelete() {
  // Sicherheitsnetz: Nicht-Admins loeschen hier nie fremde Pferde, auch wenn die
  // Liste zwischenzeitlich anders aussieht.
  const ownerById = new Map((allHorsesCache || []).map((h) => [h.id, h.owner]));
  const ids = pendingDeleteIds.filter((id) => canDeleteHorse({ owner: ownerById.get(id) }));
  closeDeleteModal();
  if (!ids.length) return;
  const { error } = await deleteHorsesAndImages(ids);
  if (error) {
    alert('Löschen fehlgeschlagen: ' + error.message);
    return;
  }
  await loadHorses();
}

// ⓘ-Knopf, der einen daneben liegenden erklärenden Text ein-/ausblendet
// (siehe #best-child-info-btn/#stallion-info-btn in index.html).
function wireInfoToggleButton(btnId, textId) {
  const btn = document.querySelector(`#${btnId}`);
  const textEl = document.querySelector(`#${textId}`);
  btn.addEventListener('click', () => {
    textEl.hidden = !textEl.hidden;
    btn.setAttribute('aria-expanded', String(!textEl.hidden));
  });
}

// Ein einzelnes, freistehendes Dreifach-Element (siehe cycleTristateItem
// in parser.js) außerhalb eines .checkdrop-panel - Klick UND Enter/Leertaste
// schalten durch.
function wireStandaloneTristate(id) {
  const toggle = document.querySelector(`#${id}`);
  toggle.addEventListener('click', () => cycleTristateItem(toggle));
  toggle.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    cycleTristateItem(toggle);
    updateFilterHintBadge();
  });
}

function wireFilterForm() {
  document.querySelector('#filter-form').addEventListener('submit', (e) => {
    e.preventDefault();
    renderFilteredTable();
  });
  document.querySelector('#reset-filters').addEventListener('click', () => {
    document.querySelector('#filter-form').reset();
    resetCheckDropdown('f-ekh-drop');
    resetCheckDropdown('f-genetik-drop');
    resetCheckDropdown('f-tag-drop');
    // Keine nativen Formularfelder (siehe f-best-child/f-stallion-* oben) -
    // form.reset() fasst sie deshalb nicht an, müssen extra zurückgesetzt werden.
    document.querySelector('#f-best-child').dataset.state = 'neutral';
    document.querySelector('#f-stallion-outclassed').dataset.state = 'neutral';
    document.querySelector('#f-stallion-crown').dataset.state = 'neutral';
    document.querySelector('#f-stallion-foreign').dataset.state = 'neutral';
    updateFilterHintBadge();
    renderFilteredTable();
  });
  document.querySelector('#only-my-horses-btn').addEventListener('click', onOnlyMyHorses);
  // "ⓘ"-Knöpfe (Nutzerwunsch): Erklärung bleibt per title-Attribut auch
  // beim Hovern sichtbar, zusätzlich per Klick ein-/ausblendbar (z.B. auf
  // Touch-Geräten ohne Hover) - toggelt nur den sichtbaren Text, ändert
  // nichts am Filter selbst.
  wireInfoToggleButton('best-child-info-btn', 'best-child-info-text');
  wireInfoToggleButton('stallion-info-btn', 'stallion-info-text');
  // Einzelne Dreifach-Elemente (Nutzerwunsch: wie Genetik/EKH per Klick
  // durchschaltbar statt Dropdown-Auswahl) - nutzt dieselbe
  // .checkdrop-tristate-Optik/cycleTristateItem wie dort (siehe parser.js),
  // aber standalone statt in einem .checkdrop-panel, da es hier jeweils nur
  // den einen Umschalter gibt (keine Liste mehrerer Werte). Der generische
  // "#filter-form click"-Listener weiter unten aktualisiert den
  // Hinweis-Badge bereits automatisch (matcht ebenfalls .checkdrop-tristate).
  wireStandaloneTristate('f-best-child');
  wireStandaloneTristate('f-stallion-outclassed');
  wireStandaloneTristate('f-stallion-crown');
  wireStandaloneTristate('f-stallion-foreign');
  // "— N aktiv (Feld)"-Hinweis neben "🔍 Filter" (siehe MixD.dc.html) - auf
  // jede Eingabe/Auswahl im Formular reagieren, nicht erst beim Filtern
  // (Submit), damit der Hinweis den tatsächlichen Feldinhalt widerspiegelt.
  document.querySelector('#filter-form').addEventListener('input', updateFilterHintBadge);
  document.querySelector('#filter-form').addEventListener('change', updateFilterHintBadge);
  // Dreifach-Auswahl-Felder (Genetik/EKH/Schlagwörter, siehe
  // checkDropdownTristateItem in parser.js) ändern ihren Zustand per
  // Klick statt eines nativen input-/change-Events - ohne diesen
  // zusätzlichen Listener bliebe der Hinweis-Badge nach einem Klick
  // dort auf altem Stand.
  document.querySelector('#filter-form').addEventListener('click', (e) => {
    if (e.target.closest('.checkdrop-tristate')) updateFilterHintBadge();
  });
  updateFilterHintBadge();
}

// Menschlich lesbare Bezeichnungen der aktuell aktiven (vom Standard
// abweichenden) Filterfelder, für den Hinweis-Badge neben "🔍 Filter".
function activeFilterDescriptions() {
  const val = (sel) => document.querySelector(sel).value;
  const list = [];
  if (val('#f-name').trim()) list.push('Name');
  if (val('#f-owner')) list.push('Besitzer');
  if (val('#f-gender')) list.push('Geschlecht');
  if (val('#f-breed')) list.push('Rasse');
  if (val('#f-zzl')) list.push('ZZL');
  if (val('#f-age-min').trim() || val('#f-age-max').trim()) list.push('Alter');
  if (document.querySelector('#f-favorites').checked) list.push('Favoriten');
  if (document.querySelector('#f-best-child').dataset.state !== 'neutral') list.push('Bestes Kind');
  if (document.querySelector('#f-stallion-outclassed').dataset.state !== 'neutral') list.push('Entthront');
  if (document.querySelector('#f-stallion-crown').dataset.state !== 'neutral') list.push('Krone');
  if (document.querySelector('#f-stallion-foreign').dataset.state !== 'neutral') list.push('Silberne Krone');
  const tagActive = getCheckDropdownTristate('f-tag-drop');
  if (tagActive.include.length || tagActive.exclude.length) list.push('Schlagwörter');
  if (val('#f-tag-note').trim()) list.push('Schlagwort-Notiz');
  const genetikActive = getCheckDropdownTristate('f-genetik-drop');
  if (genetikActive.include.length || genetikActive.exclude.length) list.push('Genetik');
  const ekhActive = getCheckDropdownTristate('f-ekh-drop');
  if (ekhActive.include.length || ekhActive.exclude.length) list.push('EKH');
  if (val('#f-gp-val') !== '') list.push('GP');
  if (val('#f-ext-val') !== '') list.push('Ext');
  if (val('#f-extpct-val') !== '') list.push('Ext%');
  if (val('#f-int-val') !== '') list.push('Int');
  return list;
}

function updateFilterHintBadge() {
  const badge = document.querySelector('#filter-hint-badge');
  const active = activeFilterDescriptions();
  if (!active.length) {
    badge.textContent = '';
  } else if (active.length === 1) {
    badge.textContent = `— 1 aktiv (${active[0]})`;
  } else {
    badge.textContent = `— ${active.length} aktiv`;
  }
}

// Hinweis-Badge neben "📊 Ø-Vergleich" (siehe MixD.dc.html): zeigt bei
// aktiviertem Vergleich die gewählte Vergleichsbasis an, sonst leer.
function updateCompareHintBadge() {
  const badge = document.querySelector('#compare-hint-badge');
  if (!document.querySelector('#compare-avg-toggle').checked) {
    badge.textContent = '';
    return;
  }
  const parts = [];
  ['#cmp-breed', '#cmp-zzl', '#cmp-owner', '#cmp-gender'].forEach((sel) => {
    const el = document.querySelector(sel);
    if (el.value) parts.push(el.selectedOptions[0].textContent);
  });
  badge.textContent = `— an, Basis: ${parts.length ? parts.join('/') : 'alle'}`;
}

// Setzt den Besitzer-Filter auf das eigene Konto, falls in der
// Auswahlliste (bereits befüllt, siehe populateFilterOptions) eine
// passende Option existiert - Groß-/Kleinschreibung im "Besitzer"-Feld
// ist nicht garantiert einheitlich mit dem Benutzernamen, deshalb hier
// case-insensitiv gesucht statt den Wert direkt zu setzen. Gibt zurück,
// ob eine passende Option gefunden (und gesetzt) wurde - genutzt sowohl
// vom "Nur meine"-Button als auch vom Start-Standard (siehe
// applyDefaultOwnerFilter unten).
function setOwnerFilterToSelf() {
  const select = document.querySelector('#f-owner');
  const match = [...select.options].find((o) => o.value.toLowerCase() === currentIdentity.toLowerCase());
  if (match) select.value = match.value;
  return !!match;
}

function onOnlyMyHorses() {
  setOwnerFilterToSelf();
  renderFilteredTable();
}

// Setzt beim Start der Übersicht den Besitzer-Filter standardmäßig auf
// das eigene Konto (Nutzerwunsch), außer in den Einstellungen abgeschaltet
// (siehe defaultOwnerFilterEnabled/migration_038) - nur, wenn das
// Besitzer-Feld noch leer ist (keine explizite Standard-Filtervorlage hat
// bereits selbst entschieden, siehe applyInitialFilterState).
function applyDefaultOwnerFilter() {
  if (!defaultOwnerFilterEnabled) return;
  if (document.querySelector('#f-owner').value) return;
  setOwnerFilterToSelf();
}

// Für die meisten Spalten ist beim ersten Klick aufsteigend (A-Z, 1-x) der
// sinnvollere Start - bei "Zuletzt bearbeitet" dagegen absteigend (neuste
// Änderung zuerst, Nutzerwunsch): sortValue liefert dafür ein Datum, "die
// neusten zuerst" ist praktisch immer das, was man nach einer Änderung
// sehen will, nicht "die am längsten unveränderten".
const SORT_FIELDS_DESC_FIRST = new Set(['updated_at']);

function wireSortableHeaders() {
  document.querySelectorAll('th[data-sort]').forEach((th) => {
    th.addEventListener('click', () => {
      const field = th.dataset.sort;
      if (currentSort.field === field) {
        currentSort.dir = currentSort.dir === 'asc' ? 'desc' : 'asc';
      } else {
        currentSort = { field, dir: SORT_FIELDS_DESC_FIRST.has(field) ? 'desc' : 'asc' };
      }
      syncMobileSortControls();
      saveLastSort();
      renderFilteredTable();
    });
  });

  // Mobile Alternative zum Klick auf die (dort ausgeblendete)
  // Tabellenkopfzeile - siehe .mobile-sort in style.css.
  const fieldSel = document.querySelector('#f-sort-field');
  const dirSel = document.querySelector('#f-sort-dir');
  [fieldSel, dirSel].forEach((sel) => {
    sel.addEventListener('change', () => {
      currentSort = { field: fieldSel.value, dir: dirSel.value };
      saveLastSort();
      renderFilteredTable();
    });
  });
  syncMobileSortControls();
}

// Merkt sich die aktuelle Sortierung geräte-lokal (siehe
// LAST_SORT_STORAGE_KEY) - greift beim nächsten Öffnen der Übersicht nur,
// wenn keine Standard-Filtervorlage gesetzt ist (siehe init()).
function saveLastSort() {
  try {
    localStorage.setItem(LAST_SORT_STORAGE_KEY, JSON.stringify(currentSort));
  } catch {
    // localStorage kann z.B. im privaten Modus mancher Browser fehlschlagen -
    // dann bleibt die Sortierung einfach unsaved, kein harter Fehler.
  }
}

function syncMobileSortControls() {
  const fieldSel = document.querySelector('#f-sort-field');
  const dirSel = document.querySelector('#f-sort-dir');
  fieldSel.value = currentSort.field;
  dirSel.value = currentSort.dir;
}

// --- Filter-Vorlagen (gespeicherte Filter-/Sucheinstellungen je Konto,
// siehe migration_022_filter_presets.sql) ---

// Liest den kompletten Zustand aller Filter-/Suchfelder aus (nicht die
// Ø-Vergleich-Vergleichsbasis - eigenes, unabhängiges Feature).
const LIST_STATE_STORAGE_KEY = 'mdr_list_return_state';

// Merkt sich Filter/Sortierung + Scrollposition beim Verlassen der
// Übersicht (Nutzerwunsch 2026-09-07: nach dem Ansehen eines
// Pferdeprofils per "Zurück" oder "Zur Übersicht" wieder am selben Punkt
// landen). sessionStorage statt localStorage, da das bewusst nur "zurück
// zu dem, wo ich gerade war" abdecken soll, nicht dauerhaft über
// Browser-Neustarts hinweg (dafür gibt es bereits die Filter-/
// Sortier-Vorlagen) - pro Tab getrennt, verschwindet beim Schließen des
// Tabs von selbst. "pagehide" statt "beforeunload" feuert zuverlässig bei
// JEDER Art des Verlassens (Link-Klick, Zurück-Button, Tab schließen),
// auch wenn die Seite aus dem bfcache wiederhergestellt wird.
//
// Bugfix (Nutzerfeedback 2026-09-09, "Sortiervorlage springt nicht immer
// an"): "pagehide" feuert nicht nur beim Ansehen eines Pferdeprofils,
// sondern bei JEDEM Verlassen der Seite - auch bei einem simplen Neuladen
// (F5), Schließen des Tabs oder Wechsel zu einer ganz anderen Seite. Ohne
// diese Einschränkung wurde bei jedem Neuladen im selben Tab erneut ein
// Rückkehr-Zustand gespeichert, der beim nächsten Aufruf wieder Vorrang
// vor der Standard-Filter-/Sortier-Vorlage hatte - die Vorlage "griff"
// dadurch nur beim allerersten Laden in einem frischen Tab zuverlässig.
// "leavingToHorseDetail" wird nur bei einem tatsächlichen Klick auf einen
// Link zu horse.html/view.html gesetzt (siehe wireListStatePersistence) -
// nur dann lohnt sich überhaupt ein "zurück zu dem, wo ich war".
let leavingToHorseDetail = false;

function saveListReturnState() {
  if (!leavingToHorseDetail) return;
  try {
    sessionStorage.setItem(LIST_STATE_STORAGE_KEY, JSON.stringify({
      filters: collectFilterState(),
      scrollY: window.scrollY,
    }));
  } catch {
    // sessionStorage kann z.B. im privaten Modus mancher Browser
    // fehlschlagen - dann bleibt es beim normalen Verhalten ohne
    // wiederhergestellten Zustand.
  }
}

function wireListStatePersistence() {
  // Setzt das Flag NUR bei einem echten Klick auf einen Pferdeprofil-Link
  // (Name/Bild/Bearbeiten-Stift in Tabelle, Hinweisboxen, Vorschlägen) -
  // per Delegation auf document, deckt damit automatisch alle Stellen ab,
  // ohne jede einzeln extra verdrahten zu müssen.
  document.addEventListener('click', (e) => {
    const link = e.target.closest('a[href^="horse.html"], a[href^="view.html"]');
    if (link) leavingToHorseDetail = true;
  });
  window.addEventListener('pagehide', saveListReturnState);
}

// Stellt einen per saveListReturnState() gemerkten Zustand wieder her -
// siehe Aufruf in applyInitialFilterState(). Gibt true zurück, wenn
// etwas wiederhergestellt wurde (dann läuft die dortige normale
// Standard-Logik NICHT mehr zusätzlich).
async function restoreListReturnState() {
  let raw;
  try {
    raw = sessionStorage.getItem(LIST_STATE_STORAGE_KEY);
    // Bugfix (Nutzerfeedback 2026-09-09): SOFORT nach dem Lesen entfernen,
    // nicht erst am Ende - ohne das blieb der einmal gespeicherte Zustand
    // fuer den Rest der Tab-Lebensdauer bestehen (sessionStorage
    // ueberlebt normale Navigation, nicht nur den einen Ruecksprung) und
    // ueberschrieb dadurch dauerhaft die eigentliche Standard-Filtervorlage
    // - wirkte wie "Vorlagen/Sortierung funktionieren nicht mehr". Der
    // Rueckkehr-Zustand soll aber nur GENAU EINMAL gelten (das eine Mal
    // "zurueck zur Uebersicht" nach einem Pferdeprofil), nicht bei jedem
    // folgenden Seitenaufruf in diesem Tab erneut.
    sessionStorage.removeItem(LIST_STATE_STORAGE_KEY);
  } catch {
    return false;
  }
  if (!raw) return false;
  let saved;
  try {
    saved = JSON.parse(raw);
  } catch {
    return false;
  }
  if (!saved?.filters) return false;
  await applyFilterState(saved.filters);
  if (saved.scrollY) window.scrollTo(0, saved.scrollY);
  return true;
}

function collectFilterState() {
  return {
    name: document.querySelector('#f-name').value,
    owner: document.querySelector('#f-owner').value,
    gender: document.querySelector('#f-gender').value,
    breed: document.querySelector('#f-breed').value,
    zzl: document.querySelector('#f-zzl').value,
    ageMin: document.querySelector('#f-age-min').value,
    ageMax: document.querySelector('#f-age-max').value,
    favorites: document.querySelector('#f-favorites').checked,
    bestChild: document.querySelector('#f-best-child').dataset.state,
    stallionOutclassed: document.querySelector('#f-stallion-outclassed').dataset.state,
    stallionCrown: document.querySelector('#f-stallion-crown').dataset.state,
    stallionForeign: document.querySelector('#f-stallion-foreign').dataset.state,
    tags: getCheckDropdownTristate('f-tag-drop'),
    tagNote: document.querySelector('#f-tag-note').value,
    genetik: getCheckDropdownTristate('f-genetik-drop'),
    ekh: getCheckDropdownTristate('f-ekh-drop'),
    gpOp: document.querySelector('#f-gp-op').value,
    gpVal: document.querySelector('#f-gp-val').value,
    extOp: document.querySelector('#f-ext-op').value,
    extVal: document.querySelector('#f-ext-val').value,
    extpctOp: document.querySelector('#f-extpct-op').value,
    extpctVal: document.querySelector('#f-extpct-val').value,
    intOp: document.querySelector('#f-int-op').value,
    intVal: document.querySelector('#f-int-val').value,
    sortField: currentSort.field,
    sortDir: currentSort.dir,
    compareAvgEnabled: document.querySelector('#compare-avg-toggle').checked,
    cmpBreed: document.querySelector('#cmp-breed').value,
    cmpZzl: document.querySelector('#cmp-zzl').value,
    cmpOwner: document.querySelector('#cmp-owner').value,
    cmpGender: document.querySelector('#cmp-gender').value,
  };
}

// Setzt alle Filter-/Suchfelder auf einen gespeicherten Zustand und
// wendet ihn direkt an. Werte, die in den Auswahllisten (Besitzer/Rasse/
// Geschlecht) inzwischen nicht mehr vorkommen (z.B. Pferd umbenannt/
// gelöscht), bleiben dabei einfach unwirksam - kein Fehler.
async function applyFilterState(state) {
  document.querySelector('#f-name').value = state.name || '';
  document.querySelector('#f-owner').value = state.owner || '';
  document.querySelector('#f-gender').value = state.gender || '';
  document.querySelector('#f-breed').value = state.breed || '';
  document.querySelector('#f-zzl').value = state.zzl || '';
  document.querySelector('#f-age-min').value = state.ageMin || '';
  document.querySelector('#f-age-max').value = state.ageMax || '';
  document.querySelector('#f-favorites').checked = !!state.favorites;
  // Ältere gespeicherte Vorlagen kennen "bestChild" noch als reines
  // Boolean (Checkbox-Vorgänger) oder als "only"/"exclude"/""
  // (Dropdown-Zwischenstand) statt der jetzigen Tristate-Werte
  // "include"/"exclude"/"neutral" (siehe f-best-child-Klick-Widget oben).
  const bestChildState = state.bestChild === true || state.bestChild === 'only' ? 'include'
    : state.bestChild === 'exclude' ? 'exclude'
    : (state.bestChild === 'include' ? 'include' : 'neutral');
  document.querySelector('#f-best-child').dataset.state = bestChildState;
  document.querySelector('#f-stallion-outclassed').dataset.state = state.stallionOutclassed || 'neutral';
  document.querySelector('#f-stallion-crown').dataset.state = state.stallionCrown || 'neutral';
  document.querySelector('#f-stallion-foreign').dataset.state = state.stallionForeign || 'neutral';
  document.querySelector('#f-tag-note').value = state.tagNote || '';
  // Ältere gespeicherte Vorlagen (vor der Dreifach-Auswahl bei Genetik/
  // EKH/Schlagwörtern) speichern hier noch ein flaches Array statt
  // {include, exclude} - als reine "anwählen"-Liste ohne Ausschlüsse
  // interpretieren, statt an einer alten Vorlage zu scheitern.
  const toTristate = (v) => (Array.isArray(v) ? { include: v, exclude: [] } : (v || { include: [], exclude: [] }));
  setCheckDropdownTristate('f-tag-drop', toTristate(state.tags));
  setCheckDropdownTristate('f-genetik-drop', toTristate(state.genetik));
  setCheckDropdownTristate('f-ekh-drop', toTristate(state.ekh));
  document.querySelector('#f-gp-op').value = state.gpOp || 'gt';
  document.querySelector('#f-gp-val').value = state.gpVal || '';
  document.querySelector('#f-ext-op').value = state.extOp || 'gt';
  document.querySelector('#f-ext-val').value = state.extVal || '';
  document.querySelector('#f-extpct-op').value = state.extpctOp || 'gt';
  document.querySelector('#f-extpct-val').value = state.extpctVal || '';
  document.querySelector('#f-int-op').value = state.intOp || 'gt';
  document.querySelector('#f-int-val').value = state.intVal || '';

  currentSort = { field: state.sortField || 'name', dir: state.sortDir || 'asc' };
  syncMobileSortControls();

  // Ø-Vergleich-Vergleichsbasis (eigenes Feature, siehe wireCompareAvg) -
  // mit in der Vorlage gespeichert, damit "Vorlage laden" wirklich den
  // kompletten zuletzt gesehenen Zustand wiederherstellt.
  const toggle = document.querySelector('#compare-avg-toggle');
  toggle.checked = Boolean(state.compareAvgEnabled);
  document.querySelector('#compare-avg-panel').hidden = !toggle.checked;
  document.querySelector('#cmp-breed').value = state.cmpBreed || '';
  document.querySelector('#cmp-zzl').value = state.cmpZzl || '';
  document.querySelector('#cmp-owner').value = state.cmpOwner || '';
  document.querySelector('#cmp-gender').value = state.cmpGender || '';
  compareBaseline = toggle.checked ? await computeCompareBaseline() : null;
  renderCompareAvgValues();
  updateFilterHintBadge();
  updateCompareHintBadge();

  // Reines Rendern aus allHorsesCache (kein Server-Abruf, siehe
  // renderFilteredTable) - awaited, damit restoreListState() (siehe unten)
  // die Scrollposition erst NACH dem tatsaechlichen Tabellen-Rendering
  // setzen kann, nicht schon waehrend computeCompareBaseline() oben noch
  // läuft.
  renderFilteredTable();
}

async function loadFilterPresets() {
  const select = document.querySelector('#filter-preset-select');
  select.innerHTML = '<option value="">Vorlage laden…</option>';
  if (!currentSession) return;
  const { data, error } = await supabaseClient
    .from('filter_presets')
    .select('id, name, filters')
    .eq('user_id', currentSession.user.id)
    .order('name');
  if (error || !data) return;
  for (const preset of data) {
    const opt = document.createElement('option');
    opt.value = preset.id;
    opt.textContent = preset.name;
    opt.dataset.filters = JSON.stringify(preset.filters);
    select.appendChild(opt);
  }
}

function wireFilterPresets() {
  document.querySelector('#filter-preset-select').addEventListener('change', async (e) => {
    const opt = e.target.selectedOptions[0];
    if (!opt.value) return;
    await applyFilterState(JSON.parse(opt.dataset.filters));
  });
  document.querySelector('#save-filter-preset-btn').addEventListener('click', saveFilterPreset);
}

async function saveFilterPreset() {
  const name = await showPromptModal('Vorlage speichern', 'Name für diese Filter-Vorlage:', '');
  if (!name || !name.trim()) return;
  const { error } = await supabaseClient
    .from('filter_presets')
    .upsert({ user_id: currentSession.user.id, name: name.trim(), filters: collectFilterState() }, { onConflict: 'user_id,name' });
  if (error) {
    alert('Vorlage konnte nicht gespeichert werden: ' + error.message);
    return;
  }
  await loadFilterPresets();
}

// --- Sortier-Vorlagen (gespeicherte, benannte Sortierungen je Konto,
// siehe migration_029_sort_presets.sql) - unabhängig von den kompletten
// Filter-Vorlagen oben: nur Feld + Richtung, keine Filter-/Suchfelder.
// Nutzerwunsch: mehrere Sortierungen benennen und per Dropdown schnell
// wechseln können, ohne dafür jedes Mal eine ganze Filter-Vorlage
// anzulegen.
async function loadSortPresets() {
  const select = document.querySelector('#sort-preset-select');
  select.innerHTML = '<option value="">Sortierung laden…</option>';
  if (!currentSession) return;
  const { data, error } = await supabaseClient
    .from('sort_presets')
    .select('id, name, sort_field, sort_dir')
    .eq('user_id', currentSession.user.id)
    .order('name');
  if (error || !data) return;
  for (const preset of data) {
    const opt = document.createElement('option');
    opt.value = preset.id;
    opt.textContent = preset.name;
    opt.dataset.sortField = preset.sort_field;
    opt.dataset.sortDir = preset.sort_dir;
    select.appendChild(opt);
  }
}

function wireSortPresets() {
  document.querySelector('#sort-preset-select').addEventListener('change', (e) => {
    const opt = e.target.selectedOptions[0];
    if (!opt.value) return;
    currentSort = { field: opt.dataset.sortField, dir: opt.dataset.sortDir };
    syncMobileSortControls();
    // Gilt wie ein manueller Sortier-Klick (siehe wireSortableHeaders) -
    // bleibt so auch als geräte-lokaler Fallback erhalten, falls später
    // keine Standard-Filtervorlage/Sortier-Vorlage mehr aktiv gewählt ist.
    saveLastSort();
    renderFilteredTable();
  });
  document.querySelector('#save-sort-preset-btn').addEventListener('click', saveSortPreset);
}

async function saveSortPreset() {
  const name = await showPromptModal('Sortierung speichern', 'Name für diese Sortierung:', '');
  if (!name || !name.trim()) return;
  const { error } = await supabaseClient
    .from('sort_presets')
    .upsert(
      { user_id: currentSession.user.id, name: name.trim(), sort_field: currentSort.field, sort_dir: currentSort.dir },
      { onConflict: 'user_id,name' },
    );
  if (error) {
    alert('Sortierung konnte nicht gespeichert werden: ' + error.message);
    return;
  }
  await loadSortPresets();
}

// --- Mehrfachauswahl (Zeilen) ---

// "#select-all" (Tabellenkopf) und "#select-all-mobile" (Listenkopf, nur
// in der mobilen Kartenansicht sichtbar, da <thead> dort ausgeblendet
// ist) steuern dieselbe Auswahl und werden dabei synchron gehalten.
function wireSelection() {
  const selectAllBoxes = document.querySelectorAll('#select-all, #select-all-mobile');
  selectAllBoxes.forEach((box) => {
    box.addEventListener('change', (e) => {
      const checked = e.target.checked;
      selectAllBoxes.forEach((other) => { other.checked = checked; });
      document.querySelectorAll('#horse-table tbody [data-select]').forEach((cb) => {
        cb.checked = checked;
        onRowSelect(cb.dataset.select, checked, false);
      });
      updateBulkBar();
    });
  });
  document.querySelector('#bulk-delete-btn').addEventListener('click', onBulkDelete);
  document.querySelector('#bulk-tag-btn').addEventListener('click', () => onBulkTag('add'));
  document.querySelector('#bulk-tag-remove-btn').addEventListener('click', () => onBulkTag('remove'));
  wireBulkTagModal();
  wireBulkOwnerChange();
}

// --- Besitzer wechseln (mehrere ausgewählte Pferde auf einmal) ---

function wireBulkOwnerChange() {
  document.querySelector('#bulk-owner-btn').addEventListener('click', onBulkOwnerChange);
  document.querySelector('#bulk-owner-cancel').addEventListener('click', () => {
    document.querySelector('#bulk-owner-modal').hidden = true;
  });
  document.querySelector('#bulk-owner-confirm').addEventListener('click', confirmBulkOwnerChange);
}

function onBulkOwnerChange() {
  const rows = lastRenderedRows.filter((r) => selectedIds.has(r.id));
  if (!rows.length) return;
  document.querySelector('#bulk-owner-count').textContent = `${rows.length} Pferd${rows.length === 1 ? '' : 'e'} ausgewählt`;
  document.querySelector('#bulk-owner-name').value = '';

  // Nutzerwunsch: beim Besitzerwechsel gleich mit abfragen, ob Schlagwörter
  // wie "Verkauf"/"Reserviert" mit entfernt werden sollen, die nach der
  // Übertragung meist nicht mehr passen - nur die Schlagwörter zeigen, die
  // unter den AUSGEWÄHLTEN Pferden tatsächlich vorkommen (nicht die volle
  // HORSE_TAG_OPTIONS-Liste, die bei den ausgewählten Pferden oft gar nicht
  // zutrifft), unangehakt als sicherer Standard.
  const presentLabels = [...new Set(rows.flatMap((r) => (r.tags || []).map((t) => t.label)))];
  const tagsSection = document.querySelector('#bulk-owner-tags-section');
  if (presentLabels.length) {
    document.querySelector('#bulk-owner-tags-checkboxes').innerHTML = presentLabels.map((label) => `
      <label class="tag-checkbox-row">
        <input type="checkbox" data-bulk-owner-tag-checkbox="${escapeHtml(label)}" />
        <span class="tag-dot" style="background:${tagColor(label)}"></span>
        ${escapeHtml(label)}
      </label>
    `).join('');
    tagsSection.hidden = false;
  } else {
    tagsSection.hidden = true;
  }

  document.querySelector('#bulk-owner-modal').hidden = false;
}

// Sammel-Änderungen (Besitzer/Schlagwörter für mehrere Pferde): früher
// feuerten alle Updates GLEICHZEITIG (Promise.all) - bei vielen markierten
// Pferden liefen einzelne Anfragen deshalb in Zeitüberschreitungen bzw.
// Verbindungsfehler ("5 von 18 konnten nicht aktualisiert werden"), obwohl
// die Pferde selbst in Ordnung waren (jedes Update löst in der Datenbank
// zusätzlich noch den Referenzdaten-Trigger aus). Jetzt in kleinen
// Gruppen nacheinander, Fehlschläge werden einmal automatisch wiederholt.
// Gibt die Pferde zurück, bei denen es auch danach nicht geklappt hat.
const BULK_UPDATE_CONCURRENCY = 3;
async function bulkUpdateHorses(rows, buildPayload) {
  const attempt = async (row) => {
    const { error } = await supabaseClient.from('horses').update(buildPayload(row)).eq('id', row.id);
    return error ? { row, error } : null;
  };
  const runAll = async (list) => {
    const failed = [];
    for (let i = 0; i < list.length; i += BULK_UPDATE_CONCURRENCY) {
      const results = await Promise.all(list.slice(i, i + BULK_UPDATE_CONCURRENCY).map(attempt));
      failed.push(...results.filter(Boolean));
    }
    return failed;
  };
  const firstFailed = await runAll(rows);
  if (!firstFailed.length) return [];
  return runAll(firstFailed.map((f) => f.row));
}

function alertBulkUpdateFailures(failed, total) {
  if (!failed.length) return;
  const names = failed.slice(0, 10).map((f) => f.row.name || '(ohne Name)').join(', ');
  alert(`${failed.length} von ${total} Pferden konnten nicht aktualisiert werden (auch nach erneutem Versuch): ${names}${failed.length > 10 ? ' …' : ''}\nGrund: ${failed[0].error.message}`);
}

async function confirmBulkOwnerChange() {
  const typedOwner = document.querySelector('#bulk-owner-name').value.trim();
  const tagsToRemove = [...document.querySelectorAll('#bulk-owner-tags-checkboxes [data-bulk-owner-tag-checkbox]:checked')]
    .map((cb) => cb.dataset.bulkOwnerTagCheckbox);
  document.querySelector('#bulk-owner-modal').hidden = true;
  if (!typedOwner) return;
  // Einheitliche Schreibweise (z.B. "nawira13" -> "Nawira13")
  const newOwner = await canonicalOwner(typedOwner);

  const rows = lastRenderedRows.filter((r) => selectedIds.has(r.id));
  const failed = await bulkUpdateHorses(rows, (row) => {
    const payload = { owner: newOwner };
    if (tagsToRemove.length) payload.tags = (row.tags || []).filter((t) => !tagsToRemove.includes(t.label));
    return payload;
  });
  alertBulkUpdateFailures(failed, rows.length);
  await loadHorses();
}

// --- Favoriten (♥/♡-Spalte, siehe migration_031_favorites_dashboard_tiles.sql) ---

// Delegiert auf die Tabelle statt je Zeile einzeln, da loadHorses() das
// tbody-Innere bei jedem Neuladen komplett neu aufbaut (analog zu
// wireBulkTagModal).
function wireFavorites() {
  document.querySelector('#horse-table tbody').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-favorite]');
    if (btn) onToggleFavorite(btn.dataset.favorite);
  });
}

async function onToggleFavorite(id) {
  if (favoriteHorseIds.has(id)) favoriteHorseIds.delete(id);
  else favoriteHorseIds.add(id);
  // Optimistisch: Symbol + Kachel sofort aktualisieren, DB-Fehler zeigt
  // sich nur per alert() statt die UI wieder zurückzudrehen (bleibt so
  // einfach wie die übrigen Bulk-Aktionen dieser Seite).
  const btn = document.querySelector(`[data-favorite="${CSS.escape(id)}"]`);
  if (btn) {
    const isFavorite = favoriteHorseIds.has(id);
    btn.classList.toggle('is-favorite', isFavorite);
    btn.textContent = isFavorite ? '♥' : '♡';
    btn.title = isFavorite ? 'Favorit entfernen' : 'Als Favorit markieren';
  }
  renderDashboardTiles(lastRenderedRows);
  const { error } = await supabaseClient
    .from('user_settings')
    .upsert({ user_id: currentSession.user.id, favorite_horse_ids: [...favoriteHorseIds] });
  if (error) alert('Favorit konnte nicht gespeichert werden: ' + error.message);
}

// --- Dashboard-Kacheln (Kennzahlen über den Filtern, siehe
// migration_031_favorites_dashboard_tiles.sql und einstellungen.html) ---

// Durchschnitt einer Kennzahl über computeDerived(h)[key], ignoriert
// Pferde ohne Wert (analog zu avgGp) - gemeinsame Hilfsfunktion für
// avgExt/avgExtPercent/avgInt unten.
function avgDerived(rows, key, decimals) {
  const values = rows.map((h) => computeDerived(h)[key]).filter((v) => v != null);
  if (!values.length) return '–';
  const avg = values.reduce((a, b) => a + b, 0) / values.length;
  return decimals != null ? avg.toFixed(decimals) : String(Math.round(avg));
}

// Berechnungen je Kachel-Id aus DASHBOARD_TILE_OPTIONS (parser.js) - hier
// statt dort, da sie Zugriff auf die geladenen Pferde-Zeilen sowie
// computeDerived/favoriteHorseIds brauchen, die nur in list.js existieren.
const DASHBOARD_TILE_DEFS = {
  total: {
    label: 'Pferde gesamt',
    compute: (rows) => String(rows.length),
  },
  avgGp: {
    label: 'Ø Gesamtpotential',
    compute: (rows) => avgDerived(rows, 'gp'),
  },
  avgExt: {
    label: 'Ø Ext',
    compute: (rows) => avgDerived(rows, 'extAvg', 2),
  },
  avgExtPercent: {
    label: 'Ø Ext%',
    compute: (rows) => {
      const result = avgDerived(rows, 'extPercent', 1);
      return result === '–' ? result : result + '%';
    },
  },
  avgInt: {
    label: 'Ø Int',
    compute: (rows) => avgDerived(rows, 'intAvg', 2),
  },
  zzl: {
    label: 'ZZL-Pferde',
    compute: (rows) => String(rows.filter((h) => h.breeding_allowed).length),
  },
  favorites: {
    label: 'Favoriten',
    compute: (rows) => String(rows.filter((h) => favoriteHorseIds.has(h.id)).length),
  },
  mares: {
    label: 'Stuten',
    compute: (rows) => String(rows.filter((h) => h.gender === 'Stute').length),
  },
  stallions: {
    label: 'Hengste',
    compute: (rows) => String(rows.filter((h) => h.gender === 'Hengst').length),
  },
  foals: {
    label: 'Fohlen',
    compute: (rows) => String(rows.filter((h) => h.gender === 'Hengstfohlen' || h.gender === 'Stutfohlen').length),
  },
  diseaseFree: {
    label: 'Erbkrankheitsfrei',
    compute: (rows) => String(rows.filter((h) => h.disease_free === true).length),
  },
};

// Prüft die einfachen, direkt gewählten Kriterien einer eigenen Kachel
// (source:'custom', siehe migration_033_custom_dashboard_tiles.sql) -
// bewusst nur Rasse/Geschlecht/ZZL/Alter (kein volles Filterformular),
// das deckt den Nutzerwunsch "nach Rasse, Alter, Geschlecht, etc.
// separieren" ab, ohne beim Kachel-Anlegen ein komplettes Filterformular
// nachzubauen.
function matchesCustomTileFilters(h, filters) {
  const f = filters || {};
  if (f.breed) {
    const b = normalizeBreed(h.breed) || 'Rasselos';
    if (b !== f.breed) return false;
  } else if (preferredBreeds) {
    // Ohne eigene Rasse-Vorgabe gilt wie in der Tabelle (siehe
    // applyClientFilters) die Einschränkung "Sichtbare Rassen" aus den
    // Einstellungen - sonst würde die angezeigte Kachel-Anzahl nicht mehr
    // zur Tabelle passen, sobald man per Klick dorthin filtert.
    const b = normalizeBreed(h.breed) || 'Rasselos';
    if (!preferredBreeds.includes(b)) return false;
  }
  if (f.owner && h.owner !== f.owner) return false;
  if (f.gender && h.gender !== f.gender) return false;
  if (f.zzl === 'true' && h.breeding_allowed !== true) return false;
  if (f.zzl === 'false' && h.breeding_allowed) return false;
  if (f.ageMin != null || f.ageMax != null) {
    const age = h.birthdate ? gameAgeYears(h.birthdate) : null;
    if (age == null) return false;
    if (f.ageMin != null && age < f.ageMin) return false;
    if (f.ageMax != null && age > f.ageMax) return false;
  }
  return true;
}

// Prüft eine ANGEPINNTE Filtervorlage (source:'preset') gegen ein Pferd -
// eigenständig statt Wiederverwendung von applyClientFilters, da diese
// gegen die AKTUELLEN Formularfelder (#f-name/#f-owner/...) prüft, eine
// angepinnte Vorlage aber unabhängig vom gerade in der Tabelle aktiven
// Filter ihre eigenen, gespeicherten Kriterien (state) gegen den
// kompletten, ungefilterten Bestand (allHorsesCache) auswerten muss.
function matchesPresetFilters(h, state) {
  const s = state || {};
  if (s.name && !(h.name || '').toLowerCase().includes(s.name.toLowerCase())) return false;
  if (s.owner && h.owner !== s.owner) return false;
  if (s.gender && h.gender !== s.gender) return false;
  if (s.breed === 'Rasselos') {
    if ((normalizeBreed(h.breed) || 'Rasselos') !== 'Rasselos') return false;
  } else if (s.breed && s.breed !== '__unrestricted__') {
    if (normalizeBreed(h.breed) !== s.breed) return false;
  } else if (!s.breed && preferredBreeds) {
    // Wie applyClientFilters: ohne konkrete Rasse-Auswahl in der Vorlage
    // gilt die Einschränkung "Sichtbare Rassen" - sonst würde die
    // Kachel-Anzahl nicht mehr zur Tabelle passen, sobald man per Klick
    // dorthin filtert.
    const b = normalizeBreed(h.breed) || 'Rasselos';
    if (!preferredBreeds.includes(b)) return false;
  }
  if (s.zzl === 'true' && h.breeding_allowed !== true) return false;
  if (s.zzl === 'false' && h.breeding_allowed) return false;
  if (s.ageMin || s.ageMax) {
    const age = h.birthdate ? gameAgeYears(h.birthdate) : null;
    if (age == null) return false;
    if (s.ageMin && age < Number(s.ageMin)) return false;
    if (s.ageMax && age > Number(s.ageMax)) return false;
  }
  if (s.favorites && !favoriteHorseIds.has(h.id)) return false;
  // s.bestChild === true/'only' deckt ältere, vor der Umstellung auf das
  // Tristate-Widget gespeicherte Vorlagen ab (siehe applyFilterState).
  if ((s.bestChild === 'include' || s.bestChild === 'only' || s.bestChild === true) && !bestChildBadges.has(h.id)) return false;
  if (s.bestChild === 'exclude' && bestChildBadges.has(h.id)) return false;
  if (s.stallionOutclassed === 'include' && stallionBadges.get(h.id)?.type !== 'outclassed') return false;
  if (s.stallionOutclassed === 'exclude' && stallionBadges.get(h.id)?.type === 'outclassed') return false;
  if (s.stallionCrown === 'include' && stallionBadges.get(h.id)?.type !== 'crown') return false;
  if (s.stallionCrown === 'exclude' && stallionBadges.get(h.id)?.type === 'crown') return false;
  if (s.stallionForeign === 'include' && !stallionBadges.get(h.id)?.foreign) return false;
  if (s.stallionForeign === 'exclude' && stallionBadges.get(h.id)?.foreign) return false;
  const toTristate = (v) => (Array.isArray(v) ? { include: v, exclude: [] } : (v || { include: [], exclude: [] }));
  const genetik = toTristate(s.genetik);
  if (genetik.include.length && !matchesGenetikIncludes(h, genetik.include)) return false;
  if (genetik.exclude.some((locus) => matchesGenetikLocus(h, locus))) return false;
  const ekh = toTristate(s.ekh);
  if (ekh.include.length && !matchesEkh(h, ekh.include)) return false;
  if (ekh.exclude.some((code) => matchesEkh(h, [code]))) return false;
  const tags = toTristate(s.tags);
  if (tags.include.length && !matchesTags(h, tags.include)) return false;
  if (tags.exclude.some((label) => matchesTags(h, [label]))) return false;
  if (s.tagNote && !(h.tags || []).some((t) => (t.note || '').toLowerCase().includes(s.tagNote.toLowerCase()))) return false;
  const d = computeDerived(h);
  if (!compareValue(d.gp, s.gpOp, s.gpVal)) return false;
  if (!compareValue(d.extAvg, s.extOp, s.extVal)) return false;
  if (!compareValue(d.extPercent, s.extpctOp, s.extpctVal)) return false;
  if (!compareValue(d.intAvg, s.intOp, s.intVal)) return false;
  return true;
}

const CUSTOM_TILE_METRICS = {
  count: null,
  gp: ['gp', 0, ''],
  ext: ['extAvg', 2, ''],
  extpct: ['extPercent', 1, '%'],
  int: ['intAvg', 2, ''],
};

// Berechnet den Wert einer angepinnten Kachel über den kompletten,
// ungefilterten Bestand (allHorsesCache) - unabhängig vom gerade aktiven
// Tabellenfilter, siehe Nutzerwunsch "Ergebnisse meiner Filtervorlagen
// anpinnen". "…" solange der Bestand noch lädt (siehe loadAllHorsesCache).
function computeCustomTileValue(tile) {
  if (!allHorsesCache) return '…';
  let subset;
  if (tile.source === 'preset') {
    const option = document.querySelector(`#filter-preset-select option[value="${CSS.escape(tile.presetId || '')}"]`);
    if (!option) return '–';
    const state = JSON.parse(option.dataset.filters);
    subset = allHorsesCache.filter((h) => matchesPresetFilters(h, state));
  } else {
    subset = allHorsesCache.filter((h) => matchesCustomTileFilters(h, tile.filters));
  }
  if (tile.metric === 'count' || !CUSTOM_TILE_METRICS[tile.metric]) return String(subset.length);
  const [key, decimals, suffix] = CUSTOM_TILE_METRICS[tile.metric];
  const result = avgDerived(subset, key, decimals);
  return result === '–' ? result : result + suffix;
}

// Zeigt Kennzahlen zur aktuell gefilterten/sortierten Tabelle (rows =
// lastRenderedRows) - passt sich also mit der Tabelle mit, statt fest den
// Gesamtbestand zu zeigen. dashboardTiles kommt bereits vollständig
// (alle bekannten Ids, siehe mergeDashboardTiles in parser.js) und in der
// vom Konto gewählten Reihenfolge aus loadUserSettings. Eigene, angepinnte
// Kacheln (customDashboardTiles) ignorieren "rows" bewusst - sie berechnen
// sich aus ihren eigenen Kriterien über den Gesamtbestand.
function renderDashboardTiles(rows) {
  const container = document.querySelector('#dashboard-tiles');
  if (!container) return;
  const tilesHtml = dashboardTiles
    .filter((t) => t.visible)
    .map((t) => {
      if (DASHBOARD_TILE_DEFS[t.id]) {
        const def = DASHBOARD_TILE_DEFS[t.id];
        return `<div class="dashboard-tile"><span class="dashboard-tile-value">${def.compute(rows)}</span><span class="dashboard-tile-label">${escapeHtml(def.label)}</span></div>`;
      }
      const custom = customDashboardTiles.find((c) => c.id === t.id);
      if (!custom) return '';
      // Anders als die eingebauten Kacheln (die nur die aktuell gefilterte
      // Tabelle zusammenfassen) haben eigene Kacheln feste Filterkriterien
      // (Filtervorlage oder Rasse/Besitzer/Geschlecht/ZZL/Alter) - deshalb
      // hier klickbar (siehe wireDashboardTileClicks/onDashboardTileClick),
      // um genau diese Kriterien in die Filterleiste zu übernehmen und die
      // passenden Pferde in der Tabelle zu sehen.
      return `<div class="dashboard-tile dashboard-tile-clickable" data-custom-tile-id="${custom.id}" title="Klicken, um nach dieser Kachel zu filtern" tabindex="0" role="button"><span class="dashboard-tile-value">${escapeHtml(computeCustomTileValue(custom))}</span><span class="dashboard-tile-label">${escapeHtml(custom.label)}</span></div>`;
    })
    .join('');
  container.innerHTML = tilesHtml;
}

// Übernimmt die Filterkriterien einer eigenen, angepinnten Dashboard-
// Kachel (siehe renderDashboardTiles) in die Filterleiste der Tabelle -
// bei source:'preset' exakt die gespeicherte Filtervorlage (wie "Vorlage
// laden…"), bei source:'custom' die dort hinterlegten Rasse/Besitzer/
// Geschlecht/ZZL/Alter-Kriterien. Andere, nicht von der Kachel betroffene
// Felder werden bewusst zurückgesetzt, damit die Tabelle danach exakt der
// Kachel entspricht statt mit zuvor noch aktiven Filtern vermischt zu sein.
async function onDashboardTileClick(tileId) {
  const tile = customDashboardTiles.find((c) => c.id === tileId);
  if (!tile) return;

  if (tile.source === 'preset') {
    const option = document.querySelector(`#filter-preset-select option[value="${CSS.escape(tile.presetId || '')}"]`);
    if (!option) return;
    await applyFilterState(JSON.parse(option.dataset.filters));
    document.querySelector('#filter-preset-select').value = tile.presetId;
  } else {
    const f = tile.filters || {};
    await applyFilterState({
      breed: f.breed || '',
      owner: f.owner || '',
      gender: f.gender || '',
      zzl: f.zzl || '',
      ageMin: f.ageMin != null ? String(f.ageMin) : '',
      ageMax: f.ageMax != null ? String(f.ageMax) : '',
    });
  }

  document.querySelector('#filter-details').open = true;
  document.querySelector('.table-wrap')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function wireDashboardTileClicks() {
  const container = document.querySelector('#dashboard-tiles');
  if (!container) return;
  container.addEventListener('click', (e) => {
    const tile = e.target.closest('[data-custom-tile-id]');
    if (tile) onDashboardTileClick(tile.dataset.customTileId);
  });
  container.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const tile = e.target.closest('[data-custom-tile-id]');
    if (!tile) return;
    e.preventDefault();
    onDashboardTileClick(tile.dataset.customTileId);
  });
}

function onRowSelect(id, checked, refreshBar = true) {
  if (checked) selectedIds.add(id);
  else selectedIds.delete(id);
  if (refreshBar) updateBulkBar();
}

function updateBulkBar() {
  const bar = document.querySelector('#bulk-actions');
  const countEl = document.querySelector('#selected-count');
  if (selectedIds.size > 0) {
    bar.hidden = false;
    countEl.textContent = `${selectedIds.size} ausgewählt`;
  } else {
    bar.hidden = true;
  }
}

// Eigenes Pferd = Besitzer entspricht dem Konto. Verglichen wird ohne
// Gross-/Kleinschreibung, Leerzeichen, Punkte, Binde-/Unterstriche und
// Akzente: das Konto heisst z.B. "victoria.leclerc" oder "VictoriaLeclerc",
// im Besitzer-Feld steht aber "Victoria Leclerc" (Bugreport: Mehrfach-
// Loeschen meldete "keins von dir", obwohl nach dem eigenen Namen
// gefiltert war). Admin-Konten duerfen alle Pferde loeschen.
function normalizeOwnerName(name) {
  return (name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[\s._-]+/g, '');
}

function canDeleteHorse(horse) {
  if (currentIsAdmin) return true;
  const identity = normalizeOwnerName(currentIdentity);
  return !!identity && normalizeOwnerName(horse.owner) === identity;
}

function onBulkDelete() {
  const rows = lastRenderedRows.filter((r) => selectedIds.has(r.id));
  if (!rows.length) return;
  const own = rows.filter(canDeleteHorse);
  const foreignCount = rows.length - own.length;
  if (!own.length) {
    // Konto- und Besitzername nennen, damit bei einem echten Namens-
    // Unterschied (z.B. Konto "victoria" vs. Besitzer "Victoria Leclerc")
    // erkennbar ist, woran es liegt.
    const owners = [...new Set(rows.map((r) => r.owner || '(ohne Besitzer)'))].slice(0, 5).join(', ');
    alert(`Du kannst nur deine eigenen Pferde löschen – unter den ausgewählten ist keins von dir.\nDein Konto: ${currentIdentity}\nBesitzer der ausgewählten Pferde: ${owners}`);
    return;
  }
  openDeleteModal(own, foreignCount);
}

// --- Schlagwörter für mehrere ausgewählte Pferde auf einmal (siehe
// HORSE_TAG_OPTIONS in parser.js) - je nach Modus entweder Hinzufügen
// (ergänzt nur, lässt bestehende Schlagwörter und deren Zusatztexte
// unangetastet) oder Entfernen (löscht die angehakten, falls vorhanden).
// Zusatztext einzeln setzen bleibt dem Formular in horse.html vorbehalten.
let bulkTagMode = 'add';

// Zusatztext-Feld je Schlagwort nur im "add"-Modus sinnvoll (beim
// Entfernen spielt ein Zusatztext keine Rolle) - deshalb wird die Liste
// bei jedem Öffnen (siehe onBulkTag) neu aufgebaut statt nur einmalig,
// damit sie je nach Modus mit/ohne Zusatzfeld erscheint. Der einzelne
// Zusatztext gilt dann für ALLE ausgewählten Pferde gleichermaßen (anders
// als im Bearbeiten-Formular, wo jedes Pferd sein eigenes Zusatztext-Feld
// je Schlagwort hat).
function renderBulkTagCheckboxes() {
  const container = document.querySelector('#bulk-tag-checkboxes');
  const showNotes = bulkTagMode === 'add';
  container.innerHTML = HORSE_TAG_OPTIONS.map(({ label, color }) => `
    <label class="tag-checkbox-row">
      <input type="checkbox" data-bulk-tag-checkbox="${escapeHtml(label)}" />
      <span class="tag-dot" style="background:${color}"></span>
      ${escapeHtml(label)}
      ${showNotes ? `<input type="text" class="tag-note-input" data-bulk-tag-note="${escapeHtml(label)}" placeholder="Zusatz (optional)" disabled />` : ''}
    </label>
  `).join('');
}

function wireBulkTagModal() {
  renderBulkTagCheckboxes();
  // Delegiert auf den Container (statt je Checkbox einzeln), da
  // renderBulkTagCheckboxes das Innere bei jedem Öffnen (onBulkTag) neu
  // aufbaut - ein Listener direkt auf dem Container bleibt davon
  // unberührt, muss also nur einmalig hier verdrahtet werden.
  document.querySelector('#bulk-tag-checkboxes').addEventListener('change', (e) => {
    if (!e.target.matches('[data-bulk-tag-checkbox]')) return;
    const noteInput = document.querySelector(`[data-bulk-tag-note="${CSS.escape(e.target.dataset.bulkTagCheckbox)}"]`);
    if (!noteInput) return;
    noteInput.disabled = !e.target.checked;
    if (!e.target.checked) noteInput.value = '';
  });
  document.querySelector('#bulk-tag-cancel').addEventListener('click', () => {
    document.querySelector('#bulk-tag-modal').hidden = true;
  });
  document.querySelector('#bulk-tag-confirm').addEventListener('click', confirmBulkTag);
}

function onBulkTag(mode) {
  bulkTagMode = mode;
  const rows = lastRenderedRows.filter((r) => selectedIds.has(r.id));
  if (!rows.length) return;
  renderBulkTagCheckboxes();
  document.querySelector('#bulk-tag-count').textContent = `${rows.length} Pferd${rows.length === 1 ? '' : 'e'} ausgewählt`;
  document.querySelector('#bulk-tag-modal-title').textContent = mode === 'add' ? 'Schlagwort zuweisen' : 'Schlagwort entfernen';
  document.querySelector('#bulk-tag-hint').textContent = mode === 'add'
    ? 'Ausgewählte Schlagwörter werden ergänzt, bestehende bleiben erhalten. Ein eingetragener Zusatztext gilt für alle ausgewählten Pferde gleichermaßen.'
    : 'Ausgewählte Schlagwörter werden bei allen ausgewählten Pferden entfernt, falls vorhanden - andere Schlagwörter bleiben erhalten.';
  document.querySelector('#bulk-tag-confirm').textContent = mode === 'add' ? 'Zuweisen' : 'Entfernen';
  document.querySelector('#bulk-tag-modal').hidden = false;
}

async function confirmBulkTag() {
  const chosen = [...document.querySelectorAll('#bulk-tag-checkboxes [data-bulk-tag-checkbox]:checked')].map((cb) => {
    const label = cb.dataset.bulkTagCheckbox;
    const noteInput = document.querySelector(`[data-bulk-tag-note="${CSS.escape(label)}"]`);
    const note = noteInput?.value.trim();
    return note ? { label, note } : { label };
  });
  document.querySelector('#bulk-tag-modal').hidden = true;
  if (!chosen.length) return;

  const chosenLabels = chosen.map((c) => c.label);
  const rows = lastRenderedRows.filter((r) => selectedIds.has(r.id));
  const failed = await bulkUpdateHorses(rows, (row) => {
    let newTags;
    if (bulkTagMode === 'remove') {
      newTags = (row.tags || []).filter((t) => !chosenLabels.includes(t.label));
    } else {
      const existingLabels = new Set((row.tags || []).map((t) => t.label));
      newTags = [...(row.tags || []), ...chosen.filter((c) => !existingLabels.has(c.label))];
    }
    return { tags: newTags };
  });
  alertBulkUpdateFailures(failed, rows.length);
  await loadHorses();
}

// --- CSV-Export ---

const CSV_COLUMNS = ['Name', 'Geschlecht', 'Rasse - Rasseanteile', 'Farbe Genetik', 'GP', 'Ext', 'Ext%', 'Int', 'Besitzer', 'Schlagwörter', 'MDR-Link'];

// Semikolon statt Komma als Trennzeichen, da deutsches Excel Kommas als
// Dezimaltrennzeichen liest und eine mit Komma getrennte CSV-Datei sonst
// nicht automatisch in Spalten aufgeteilt würde.
function csvEscape(value) {
  const str = String(value ?? '');
  return /[;"\n]/.test(str) ? '"' + str.replace(/"/g, '""') + '"' : str;
}

// Deutsches Dezimalkomma statt Punkt - mit Punkt liest Excel (deutsches
// Gebietsschema) Werte wie "2.10" sonst fälschlich als Datum (2. Oktober)
// statt als Zahl.
function deDecimal(value) {
  return String(value).replace('.', ',');
}

function csvRowOf(h) {
  const d = computeDerived(h);
  const breed = normalizeBreed(h.breed) || 'Rasselos';
  const breedCell = h.breed_composition ? `${breed} - ${h.breed_composition}` : breed;
  const colorGeneticsCell = [h.coat_color, d.presentGenes].filter(Boolean).join(' ');
  const mdrLink = h.external_id
    ? `https://www.morning-dust-ranch.de/index2.php?site=pferd&id=${encodeURIComponent(h.external_id)}`
    : '';
  const tagsCell = (h.tags || []).map((t) => t.note ? `${t.label}: ${t.note}` : t.label).join(', ');
  return [
    h.name || '',
    h.gender || '',
    breedCell,
    colorGeneticsCell,
    d.gp ?? '',
    d.extAvg != null ? deDecimal(d.extAvg.toFixed(2)) : '',
    d.extPercent != null ? deDecimal(d.extPercent) + '%' : '',
    d.intAvg != null ? deDecimal(d.intAvg.toFixed(2)) : '',
    h.owner || '',
    tagsCell,
    mdrLink,
  ];
}

// Sind über die Kästchen einzelne Pferde ausgewählt, werden nur diese
// exportiert - ohne Auswahl exportiert der Button stattdessen alle
// aktuell gefilterten/sortierten Zeilen (lastRenderedRows, siehe
// loadHorses), berücksichtigt also automatisch alle aktiven Filter.
function exportCsv() {
  const rows = selectedIds.size > 0
    ? lastRenderedRows.filter((r) => selectedIds.has(r.id))
    : lastRenderedRows;

  if (!rows.length) {
    alert('Keine Pferde zum Exportieren (Filter ergibt keine Treffer).');
    return;
  }

  const lines = [CSV_COLUMNS, ...rows.map(csvRowOf)]
    .map((row) => row.map(csvEscape).join(';'));
  // BOM voranstellen, damit Excel die UTF-8-Kodierung (Umlaute) korrekt erkennt.
  const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `pferde_export_${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function wireExportCsv() {
  document.querySelector('#export-csv-btn').addEventListener('click', exportCsv);
}
