// Parser für den kopierten Text einer Morning-Dust-Ranch Pferdeseite.
//
// Das Spiel liefert keine offizielle API/Export-Funktion. Dieser Parser
// arbeitet daher rein textbasiert (Label-Zeilen, Tab-getrennte Tabellenzeilen,
// Prozent-Paare) und ist bewusst tolerant statt strikt. Er ist "best effort":
// jedes Ergebnis wird dem Nutzer vor dem Speichern zur Kontrolle angezeigt,
// und der komplette Rohtext wird immer mit gespeichert (raw_text), damit
// nichts verloren geht, falls sich das Seitenlayout im Spiel mal ändert.

// Rasse-Kürzel, wie sie im Spiel teils statt des vollen Namens auftauchen
// (z.B. im Stammbaum oder wenn manuell so eingetragen) - werden überall,
// wo eine Rasse gesetzt wird, auf den ausgeschriebenen Namen normalisiert
// (siehe normalizeBreed), damit Anzeige UND Filterung (exakter Abgleich
// auf den gespeicherten Spaltenwert) konsistent den vollen Namen nutzen.
const BREED_ABBREVIATIONS = {
  APH: 'American Paint Horse',
  Knab: 'Knabstupper',
  Anda: 'Andalusier',
  Lusi: 'Lusitano',
  QH: 'Quarter Horse',
  DRP: 'Deutsches Reitpony',
};

// Zuchtkürzel-Präfixe/-Suffixe, mit denen Züchter ihre Fohlen schon vor der
// eigentlichen Namensgebung markieren (z.B. "~VL~ Namen geben?"). Steht nur
// das Kürzel allein als Name, ist das Fohlen ebenso unbenannt wie bei
// "Unbekannt" oder "Namen geben?" - siehe parseHorseText.
const ZUCHTKUERZEL = ['~VL~', '-Cookie-', '°Sol°', '*Iced*', "Lucky's", '~Ts~', '4Leafs', 'Van Het Dok'];

function normalizeBreed(value) {
  if (!value) return value;
  const trimmed = value.trim();
  const abbrKey = Object.keys(BREED_ABBREVIATIONS).find((abbr) => abbr.toLowerCase() === trimmed.toLowerCase());
  return abbrKey ? BREED_ABBREVIATIONS[abbrKey] : trimmed;
}

// Bei nicht 100% reinrassigen Pferden zeigt das Spiel hinter der
// "Reinrassigkeit:"-Zeile optional eine Rasseanteile-Aufschlüsselung -
// aber nur, wenn "Rasseanteile anzeigen?" vorher im Spiel aufgeklappt
// wurde, bevor die Seite kopiert wurde. Je Zeile ein Prozentwert gefolgt
// von der jeweiligen Rasse, z.B. "50.00 % Knabstrupper".
function parseBreedComposition(lines) {
  const reinIdx = lines.findIndex((l) => /^Reinrassigkeit\s*:/i.test(l));
  if (reinIdx === -1) return null;

  const parts = [];
  for (let i = reinIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    if (!/^[\d.,]+\s*%\s+./.test(line)) break;
    // Manchmal stehen mehrere Anteile hintereinander in einer Zeile.
    for (const m of line.matchAll(/(\d[\d.,]*)\s*%\s*([^%,;\d]+)/g)) {
      const pct = m[1].replace(',', '.');
      parts.push(`${pct}% ${normalizeBreed(m[2].trim())}`);
    }
  }
  return parts.length ? parts.join(', ') : null;
}

function parseHorseText(rawText) {
  const lines = rawText.replace(/\r\n/g, '\n').split('\n').map((l) => l.trim());
  const nonEmpty = lines.filter(Boolean);

  const result = {
    raw_text: rawText,
  };

  Object.assign(result, extractHeaderBlock(lines));

  // --- Einfache "Label: Wert" Zeilen ---
  setIf(result, 'coat_color', findValueForLabel(nonEmpty, 'Fellfarbe'));
  setIf(result, 'owner', findValueForLabel(nonEmpty, 'Besitzer'));
  setIf(result, 'birthdate', parseGameDate(findValueForLabel(nonEmpty, 'Geburtstag')));

  const erbkrankheitStatus =
    findValueForLabel(nonEmpty, 'Testergebnis') || findValueForLabel(nonEmpty, 'Erbkrankheit');
  if (erbkrankheitStatus) {
    result.disease_free = /frei/i.test(erbkrankheitStatus);
  }

  // --- Papiere ---
  const rasse = findValueForLabel(nonEmpty, 'Rasse');
  if (rasse) result.breed = normalizeBreed(rasse);
  const reinrassigkeit = findValueForLabel(nonEmpty, 'Reinrassigkeit');
  if (reinrassigkeit) {
    const m = reinrassigkeit.match(/([\d.,]+)\s*%/);
    if (m) result.purebred_pct = parseFloat(m[1].replace(',', '.'));
  }
  const breedComposition = parseBreedComposition(lines);
  if (breedComposition) result.breed_composition = breedComposition;
  const zuchtzulassungLine = nonEmpty.find((l) => /^Zuchtzulassung\b/i.test(l));
  if (zuchtzulassungLine) {
    result.breeding_allowed = /ja/i.test(zuchtzulassungLine.replace(/^Zuchtzulassung/i, ''));
  }
  setIf(result, 'hlp_slp', findValueForLabel(nonEmpty, 'HLP/SLP'));

  // --- Zucht ---
  const icoVal = findValueForLabel(nonEmpty, 'ICO');
  if (icoVal) result.ico = parseFloat(icoVal.replace(',', '.').replace('%', '').trim());

  // --- Tabellen ---
  result.genetic_diseases = extractSimpleTable(lines, 'Erbkrankheiten', ['Farben']);
  result.colors = extractSimpleTable(lines, 'Farben', ['Exterieur']).filter(
    (r) => r.label !== 'Fellfarbe'
  );

  const exteriorGenetic = parseExteriorGenetics(lines);
  result.exterior_genetics = exteriorGenetic;

  result.exterior_descriptive = extractSimpleTable(lines, 'Körperbau', ['Interieur', 'Mentalität']);
  result.temperament = extractSimpleTable(lines, 'Mentalität', ['Modbox', 'Zucht', 'Nachkommen']);

  // Bei "Begabung"-Disziplinen zeigt die Seite zunächst nur eine Kategorie
  // (z.B. "Western") offen an, gefolgt von Trainingszustand/Turnierpotenzial;
  // die übrigen Kategorien folgen erst danach hinter "Alle Disziplinen
  // anzeigen?". Diese Zwischenzeilen enthalten keine Prozent-Paare und
  // werden vom Gruppen-Erkenner automatisch übersprungen.
  result.disciplines = extractDisciplineGroups(lines);
  // Nur das Potenzial wird gespeichert, nicht der aktuelle Trainingsstand
  // ("current") - der wird in der Anzeige ohnehin nie gebraucht (siehe
  // percentGroupsHtml(..., true) in horseForm.js, immer mit
  // potentialOnly) und ändert sich durch bloßes Training im Spiel, ohne
  // dass sich am Pferd selbst (aus Zuchtsicht) etwas geändert hätte -
  // sonst meldete "Geändert: Eigenschaften" beim Speichern auch dann
  // etwas, wenn sich nur der Trainingsfortschritt seit der letzten
  // Erfassung erhöht hat.
  result.traits = potentialOnlyGroups(extractPercentGroupsByLabel(lines, 'Eigenschaften', 'Papiere'));

  result.tournament_potential = parseTournamentPotential(lines);
  result.pedigree = parsePedigree(lines, result.breed);

  // Noch unbenannte Fohlen heißen im Spiel schlicht "Unbekannt", zeigen
  // "Namen geben?" (ggf. mit Zuchtkürzel davor/danach), oder tragen noch
  // gar keinen eigenen Namen außer dem bloßen Zuchtkürzel selbst. In allen
  // Fällen wird statt des Platzhaltertexts ein Name aus den Eltern
  // gebildet, damit nicht mehrere Fohlen mit demselben Namen angelegt
  // werden (siehe Dopplungs-Erkennung beim Speichern). Die ersten beiden
  // Stammbaum-Einträge sind laut Spiel immer Vater und Mutter in dieser
  // Reihenfolge (siehe parsePedigree/PEDIGREE_SECTION_LABELS: "Eltern des
  // Vaters" kommt vor "Eltern der Mutter").
  const trimmedName = (result.name || '').trim();
  if (
    trimmedName === 'Unbekannt' ||
    /Namen geben\?/i.test(trimmedName) ||
    ZUCHTKUERZEL.includes(trimmedName)
  ) {
    const ancestors = result.pedigree.ancestors || [];
    const vater = ancestors[0]?.name || 'Unbekannt';
    const mutter = ancestors[1]?.name || 'Unbekannt';
    result.name = `Fohlen_${mutter} X ${vater}`;
  }

  return result;
}

function setIf(obj, key, value) {
  if (value !== null && value !== undefined && value !== '') obj[key] = value;
}

// Wandelt ein Datum im Spiel-Format "TT.MM.JJJJ" (z.B. bei "Geburtstag:
// 13.07.2024") in das ISO-Format "JJJJ-MM-TT" um, das die date-Spalte
// (horses.birthdate) sowie das <input type="date"> Formularfeld erwarten.
function parseGameDate(value) {
  if (!value) return null;
  const m = value.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})/);
  if (!m) return null;
  const [, day, month, year] = m;
  return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Sucht eine Zeile im Format "Label: Wert" (auch wenn danach noch Text auf
// derselben Zeile folgt, z.B. "Reinrassigkeit: 100.00 % Rasseanteile anzeigen?").
function findValueForLabel(nonEmptyLines, label) {
  const re = new RegExp('^' + escapeRegex(label) + '\\s*:\\s*(.+)$', 'i');
  for (const line of nonEmptyLines) {
    const m = line.match(re);
    if (m) return m[1].trim();
  }
  return null;
}

// Name/Alter/Geschlecht/Rasse/Reinrassigkeit stehen ohne Label direkt
// übereinander, kurz vor dem Link "Zum Pferd". Anker ist die Alterszeile
// ("19 Jahre, 10 Monate").
function extractHeaderBlock(lines) {
  const ageIdx = lines.findIndex((l) => /^\d+\s*Jahre?(,\s*\d+\s*Monate?)?$/i.test(l));
  if (ageIdx === -1) return {};

  let nameIdx = ageIdx - 1;
  while (nameIdx >= 0 && !lines[nameIdx]) nameIdx--;

  const out = {};
  // Bei eigenen Pferden hängt das Spiel direkt (ohne Leerzeichen) einen
  // "Ändern?"-Link an den Namen an, z.B. "4Leafs Prisma Secret
  // RoyaltyÄndern?" - wird beim Auslesen des Namens entfernt.
  if (nameIdx >= 0) out.name = lines[nameIdx].replace(/Ändern\?\s*$/, '').trim();

  const genderLine = lines[ageIdx + 1];
  if (genderLine && /^(Stute|Hengst|Wallach|Hengstfohlen|Stutfohlen|Fohlen)$/i.test(genderLine)) {
    out.gender = genderLine;
  }
  const breedLine = lines[ageIdx + 2];
  if (breedLine) out.breed = normalizeBreed(breedLine);

  const purebredLine = lines[ageIdx + 3] || '';
  const pm = purebredLine.match(/([\d.,]+)\s*%\s*Reinrassig/i);
  if (pm) out.purebred_pct = parseFloat(pm[1].replace(',', '.'));

  return out;
}

// Extrahiert Tab- (oder Mehrfach-Leerzeichen-) getrennte "Label / Wert"
// Zeilen zwischen einer Start-Überschrift und einer der End-Überschriften.
function extractSimpleTable(lines, startLabel, endLabels) {
  const startIdx = lines.indexOf(startLabel);
  if (startIdx === -1) return [];
  const rows = [];
  for (let i = startIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (endLabels.includes(line)) break;
    if (!line) continue;
    const parts = line.split(/\t+| {2,}/).map((p) => p.trim()).filter(Boolean);
    if (parts.length === 2) {
      rows.push({ label: parts[0], value: parts[1] });
    } else if (parts.length === 1 && rows.length > 0) {
      // z.B. eine weitere Überschrift ohne Tabellenzeile -> Tabelle beenden
      break;
    }
  }
  return rows;
}

// Jedes Körperteil hat einen Genotyp aus 16 Zeichen (2 Gruppen zu je 4
// zweistelligen Allel-Kürzeln, insgesamt 8+8 Buchstaben, getrennt durch
// "|"). Im Optimalfall sind die ersten 8 Buchstaben groß (H) und die
// letzten 8 klein (h) - gezählt wird, wie viele davon tatsächlich passen.
// Das entspricht genau der Punktzahl, die das Spiel selbst als "X/16"
// anzeigt (gegen mehrere echte Beispiele geprüft) - wird hier aber immer
// selbst berechnet, weil die mobile Kopiervariante des Spiels weder die
// einzelnen "X/16"-Werte noch die Gesamtzeile ("141/224 62.95%") enthält.
function computeExteriorScore(genotype) {
  const parts = (genotype || '').split('|').map((s) => s.replace(/\s+/g, ''));
  if (parts.length !== 2 || parts[0].length !== 8 || parts[1].length !== 8) return null;
  const front = [...parts[0]].filter((c) => c === 'H').length;
  const back = [...parts[1]].filter((c) => c === 'h').length;
  return front + back;
}

// Die genetische Exterieur-Tabelle hat 2-3 Spalten (Körperteil / Genotyp /
// ggf. die vom Spiel mitgelieferte Punktzahl - wird ignoriert, siehe oben).
function parseExteriorGenetics(lines) {
  const startIdx = lines.indexOf('Exterieur');
  if (startIdx === -1) return { rows: [], overall: null };
  const rows = [];
  for (let i = startIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    if (line === 'Leistung' || line === 'Körperbau' || line === 'Disziplin') break;
    if (/^\d+\/\d+\s+[\d.,]+\s*%$/.test(line)) continue; // vom Spiel mitgelieferte Gesamtzeile, wird selbst berechnet
    const parts = line.split(/\t+/).map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2 && parts[1].includes('|')) {
      rows.push({ label: parts[0], genotype: parts[1] });
    }
  }

  let totalScore = 0;
  let totalMax = 0;
  for (const row of rows) {
    const score = computeExteriorScore(row.genotype);
    if (score === null) continue;
    row.score = `${score}/16`;
    totalScore += score;
    totalMax += 16;
  }
  const overall = totalMax > 0
    ? { score: `${totalScore}/${totalMax}`, percent: Math.round((totalScore / totalMax) * 10000) / 100 }
    : null;

  return { rows, overall };
}

// Sucht die erste Zeile mit exaktem Wert ab einem Startindex, oder -1.
function findLineIndex(lines, label, fromIdx = 0) {
  for (let i = fromIdx; i < lines.length; i++) {
    if (lines[i] === label) return i;
  }
  return -1;
}

// Disziplinen und Eigenschaften bestehen aus Gruppen (z.B. "Western",
// "Grundlagen"): eine Zeile ohne folgende Prozentwerte ist eine Gruppen-
// überschrift, eine Zeile gefolgt von zwei "NN %" Zeilen ist ein Eintrag
// mit aktuellem Wert und Potenzial. Manche Einträge (z.B. Gangarten, die
// das Pferd noch nicht "kann", oder die über "Alle Disziplinen anzeigen?"
// nachgeladenen Kategorien) zeigt das Spiel dagegen nur mit einem
// einzigen Prozentwert (Potenzial) an - auch das wird hier erkannt, statt
// diese Einträge komplett zu verlieren.
function extractPercentGroups(lines, startIdx, endIdx) {
  const percentRe = /^\d+(\.\d+)?\s*%$/;
  const result = {};
  let currentGroup = null;

  for (let i = startIdx; i < endIdx; i++) {
    const line = lines[i];
    if (!line) continue;
    const p1 = lines[i + 1];
    const p2 = lines[i + 2];
    if (p1 && percentRe.test(p1) && p2 && percentRe.test(p2)) {
      if (!currentGroup) currentGroup = 'Allgemein';
      (result[currentGroup] ||= []).push({ name: line, current: parseFloat(p1), potential: parseFloat(p2) });
      i += 2;
    } else if (p1 && percentRe.test(p1)) {
      if (!currentGroup) currentGroup = 'Allgemein';
      (result[currentGroup] ||= []).push({ name: line, current: null, potential: parseFloat(p1) });
      i += 1;
    } else {
      currentGroup = line;
    }
  }
  return result;
}

// Entfernt "current" (aktueller Trainingsstand) aus jedem Eintrag eines
// extractPercentGroups-Ergebnisses, behält nur { name, potential } - siehe
// result.traits in parseHorseText.
function potentialOnlyGroups(groups) {
  const out = {};
  for (const [group, entries] of Object.entries(groups)) {
    out[group] = entries.map(({ name, potential }) => ({ name, potential }));
  }
  return out;
}

// Einfacher Fall (Eigenschaften): ein zusammenhängender Bereich zwischen
// zwei Überschriften, ohne Lücken dazwischen.
function extractPercentGroupsByLabel(lines, startLabel, endLabel) {
  const startIdx = lines.indexOf(startLabel);
  if (startIdx === -1) return {};
  const endIdxFound = findLineIndex(lines, endLabel, startIdx + 1);
  const endIdx = endIdxFound === -1 ? lines.length : endIdxFound;
  return extractPercentGroups(lines, startIdx + 1, endIdx);
}

// Disziplinen sind ein Sonderfall: das Spiel zeigt zunächst nur eine
// Kategorie (z.B. "Western") offen an, gefolgt von "Trainingszustand" und
// "Turnierpotenzial" (die einen eigenen Parser haben, s.u.
// parseTournamentPotential); die übrigen Kategorien folgen danach hinter
// "Alle Disziplinen anzeigen?". Der Trainingszustand/Turnierpotenzial-
// Block dazwischen wird hier bewusst übersprungen statt am Stück
// durchgescannt, da er selbst einzelne Prozentwerte enthält (z.B.
// "Fitness: 99 %"), die sonst fälschlich als Disziplinen-Einträge
// landen würden.
function extractDisciplineGroups(lines) {
  const startIdx = lines.indexOf('Disziplin');
  if (startIdx === -1) return {};
  const eigenschaftenIdx = findLineIndex(lines, 'Eigenschaften', startIdx + 1);
  const finalEndIdx = eigenschaftenIdx === -1 ? lines.length : eigenschaftenIdx;

  const trainingszustandIdx = findLineIndex(lines, 'Trainingszustand', startIdx + 1);
  const turnierpotenzialIdx = findLineIndex(lines, 'Turnierpotenzial', startIdx + 1);
  const junkCandidates = [trainingszustandIdx, turnierpotenzialIdx].filter((i) => i !== -1 && i < finalEndIdx);
  const junkStart = junkCandidates.length ? Math.min(...junkCandidates) : finalEndIdx;

  const showAllIdx = findLineIndex(lines, 'Alle Disziplinen anzeigen?', junkStart);
  const resumeIdx = showAllIdx !== -1 && showAllIdx < finalEndIdx ? showAllIdx + 1 : null;

  const result = extractPercentGroups(lines, startIdx + 1, junkStart);
  if (resumeIdx !== null) {
    const rest = extractPercentGroups(lines, resumeIdx, finalEndIdx);
    for (const [group, entries] of Object.entries(rest)) {
      result[group] = result[group] ? [...result[group], ...entries] : entries;
    }
  }
  return result;
}

function parseTournamentPotential(lines) {
  const startIdx = lines.indexOf('Turnierpotenzial');
  if (startIdx === -1) return {};
  const result = {};
  const knownLabels = ['Begabung', 'Disziplinen', 'Gesamtpotenzial', 'Grundlagen'];
  for (let i = startIdx + 1; i < Math.min(startIdx + 6, lines.length); i++) {
    const line = lines[i];
    if (!line) continue;
    const parts = line.split('\t');
    for (const part of parts) {
      const m = part.match(/^([^:]+):\s*(.+)$/);
      if (m && knownLabels.includes(m[1].trim())) {
        result[m[1].trim()] = m[2].trim();
      }
    }
    if (line === 'Erfahrung' && lines[i + 1] && /%$/.test(lines[i + 1])) {
      result['Erfahrung'] = lines[i + 1];
      break;
    }
  }
  return result;
}

// Beim Kopieren von der mobilen Ansicht liefert das Spiel (anders als am
// Desktop) benannte Abschnittsüberschriften für die Vorfahren, die erst
// nach Klick auf "Großeltern/Urgroßeltern anzeigen?" überhaupt im Text
// auftauchen. Diese Überschriften werden beim Einlesen übersprungen (siehe
// unten), damit sie nicht fälschlich als Pferdename interpretiert werden -
// die Vorfahren selbst werden aber unabhängig von der Kopierquelle
// (Handy/Desktop) einheitlich als einfache Reihenfolge in "ancestors"
// gespeichert, damit beide Varianten identisch abgelegt und dargestellt
// werden.
const PEDIGREE_SECTION_LABELS = new Set([
  'Eltern des Vaters',
  'Eltern der Mutter',
  'Eltern des Großvaters väterlicherseits',
  'Eltern der Großmutter väterlicherseits',
  'Eltern des Großvaters mütterlicherseits',
  'Eltern der Großmutter mütterlicherseits',
]);

function parsePedigree(lines, mainBreed) {
  // Anker ist "Besitzhistorie", nicht "Stammbaum": beim Kopieren von der
  // mobilen Ansicht fehlt die Überschrift "Stammbaum" komplett, während
  // "Besitzhistorie" in beiden Varianten unmittelbar davor steht.
  let startIdx = lines.indexOf('Besitzhistorie');
  if (startIdx === -1) {
    startIdx = lines.indexOf('Stammbaum');
    if (startIdx === -1) return { ancestors: [], sections: null };
  }
  let endIdx = lines.length;
  for (let i = startIdx + 1; i < lines.length; i++) {
    if (lines[i] === 'Exterieur' || lines[i] === 'Körperbau') {
      endIdx = i;
      break;
    }
  }
  // Bei einem bereits gekauften/verkauften Pferd listet "Besitzhistorie"
  // VOR dem eigentlichen Stammbaum noch echte Besitzwechsel-Zeilen auf
  // (Tab-getrennt: Datum/Uhrzeit, Name, Transaktionsart wie "Privatkauf")
  // - ohne diese rauszufiltern, wuerde die erste solche Zeile faelschlich
  // als "das Pferd selbst" gelesen (siehe sawSelf unten) und der komplette
  // Stammbaum (inkl. Vater/Mutter) um einen Eintrag verschoben landen
  // (Bugfix, Nutzerfeedback: Krone-Abzeichen erschien faelschlich trotz
  // bereits vorhandenem Sohn, weil dessen gespeicherter "Vater"-Name in
  // Wahrheit diese Kauf-Zeile war). "Stammbaum" selbst (Desktop-
  // Navigationspunkt) wird ebenfalls ueberall rausgefiltert, nicht nur
  // direkt nach der Ueberschrift, aus demselben Grund.
  const segment = lines.slice(startIdx + 1, endIdx)
    .filter(Boolean)
    .filter((l) => l !== 'Stammbaum')
    .filter((l) => !/^\d{1,2}\.\d{1,2}\.\d{4},\s*\d{1,2}:\d{2}\t/.test(l))
    // Tabellenkopf der Besitzhistorie ("Datum<TAB>User<TAB>Erhalten durch"):
    // das Spiel liefert ihn inzwischen mit. Ohne Filter wuerde er als Name des
    // Pferdes selbst gelesen und der ganze Stammbaum um eine Zeile verschoben
    // (Name und Rasse aller Vorfahren erscheinen vertauscht).
    .filter((l) => !/^Datum\s*\t/.test(l));

  const ancestors = [];
  let current = null;
  let sawSelf = false;
  let lastEntry = null;

  for (const line of segment) {
    if (PEDIGREE_SECTION_LABELS.has(line)) {
      current = null;
      continue;
    }
    if (/anzeigen\?$/.test(line)) continue;

    const potMatch = line.match(/^Potential:\s*(\d+)$/);
    if (potMatch) {
      // "Potential: N" folgt erst NACH Name+Rasse, current wurde also
      // bereits übernommen - daher an den zuletzt hinzugefügten Eintrag
      // hängen, nicht an "current".
      if (lastEntry) lastEntry.potential = parseInt(potMatch[1], 10);
      continue;
    }
    if (/^Diff\.-GP Eltern:/.test(line)) continue;

    // "Unbekannt" steht für sich allein für EIN unbekanntes Pferd mit
    // derselben Rasse wie das Pferd selbst (ohne eigene Rasse-Zeile im
    // Text, anders als benannte Vorfahren). Taucht "Unbekannt" mehrfach
    // hintereinander auf, sind das ebenso viele eigenständige unbekannte
    // Vorfahren (z.B. beide Eltern eines Großelternteils unbekannt).
    //
    // Ausnahme: ist das Pferd SELBST noch unbenannt (ein Fohlen ohne
    // eigenen Namen, "sawSelf" also noch false), steht "Unbekannt" NICHT
    // für sich allein, sondern hat - anders als ein unbekannter Vorfahre -
    // trotzdem eine eigene Rasse-Zeile danach (z.B. "Unbekannt" gefolgt
    // von "American Paint Horse"). Würde man diese Zeile hier wie einen
    // unbekannten Vorfahren einfach überspringen, würde die nachfolgende
    // Rasse-Zeile fälschlich als NAME des ersten echten Vorfahren gelesen
    // und dadurch die Name/Rasse-Zuordnung alle nachfolgenden Vorfahren um
    // eine Zeile verschieben (Name und Rasse erscheinen dann vertauscht).
    if (line === 'Unbekannt' && !current) {
      if (!sawSelf) {
        current = { name: line };
        continue;
      }
      const entry = { name: 'Unbekannt', breed: mainBreed || 'Unbekannt' };
      ancestors.push(entry);
      lastEntry = entry;
      continue;
    }

    if (!current) {
      current = { name: line };
    } else if (!current.breed) {
      current.breed = normalizeBreed(line);
      if (!sawSelf) {
        // Der allererste vollständige Name+Rasse-Eintrag ist das Pferd
        // selbst, nicht sein Vorfahre.
        sawSelf = true;
      } else {
        ancestors.push(current);
      }
      lastEntry = current;
      current = null;
    }
  }

  return { ancestors, sections: null };
}

// --- Bewertungsskalen für Exterieur (Körperbau) und Interieur (Mentalität) ---
//
// Exterieur folgt einer symmetrischen 9-stufigen Skala um "exzellent" (Mitte)
// herum: exzellent=1, gut=2, passabel=3, "zu X"=4, "viel zu X"=5 (bzw.
// eigene Begriffe wie Speckhals/Hirschhals). Reihenfolge der Prüfung ist
// wichtig: spezifischere/extremere Begriffe zuerst, sonst würde z.B.
// "viel zu klein" schon bei der Prüfung auf "zu klein" (4) hängen bleiben.
// "hoch" wird bei Beugung (z.B. "zu hoher Halsansatz") zu "hoh-" (das
// zweite "c" fällt weg) - "hoh" deckt das zusätzlich zur unveränderten
// Form ab. "eng" fehlte bisher komplett (z.B. "Zu enge Brust"), dadurch
// wurden solche Zeilen von averageScore() stillschweigend übersprungen
// statt als schlechter Wert gezählt - hat den Ext-Durchschnitt künstlich
// zu gut aussehen lassen.
const EXTERIOR_TERM_SCORES = [
  [/viel zu (klein|groß|tief|hoch|hoh|flach|steil|schmal|breit|eng|kurz|lang|weich|hart)/i, 5],
  [/starker (unterbiss|überbiss|senkrücken|karpfenrücken)/i, 5],
  [/speckhals|hirschhals|zeheneng|zehenweit/i, 5],
  [/zu (klein|groß|tief|hoch|hoh|flach|steil|schmal|breit|eng|kurz|lang|weich|hart)/i, 4],
  [/unterbiss|überbiss|senkrücken|karpfenrücken|schwanenhals|dicker hals|bodeneng|bodenweit/i, 4],
  [/passab/i, 3],
  [/exzellent/i, 1],
  [/\bgut/i, 2],
];

// Interieur: Exzellent=1, Gut=2, In Ordnung=3, Schlecht=4 (vom Nutzer vorgegeben).
const TEMPERAMENT_TERM_SCORES = [
  [/exzellent/i, 1],
  [/ordnung/i, 3],
  [/schlecht/i, 4],
  [/\bgut/i, 2],
];

function scoreTerm(text, table) {
  if (!text) return null;
  for (const [re, score] of table) {
    if (re.test(text)) return score;
  }
  return null;
}

function scoreExteriorTerm(text) {
  return scoreTerm(text, EXTERIOR_TERM_SCORES);
}

function scoreTemperamentTerm(text) {
  return scoreTerm(text, TEMPERAMENT_TERM_SCORES);
}

// Durchschnitt über eine Liste von {label, value}-Zeilen, anhand einer
// Bewertungsfunktion, die den Textwert in eine Zahl übersetzt. Zeilen, die
// sich keinem bekannten Begriff zuordnen lassen, werden ignoriert.
function averageScore(rows, scoreFn) {
  if (!rows || !rows.length) return null;
  const scores = rows.map((r) => scoreFn(r.value)).filter((s) => s !== null && s !== undefined);
  if (!scores.length) return null;
  return scores.reduce((a, b) => a + b, 0) / scores.length;
}

// Wandelt einen Bruch-Score wie "10/16" in einen Prozentwert um.
function fractionToPercent(scoreStr) {
  const m = /^(\d+)\s*\/\s*(\d+)$/.exec(scoreStr || '');
  if (!m) return null;
  return (parseInt(m[1], 10) / parseInt(m[2], 10)) * 100;
}

// Wenn ein Locus nicht getestet ist, lässt sich daraus trotzdem manchmal ein
// Mindestbestand ableiten - aus der sichtbaren Fellfarbe, aus der Notiz
// oder (nur bei Sooty) aus dem Namen. Nur eindeutige Begriffe werden
// ausgewertet - "Pinto" z.B. bleibt bewusst unberücksichtigt, da es für
// Overo, Splashed, Tobiano oder Sabino stehen kann und sich nicht sicher
// einem einzelnen Gen zuordnen lässt.
//
// Reihenfolge ist wichtig: spezifischere Begriffe zuerst, damit z.B.
// "Schwarzbraun"/"Wildbraun" nicht fälschlich die generische "Braun"-Regel
// auslösen, und "Varnish Roan" nicht als das separate cKit-Gen "Roan"
// erkannt wird. Jeder Treffer entfernt seinen Text aus der Arbeitskopie.
const PHENOTYPE_GENE_HINTS = [
  // Mehrwort-Kombinationsnamen IMMER zuerst prüfen, vor allen Basisfarben-/
  // Verdünnungs-Einzelmustern weiter unten - und innerhalb dieser Gruppe
  // immer die längeren/spezifischeren Namen vor den kürzeren, in denen sie
  // enthalten sind (z.B. "Sealbrown Cream Dun" vor "Sealbrown Cream" vor
  // "Sealbrown"). Sonst würde das kürzere Muster schon einen Teil des
  // Textes konsumieren, bevor die spezifischere Kombination geprüft wird,
  // und diese würde nie mehr (oder nur unvollständig) zutreffen.
  //
  // "Classic Dun" ist im Spiel doppeldeutig: in der einfachen
  // Aufhellungs-Tabelle steht es für Bay+Dun, in der Tabelle der
  // doppelten Aufhellungen dagegen für Black+Dun+Champagne. Da sich das
  // allein am Namen nicht unterscheiden lässt, wird hier bewusst nur Dun
  // abgeleitet (auf Nummer sicher) - Extension/Agouti/Champagne bleiben
  // offen und sollen stattdessen aus getesteten Loci bzw. der Notiz
  // kommen. Die eindeutigen 3-Wort-Varianten "Classic Dun Cream"/"Classic
  // Dun Pearl" (nur bei Basis Black dokumentiert) sind davon nicht
  // betroffen und werden vollständig aufgelöst.
  // "Gold" ist doppeldeutig: allein bzw. als "Gold Champagne" bedeutet es
  // Chestnut+Champagne (siehe unten), als "Gold Chestnut"/"Gold Bay" ist
  // es dagegen nur eine Schattierung (Helligkeitsstufe) OHNE Champagne -
  // diese beiden Faelle muessen daher zuerst abgefangen werden, sonst
  // wuerde faelschlich Champagne abgeleitet.
  { pattern: /\bgold chestnut\b/i, label: 'Gold Chestnut (Schattierung, keine Champagne)', hints: [] },
  { pattern: /\bgold bay\b/i, label: 'Gold Bay (Schattierung, keine Champagne)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Agouti', allele: 'A1' }] },
  { pattern: /\bgold dun cream\b/i, label: 'Gold Dun Cream (Chestnut-Dun-Champagne-Cream)', hints: [{ locus: 'Dun', allele: 'D' }, { locus: 'Champagne', allele: 'Ch' }, { locus: 'Cream', allele: 'Cr' }] },
  { pattern: /\bgold dun pearl\b/i, label: 'Gold Dun Pearl (Chestnut-Dun-Champagne-Pearl)', hints: [{ locus: 'Dun', allele: 'D' }, { locus: 'Champagne', allele: 'Ch' }, { locus: 'Cream', allele: 'plpl' }] },
  { pattern: /\bamber dun cream\b/i, label: 'Amber Dun Cream (Bay-Dun-Champagne-Cream)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Agouti', allele: 'A1' }, { locus: 'Dun', allele: 'D' }, { locus: 'Champagne', allele: 'Ch' }, { locus: 'Cream', allele: 'Cr' }] },
  { pattern: /\bamber dun pearl\b/i, label: 'Amber Dun Pearl (Bay-Dun-Champagne-Pearl)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Agouti', allele: 'A1' }, { locus: 'Dun', allele: 'D' }, { locus: 'Champagne', allele: 'Ch' }, { locus: 'Cream', allele: 'plpl' }] },
  { pattern: /\bsable dun cream\b/i, label: 'Sable Dun Cream (Sealbrown-Dun-Champagne-Cream)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Agouti', allele: 'At' }, { locus: 'Dun', allele: 'D' }, { locus: 'Champagne', allele: 'Ch' }, { locus: 'Cream', allele: 'Cr' }] },
  { pattern: /\bsable dun pearl\b/i, label: 'Sable Dun Pearl (Sealbrown-Dun-Champagne-Pearl)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Agouti', allele: 'At' }, { locus: 'Dun', allele: 'D' }, { locus: 'Champagne', allele: 'Ch' }, { locus: 'Cream', allele: 'plpl' }] },
  { pattern: /\bsealbrown cream dun\b/i, label: 'Sealbrown Cream Dun (Sealbrown-Dun-doppel-Cream/Cream+Pearl)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Agouti', allele: 'At' }, { locus: 'Dun', allele: 'D' }, { locus: 'Cream', allele: 'CrCr' }], ambiguousCream: true },
  { pattern: /\bsealbrown cream champagne\b/i, label: 'Sealbrown Cream Champagne (Sealbrown-Champagne-doppel-Cream/Cream+Pearl)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Agouti', allele: 'At' }, { locus: 'Champagne', allele: 'Ch' }, { locus: 'Cream', allele: 'CrCr' }], ambiguousCream: true },
  { pattern: /\bclassic dun cream\b/i, label: 'Classic Dun Cream (Black-Dun-Champagne-doppel-Cream/Cream+Pearl)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Dun', allele: 'D' }, { locus: 'Champagne', allele: 'Ch' }, { locus: 'Cream', allele: 'CrCr' }], ambiguousCream: true },
  { pattern: /\bclassic dun pearl\b/i, label: 'Classic Dun Pearl (Black-Dun-Champagne-Pearl)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Dun', allele: 'D' }, { locus: 'Champagne', allele: 'Ch' }, { locus: 'Cream', allele: 'plpl' }] },
  { pattern: /\bsmoky brown dun\b/i, label: 'Smoky Brown Dun (Sealbrown-Dun-Cream)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Agouti', allele: 'At' }, { locus: 'Dun', allele: 'D' }, { locus: 'Cream', allele: 'Cr' }] },
  { pattern: /\bsmoky cream dun\b/i, label: 'Smoky Cream Dun (Black-Dun-doppel-Cream/Cream+Pearl)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Dun', allele: 'D' }, { locus: 'Cream', allele: 'CrCr' }], ambiguousCream: true },
  { pattern: /\bpearl bay dun\b/i, label: 'Pearl Bay Dun (Bay-Dun-Pearl)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Agouti', allele: 'A1' }, { locus: 'Dun', allele: 'D' }, { locus: 'Cream', allele: 'plpl' }] },
  { pattern: /\bpearl brown dun\b/i, label: 'Pearl Brown Dun (Sealbrown-Dun-Pearl)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Agouti', allele: 'At' }, { locus: 'Dun', allele: 'D' }, { locus: 'Cream', allele: 'plpl' }] },
  { pattern: /\bpearl black dun\b/i, label: 'Pearl Black Dun (Black-Dun-Pearl)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Dun', allele: 'D' }, { locus: 'Cream', allele: 'plpl' }] },
  { pattern: /\bwild dunskin\b/i, label: 'Wild Dunskin (Wildbay-Dun-Cream)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Agouti', allele: 'Ap' }, { locus: 'Dun', allele: 'D' }, { locus: 'Cream', allele: 'Cr' }] },

  { pattern: /\bsealbrown cream\b/i, label: 'Sealbrown Cream (Sealbrown-doppel-Cream/Cream+Pearl)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Agouti', allele: 'At' }, { locus: 'Cream', allele: 'CrCr' }], ambiguousCream: true },
  { pattern: /\bsmoky brown\b/i, label: 'Smoky Brown (Sealbrown-Cream)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Agouti', allele: 'At' }, { locus: 'Cream', allele: 'Cr' }] },
  { pattern: /\bsmoky black\b/i, label: 'Smoky Black (Black-Cream)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Cream', allele: 'Cr' }] },
  { pattern: /\bsmoky cream\b/i, label: 'Smoky Cream (Black-doppel-Cream/Cream+Pearl)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Cream', allele: 'CrCr' }], ambiguousCream: true },
  { pattern: /\bclassic dun\b/i, label: 'Classic Dun (Bay-Dun, mehrdeutig - siehe getestete Loci/Notiz)', hints: [{ locus: 'Dun', allele: 'D' }] },
  { pattern: /\bsmoky grulla\b/i, label: 'Smoky Grulla (Black-Dun-Cream)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Dun', allele: 'D' }, { locus: 'Cream', allele: 'Cr' }] },

  { pattern: /\bdunalino\b/i, label: 'Dunalino (Chestnut-Dun-Cream)', hints: [{ locus: 'Dun', allele: 'D' }, { locus: 'Cream', allele: 'Cr' }] },
  { pattern: /\bgold dun\b/i, label: 'Gold Dun (Chestnut-Dun-Champagne)', hints: [{ locus: 'Dun', allele: 'D' }, { locus: 'Champagne', allele: 'Ch' }] },
  { pattern: /\bgold cream\b/i, label: 'Gold Cream (Chestnut-Champagne-Cream)', hints: [{ locus: 'Champagne', allele: 'Ch' }, { locus: 'Cream', allele: 'Cr' }] },
  { pattern: /\bapricot dun\b/i, label: 'Apricot Dun (Chestnut-Dun-Pearl)', hints: [{ locus: 'Dun', allele: 'D' }, { locus: 'Cream', allele: 'plpl' }] },
  { pattern: /\bgold pearl\b/i, label: 'Gold Pearl (Chestnut-Champagne-Pearl)', hints: [{ locus: 'Champagne', allele: 'Ch' }, { locus: 'Cream', allele: 'plpl' }] },
  { pattern: /\bcremello dun\b/i, label: 'Cremello Dun (Chestnut-Dun-doppel-Cream/Cream+Pearl)', hints: [{ locus: 'Dun', allele: 'D' }, { locus: 'Cream', allele: 'CrCr' }], ambiguousCream: true },
  { pattern: /\bcremello champagne\b/i, label: 'Cremello Champagne (Chestnut-Champagne-doppel-Cream/Cream+Pearl)', hints: [{ locus: 'Champagne', allele: 'Ch' }, { locus: 'Cream', allele: 'CrCr' }], ambiguousCream: true },
  { pattern: /\bdunskin\b/i, label: 'Dunskin (Bay-Dun-Cream)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Agouti', allele: 'A1' }, { locus: 'Dun', allele: 'D' }, { locus: 'Cream', allele: 'Cr' }] },
  { pattern: /\bamber dun\b/i, label: 'Amber Dun (Bay-Dun-Champagne)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Agouti', allele: 'A1' }, { locus: 'Dun', allele: 'D' }, { locus: 'Champagne', allele: 'Ch' }] },
  { pattern: /\bamber cream\b/i, label: 'Amber Cream (Bay-Champagne-Cream)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Agouti', allele: 'A1' }, { locus: 'Champagne', allele: 'Ch' }, { locus: 'Cream', allele: 'Cr' }] },
  // Wie Perlino/Cremello/Smoky Cream (Nutzer-Korrektur): "Perlino
  // Champagne" ist genauso mehrdeutig zwischen doppeltem Cream (CrCr)
  // und Cream+Pearl (Cr+pl) - visuell nicht unterscheidbar. NICHT
  // plpl (reines Pearl, ohne Cream) - das gilt laut Nutzer nur für
  // Namen, die "Pearl"/"Apricot" tatsächlich enthalten (siehe unten).
  { pattern: /\bperlino champagne\b/i, label: 'Perlino Champagne (Bay-Champagne-doppel-Cream/Cream+Pearl)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Agouti', allele: 'A1' }, { locus: 'Champagne', allele: 'Ch' }, { locus: 'Cream', allele: 'CrCr' }], ambiguousCream: true },
  { pattern: /\bsable dun\b/i, label: 'Sable Dun (Sealbrown-Dun-Champagne)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Agouti', allele: 'At' }, { locus: 'Dun', allele: 'D' }, { locus: 'Champagne', allele: 'Ch' }] },
  { pattern: /\bsable cream\b/i, label: 'Sable Cream (Sealbrown-Champagne-Cream)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Agouti', allele: 'At' }, { locus: 'Champagne', allele: 'Ch' }, { locus: 'Cream', allele: 'Cr' }] },
  { pattern: /\bsable pearl\b/i, label: 'Sable Pearl (Sealbrown-Champagne-Pearl)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Agouti', allele: 'At' }, { locus: 'Champagne', allele: 'Ch' }, { locus: 'Cream', allele: 'plpl' }] },
  { pattern: /\bclassic cream\b/i, label: 'Classic Cream (Black-Champagne-Cream)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Champagne', allele: 'Ch' }, { locus: 'Cream', allele: 'Cr' }] },
  { pattern: /\bclassic pearl\b/i, label: 'Classic Pearl (Black-Champagne-Pearl)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Champagne', allele: 'Ch' }, { locus: 'Cream', allele: 'plpl' }] },

  // Basisfarbe + Verdünnung: diese Namen setzen laut MDR-Farbvererbung
  // zwingend bestimmte Allele voraus.
  { pattern: /grulla/i, label: 'Grulla', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Dun', allele: 'D' }] },
  { pattern: /wildbay|wildbraun/i, label: 'Wildbay', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Agouti', allele: 'Ap' }] },
  { pattern: /sealbrown|schwarzbraun|\bbrown\b/i, label: 'Sealbrown/Brown', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Agouti', allele: 'At' }] },
  { pattern: /\b(bay|braun)\b/i, label: 'Bay', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Agouti', allele: 'A1' }] },

  // Cream-Kombinationsnamen: einfache (Crcr) und doppelte (CrCr) Aufhellung
  // sind unterschiedliche Namen, daher je Basisfarbe eigene Einträge statt
  // sich auf das allgemeine "Cream"-Muster zu verlassen (das nur die
  // einfache Aufhellung abbildet). Die "doppelte" Aufhellung (Cremello/
  // Perlino/Smoky Cream/...) sieht aber optisch identisch aus, egal ob
  // das Pferd reinerbig CrCr ist ODER je 1x Cream UND Pearl (Cr+pl,
  // dasselbe Cream-Aufhellungs-Aussehen wie CrCr) trägt. Standardmäßig
  // wird deshalb weiterhin CrCr (reinerbig) abgeleitet - nur wenn ein
  // Elternteil selbst nachweislich pl trägt (einfach ODER reinerbig, ob
  // getestet oder abgeleitet, siehe parentsMightHavePearl in
  // horseForm.js), könnte das zweite "Cr" tatsächlich ein "pl" sein;
  // "ambiguousCream: true" markiert genau diese Einträge, damit
  // inferGeneticHintsFromPhenotype dann auf das vorsichtigere "Cr"
  // (mindestens 1x, nicht zwingend reinerbig) herunterstuft.
  { pattern: /\bpalomino\b/i, label: 'Palomino (Chestnut-Cream)', hints: [{ locus: 'Cream', allele: 'Cr' }] },
  { pattern: /\bcremello\b/i, label: 'Cremello (Chestnut-doppel-Cream/Cream+Pearl)', hints: [{ locus: 'Cream', allele: 'CrCr' }], ambiguousCream: true },
  { pattern: /\bbuckskin\b/i, label: 'Buckskin (Bay-Cream)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Agouti', allele: 'A1' }, { locus: 'Cream', allele: 'Cr' }] },
  { pattern: /\bperlino\b/i, label: 'Perlino (Bay-doppel-Cream/Cream+Pearl)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Agouti', allele: 'A1' }, { locus: 'Cream', allele: 'CrCr' }], ambiguousCream: true },
  { pattern: /smoky/i, label: 'Smoky', hints: [{ locus: 'Cream', allele: 'Cr' }] },

  // Champagne-Kombinationsnamen: der Name kombiniert Basisfarbe +
  // Champagne, daher immer beide Loci mit ableiten. "Classic Dun" wird
  // oben bereits vorher abgefangen, sonst würde es hier fälschlich als
  // Champagne statt als Dun erkannt.
  { pattern: /\bsable\b/i, label: 'Sable (Sealbrown-Champagne)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Agouti', allele: 'At' }, { locus: 'Champagne', allele: 'Ch' }] },
  { pattern: /\bgold\b/i, label: 'Gold (Chestnut-Champagne)', hints: [{ locus: 'Champagne', allele: 'Ch' }] },
  { pattern: /\bamber\b/i, label: 'Amber (Bay-Champagne)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Agouti', allele: 'A1' }, { locus: 'Champagne', allele: 'Ch' }] },
  { pattern: /\bclassic\b/i, label: 'Classic (Black-Champagne)', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Champagne', allele: 'Ch' }] },

  // Muster, Scheckungen und sonstige Merkmale (volle Begriffe).
  { pattern: /varnish roan/i, label: 'Varnish Roan', hints: [{ locus: 'Appaloosa', allele: 'Lp' }] },
  { pattern: /\bchampagne\b/i, label: 'Champagne', hints: [{ locus: 'Champagne', allele: 'Ch' }] },
  { pattern: /\broan\b/i, label: 'Roan', hints: [{ locus: 'KIT', allele: 'Rn' }] },
  { pattern: /\btovero\b/i, label: 'Tovero (Tobiano + Overo)', hints: [{ locus: 'KIT', allele: 'To' }, { locus: 'Overo', allele: 'O' }] },
  { pattern: /\btobiano\b/i, label: 'Tobiano', hints: [{ locus: 'KIT', allele: 'To' }] },
  { pattern: /\bsabino\b/i, label: 'Sabino', hints: [{ locus: 'KIT', allele: 'Sb' }] },
  { pattern: /\bovero\b/i, label: 'Overo', hints: [{ locus: 'Overo', allele: 'O' }] },
  { pattern: /\bsplashed\b/i, label: 'Splashed White', hints: [{ locus: 'Splashed', allele: 'SPL' }] },
  { pattern: /\bsilver\b/i, label: 'Silver', hints: [{ locus: 'Extension', allele: 'E' }, { locus: 'Silver', allele: 'Z' }] },
  { pattern: /\bpangare\b/i, label: 'Pangare', hints: [{ locus: 'Pangare', allele: 'Pa' }] },
  { pattern: /\bdun\b/i, label: 'Dun', hints: [{ locus: 'Dun', allele: 'D' }] },
  { pattern: /\bcream\b/i, label: 'Cream', hints: [{ locus: 'Cream', allele: 'Cr' }] },
  // Pearl zeigt sich sichtbar nur reinerbig (plpl) - wenn der Name also
  // "Pearl"/"Apricot" lautet, ist das Gen doppelt vorhanden, nicht nur
  // einfach getragen.
  { pattern: /\b(pearl|apricot)\b/i, label: 'Pearl', hints: [{ locus: 'Cream', allele: 'plpl' }] },
  { pattern: /flaxentr[äa]ger/i, label: 'Flaxenträger', hints: [{ locus: 'Flaxen', allele: 'fl' }] },
  { pattern: /\bflaxen\b/i, label: 'Flaxen', hints: [{ locus: 'Flaxen', allele: 'flfl' }] },
  { pattern: /\bsooty\b/i, label: 'Sooty', hints: [{ locus: 'Sooty', allele: 'sty' }] },
  { pattern: /\brabicano\b/i, label: 'Rabicano', hints: [{ locus: 'Rabicano', allele: 'rc' }] },
  { pattern: /\bgrey\b/i, label: 'Grey', hints: [{ locus: 'Grey', allele: 'G' }] },
  { pattern: /\b(leopard|fewspot|blanket|snowcap)\b/i, label: 'Leopard-Musterung', hints: [{ locus: 'Appaloosa', allele: 'Lp' }] },

  // Kurzkürzel, wie sie z.B. direkt in einer Notiz stehen könnten (z.B.
  // "SPL" oder "SB" statt der vollen Wörter). Groß-/Kleinschreibung wird
  // ignoriert (Notizen werden oft locker/klein getippt) - nur als
  // eigenständiges Wort (\b), um Zufallstreffer in normalem Fließtext zu
  // vermeiden. Die Kürzel selbst sind keine echten deutschen Wörter, daher
  // ist das Risiko von Fehltreffern auch ohne Groß-/Kleinschreibung gering.
  // Doppelt geschriebene Kürzel (z.B. "SPLSPL" statt "SPL") bedeuten
  // reinerbig/homozygot - werden vor dem jeweiligen Einzel-Kürzel geprüft
  // und mit dem doppelten Wert selbst als Allel-Anzeige abgelegt (analog
  // zum bereits bestehenden "plpl"/"flfl").
  { pattern: /\bSPLSPL\b/i, label: 'Splashed White homozygot (Kürzel)', hints: [{ locus: 'Splashed', allele: 'SPLSPL' }] },
  { pattern: /\bSBSB\b/i, label: 'Sabino homozygot (Kürzel)', hints: [{ locus: 'KIT', allele: 'SbSb' }] },
  { pattern: /\bTOTO\b/i, label: 'Tobiano homozygot (Kürzel)', hints: [{ locus: 'KIT', allele: 'ToTo' }] },
  { pattern: /\bRNRN\b/i, label: 'Roan homozygot (Kürzel)', hints: [{ locus: 'KIT', allele: 'RnRn' }] },
  { pattern: /\bCHCH\b/i, label: 'Champagne homozygot (Kürzel)', hints: [{ locus: 'Champagne', allele: 'ChCh' }] },
  { pattern: /\bCRCR\b/i, label: 'Cream homozygot (Kürzel)', hints: [{ locus: 'Cream', allele: 'CrCr' }] },
  { pattern: /\bLPLP\b/i, label: 'Appaloosa homozygot (Kürzel)', hints: [{ locus: 'Appaloosa', allele: 'LpLp' }] },
  { pattern: /\bSTYSTY\b/i, label: 'Sooty homozygot (Kürzel)', hints: [{ locus: 'Sooty', allele: 'stysty' }] },
  { pattern: /\bRCRC\b/i, label: 'Rabicano homozygot (Kürzel)', hints: [{ locus: 'Rabicano', allele: 'rcrc' }] },

  { pattern: /\bSPL\b/i, label: 'Splashed White (Kürzel)', hints: [{ locus: 'Splashed', allele: 'SPL' }] },
  { pattern: /\bSB\b/i, label: 'Sabino (Kürzel)', hints: [{ locus: 'KIT', allele: 'Sb' }] },
  { pattern: /\bTo\b/i, label: 'Tobiano (Kürzel)', hints: [{ locus: 'KIT', allele: 'To' }] },
  { pattern: /\bRn\b/i, label: 'Roan (Kürzel)', hints: [{ locus: 'KIT', allele: 'Rn' }] },
  { pattern: /\bCh\b/i, label: 'Champagne (Kürzel)', hints: [{ locus: 'Champagne', allele: 'Ch' }] },
  { pattern: /\bCr\b/i, label: 'Cream (Kürzel)', hints: [{ locus: 'Cream', allele: 'Cr' }] },
  { pattern: /\bLp\b/i, label: 'Appaloosa (Kürzel)', hints: [{ locus: 'Appaloosa', allele: 'Lp' }] },
  // Kein doppeltes "OO"-Kürzel: Overo ist reinerbig dominant letal (siehe
  // MDR-Doku), ein lebendes Pferd kann also nie OO sein.
  { pattern: /\bO\b/i, label: 'Overo (Kürzel)', hints: [{ locus: 'Overo', allele: 'O' }] },
  { pattern: /\bplpl\b/i, label: 'Pearl (Kürzel)', hints: [{ locus: 'Cream', allele: 'plpl' }] },
  { pattern: /\bpl\b/i, label: 'Pearl (Kürzel)', hints: [{ locus: 'Cream', allele: 'pl' }] },
  { pattern: /\bflfl\b/i, label: 'Flaxen (Kürzel)', hints: [{ locus: 'Flaxen', allele: 'flfl' }] },
  { pattern: /\bfl\b/i, label: 'Flaxen (Kürzel)', hints: [{ locus: 'Flaxen', allele: 'fl' }] },
  { pattern: /\bsty\b/i, label: 'Sooty (Kürzel)', hints: [{ locus: 'Sooty', allele: 'sty' }] },
  { pattern: /\brc\b/i, label: 'Rabicano (Kürzel)', hints: [{ locus: 'Rabicano', allele: 'rc' }] },
];

// Verneinungen wie "Kein Ch", "keine Overo", "nicht Champagne" sollen NICHT
// als vorhandenes Gen gewertet werden - das direkt folgende Wort wird
// deshalb vorab aus dem Arbeitstext entfernt, bevor die eigentlichen
// Muster unten geprüft werden (sonst würde z.B. "Kein Ch" trotzdem das
// Champagne-Kürzel "Ch" auslösen, da \bCh\b auch innerhalb der Notiz
// zuschlägt).
function stripNegatedPhrases(text) {
  return text.replace(/\b(kein|keine|keinen|nicht|ohne)\b\s+[\wäöüßÄÖÜ-]+/gi, ' ');
}

// Gibt eine Liste { locus, allele, label } aller aus dem Text eindeutig
// ableitbaren Merkmale zurück. Bereits erkannte Textstellen werden aus der
// Arbeitskopie entfernt, damit z.B. "Schwarzbraun" nicht zusätzlich das
// separate "Braun"-Muster auslöst. "parentMightHavePearl" (siehe
// parentsMightHavePearl in horseForm.js) stuft bei als "ambiguousCream"
// markierten Einträgen (Cremello/Perlino/Smoky Cream/...) das abgeleitete
// "CrCr" auf das vorsichtigere "Cr" herunter, falls ein Elternteil
// nachweislich pl trägt - das zweite "Cr" könnte dann tatsächlich ein
// "pl" sein (optisch nicht unterscheidbar). Ohne diesen Hinweis (Standard,
// z.B. wenn kein Stammbaum bekannt ist) bleibt es beim einfacheren
// Regelfall CrCr.
function inferGeneticHintsFromPhenotype(text, parentMightHavePearl) {
  if (!text) return [];
  let working = stripNegatedPhrases(text);
  const hints = [];
  for (const { pattern, hints: entryHints, label, ambiguousCream } of PHENOTYPE_GENE_HINTS) {
    if (pattern.test(working)) {
      for (const h of entryHints) {
        const allele = (ambiguousCream && parentMightHavePearl && h.locus === 'Cream' && h.allele === 'CrCr') ? 'Cr' : h.allele;
        hints.push({ locus: h.locus, allele, label });
      }
      working = working.replace(pattern, ' ');
    }
  }
  return hints;
}

function isUntestedLocusValue(value) {
  return /nicht getestet/i.test(value || '');
}

// Zerlegt einen Locus-Rohwert (zwei gleich lange Allel-Tokens) und behält
// nur die "vorhandenen" Allele: großgeschrieben = vorhanden, klein = nicht
// vorhanden. Ausnahme: "pl" (Pearl) gilt immer als vorhanden, obwohl es
// klein geschrieben ist - es ist kein rezessives Gegenstück zu einem
// Großbuchstaben, sondern das eigentliche Allel-Kürzel selbst. Nicht zu
// verwechseln mit "lp" (Appaloosa/Leopard), das weiterhin als "nicht
// vorhanden" gilt, wenn es klein geschrieben ist.
function extractPresentAlleles(rawValue) {
  if (!rawValue || isUntestedLocusValue(rawValue)) return '';
  const half = rawValue.length / 2;
  const tokens = Number.isInteger(half) ? [rawValue.slice(0, half), rawValue.slice(half)] : [rawValue];
  return tokens.filter((t) => t === 'pl' || /[A-Z]/.test(t)).join('');
}

// Ein getesteter Locus ist reinerbig für das vorhandene Allel, wenn BEIDE
// Hälften "vorhanden" sind (z.B. "EE", "ChCh", "SPLSPL") - so ein Locus
// wird garantiert an jedes Nachkommen weitervererbt (mind. eine Kopie),
// unabhängig vom zweiten Elternteil. Wird genutzt, um vom Elternteil auf
// ein noch nicht vollständig getestetes Fohlen zu schließen (siehe
// homozygousPresentHints/presentGenesSummary).
function isHomozygousPresent(rawValue) {
  if (!rawValue || isUntestedLocusValue(rawValue)) return false;
  const half = rawValue.length / 2;
  if (!Number.isInteger(half)) return false;
  const tokens = [rawValue.slice(0, half), rawValue.slice(half)];
  return tokens.every((t) => t === 'pl' || /[A-Z]/.test(t));
}

// Liefert für jeden getesteten, reinerbig-vorhandenen Locus eines Pferdes
// {locus, alleles} - z.B. für ein Elternteil mit getesteter Farbgenetik,
// um daraus auf ein Fohlen zu schließen.
function homozygousPresentHints(colorRows) {
  return (colorRows || [])
    .filter((r) => isHomozygousPresent(r.value))
    .map((r) => ({ locus: r.label, alleles: extractPresentAlleles(r.value) }));
}

// Erkennt, ob ein Allel-Anzeigewert (egal ob getestet oder abgeleitet,
// z.B. "DD", "plpl", "SPLSPL") reinerbig/doppelt ist, also aus zwei
// identischen Hälften besteht. Wird genutzt, um aus presentGenesSummary
// eines Elternteils (bestätigte UND abgeleitete Gene) die Loci
// herauszufiltern, die garantiert an ein Fohlen weitervererbt werden.
function isDoubledAllele(alleleStr) {
  if (!alleleStr) return false;
  const half = alleleStr.length / 2;
  if (!Number.isInteger(half) || half < 1) return false;
  return alleleStr.slice(0, half) === alleleStr.slice(half);
}

// Halbiert ein reinerbiges Allel (z.B. "DD" -> "D", "plpl" -> "pl") - ein
// einzelnes Allel eines reinerbigen Elternteils, das garantiert (zu 100%)
// weitervererbt wird, aber beim Fohlen für sich allein nur eine einzelne
// Kopie (mischerbig) bedeutet, solange nicht auch der zweite Elternteil
// dasselbe Allel reinerbig trägt (siehe parentColorHints in horseForm.js).
function halveDoubledAllele(alleleStr) {
  return alleleStr.slice(0, alleleStr.length / 2);
}

// Der erste Eintrag im Stammbaum ist immer das Pferd selbst. Die restlichen
// Vorfahren stehen in der Reihenfolge des kopierten Texts; bei einem
// vollständigen 3-Generationen-Stammbaum sind das 2 Eltern, 4 Großeltern
// und 8 Urgroßeltern (2+4+8=14) - diese Reihenfolge (statt z.B. Sire-Linie
// zuerst komplett durch) passt auch zu den im Text mitgelieferten
// Potenzial-Werten, die nur für die ersten 6 Vorfahren (Eltern+Großeltern)
// angegeben werden. Eine Baumstruktur (wer ist Vater/Mutter von wem) lässt
// sich aus dem Text ohne Einrückung trotzdem nicht ableiten.
function hasPedigreeData(pedigree) {
  if (!pedigree) return false;
  if (Array.isArray(pedigree)) return pedigree.length > 0;
  return (pedigree.ancestors?.length > 0) || (pedigree.sections && Object.keys(pedigree.sections).length > 0);
}

// Globaler Admin-Schalter (Einstellungen, nur im Admin-Profil sichtbar, siehe
// migration_045_app_settings.sql): ob der beim Speichern eingefügte
// Spieltext (horses.raw_text) mitgespeichert wird. Standard AN - auch wenn die
// Migration noch nicht ausgeführt wurde oder die Abfrage scheitert.
async function isRawTextStorageEnabled() {
  const { data, error } = await supabaseClient
    .from('app_settings')
    .select('value')
    .eq('key', 'store_raw_text')
    .maybeSingle();
  if (error || !data) return true;
  return data.value !== false;
}

// Geschlecht robust einer Gruppe zuordnen: 'male' (Hengst/Hengstfohlen/
// Wallach), 'female' (Stute/Stutfohlen) oder null (unbekannt, z.B. bloßes
// "Fohlen" oder leer). Groß-/Kleinschreibung, Leerzeichen und Bindestriche
// ("Hengst-Fohlen") werden ignoriert - die Spielseite wird 1:1 gespeichert
// (siehe parseHorseText), ein exakter Textvergleich ließ Pferde mit
// abweichend geschriebenem Geschlecht aus Auswertungen wie "Bestes Kind"
// fallen (Nutzerreport: einziges Hengstfohlen eines Vaters ohne Stern).
function genderGroup(gender) {
  const g = String(gender || '').trim().toLowerCase().replace(/[\s-]+/g, '');
  if (g === 'hengst' || g === 'hengstfohlen' || g === 'wallach') return 'male';
  if (g === 'stute' || g === 'stutfohlen') return 'female';
  return null;
}

// Stammbaum-Prüfung "vertauschter Name/Rasse" (siehe js/pedigreeAudit.js in
// der Verwaltung und den Hinweis für Besitzer*innen in js/list.js): findet
// Pferde, deren gespeicherter Stammbaum vermutlich von einem älteren, bereits
// behobenen Parser-Bug betroffen ist (Name und Rasse eines Vorfahren um eine
// Zeile verschoben - z.B. "RASSELOS" als Vorfahren-Name statt als dessen
// Rasse). Bei älteren Pferden wurde der Rohtext nach dem Speichern nicht
// aufbewahrt (erst seit Kurzem wird er wieder mitgespeichert), deshalb eine
// Heuristik: eine echte Vorfahrin heißt normalerweise nicht wortwörtlich
// wie eine Rasse. Als Rasse zählt jeder Wert im Top-Level-Rasse-Feld
// (horses.breed) irgendeines Pferds - NICHT die Vorfahren-Rasse-Felder (genau
// die verschiebt der gesuchte Bug, sie würden sich selbst vergiften) - plus
// immer "Rasselos" (im Spiel eine echte Ausprägung, in der Datenbank meist
// als leeres Feld). "Unbekannt" ist der reguläre Platzhalter für einen nicht
// erfassten Vorfahren und wird nie geflaggt. Nachteil ohne Mindestanzahl:
// steht bei EINEM Pferd fälschlich ein Pferdename im breed-Feld, werden alle
// Pferde mit einem Vorfahren dieses Namens mit-verdächtigt - die Rückgabe
// enthält deshalb Diagnosedaten (triggerCounts, rareBreedValues).
//
// horses: Zeilen mit mindestens name, breed, pedigree. Rückgabe:
// { suspects: [{ horse, names: [verdächtige Vorfahren-Namen],
//               details: [{ name, breed }] (Name + dort stehendes Rasse-Feld) }],
//   triggerCounts: Map<Name, Anzahl betroffener Pferde>,
//   rareBreedValues: ["wert (anzahl)", ...] (< PEDIGREE_AUDIT_RARE_BREED_LIMIT Pferde),
//   badBreedHorses: Pferde, deren eigenes Rasse-Feld wie ein Pferdename aussieht }
const PEDIGREE_AUDIT_PLACEHOLDER_NAMES = new Set(['unbekannt']);
const PEDIGREE_AUDIT_RARE_BREED_LIMIT = 3;
// Ein echtes Verrutschen im Stammbaum betrifft ALLE Einträge ab der
// verrutschten Stelle (die feste Name/Rasse-Zeilenfolge liegt dann bis zum
// Ende um eine Zeile daneben) - ein einzelner auffälliger Vorfahre ist
// deshalb viel eher ein Fehlalarm (z.B. ein Pferd, das tatsächlich wie eine
// Rasse heißt) als ein Parser-Versatz. Erst ab so vielen auffälligen
// Einträgen im selben Stammbaum gilt ein Pferd als betroffen.
const PEDIGREE_AUDIT_MIN_HITS = 2;

function pedigreeAuditAncestorsOf(pedigree) {
  if (!pedigree) return [];
  return Array.isArray(pedigree) ? pedigree.slice(1) : (pedigree.ancestors || []);
}

function findPedigreeSuspects(horses) {
  const breedCounts = new Map();
  for (const h of horses) {
    if (!h.breed) continue;
    const key = h.breed.trim().toLowerCase();
    breedCounts.set(key, (breedCounts.get(key) || 0) + 1);
  }
  const knownBreeds = new Set(['rasselos', ...breedCounts.keys()]);
  const rareBreedValues = [];
  for (const [key, count] of breedCounts) {
    if (count < PEDIGREE_AUDIT_RARE_BREED_LIMIT) rareBreedValues.push(`${key} (${count})`);
  }

  // Ein Vorfahre gilt nur dann als vertauscht, wenn BEIDE Signale zutreffen:
  // sein NAME ist ein Rasse-Wert UND sein Rasse-Feld ist KEIN Rasse-Wert
  // (dort steht dann der verrutschte echte Name, z.B. { name: "Rasselos",
  // breed: "~PRE~ Gana" }). Nur den Namen zu prüfen (so war es zuerst) löste
  // Fehlalarm bei intakten Stammbäumen aus, sobald irgendein anderes Pferd
  // einen Pferdenamen im Rasse-Feld hat (Nutzerreport "Sun Eclipse": Stammbaum
  // in Ordnung, trotzdem markiert): ein intakter Eintrag trägt im Rasse-Feld
  // eine echte Rasse ({ name: "Isa", breed: "Andalusier" }) und fällt damit
  // aus der Prüfung.
  const suspects = [];
  const triggerCounts = new Map();
  for (const horse of horses) {
    const hits = pedigreeAuditAncestorsOf(horse.pedigree).filter((a) => {
      if (!a?.name) return false;
      const name = a.name.trim().toLowerCase();
      if (PEDIGREE_AUDIT_PLACEHOLDER_NAMES.has(name) || !knownBreeds.has(name)) return false;
      const breed = (a.breed || '').trim().toLowerCase();
      return !knownBreeds.has(breed);
    });
    if (hits.length < PEDIGREE_AUDIT_MIN_HITS) continue;
    const names = hits.map((a) => a.name.trim());
    suspects.push({ horse, names, details: hits.map((a) => ({ name: a.name.trim(), breed: (a.breed || '').trim() })) });
    for (const n of new Set(names)) triggerCounts.set(n, (triggerCounts.get(n) || 0) + 1);
  }
  // Diagnose "wer vergiftet die Prüfung": Pferde, deren EIGENES Rasse-Feld
  // wortwörtlich wie ein Pferde-/Vorfahren-Name aussieht (echte Rassen heißen
  // nie wie ein Pferd). Solche Pferde sind vermutlich selbst vom Fehler
  // betroffen (Name/Rasse beim Einlesen verrutscht) und machen den Namen
  // zur "Rasse" - dadurch werden andere Pferde mit diesem Vorfahren
  // mitverdächtigt, oft alle einer Zucht.
  const allNames = new Set();
  for (const h of horses) {
    if (h.name) allNames.add(h.name.trim().toLowerCase());
    for (const a of pedigreeAuditAncestorsOf(h.pedigree)) {
      if (a?.name) allNames.add(a.name.trim().toLowerCase());
    }
  }
  allNames.delete('rasselos');
  allNames.delete('unbekannt');
  const badBreedHorses = horses.filter((h) => h.breed && allNames.has(h.breed.trim().toLowerCase()));

  return { suspects, triggerCounts, rareBreedValues, badBreedHorses };
}

// Anzahl der Vorfahren (ohne das Pferd selbst) - dient in horseForm.js
// (mergeFieldValue) als Vergleichsgrundlage, um beim erneuten Einfügen
// eines kürzeren Texts (z.B. Stammbaum im Spiel nicht aufgeklappt) einen
// bereits vollständiger erfassten Stammbaum nicht durch einen
// unvollständigeren zu ersetzen.
function pedigreeAncestorCount(pedigree) {
  if (!pedigree) return 0;
  if (Array.isArray(pedigree)) return Math.max(0, pedigree.length - 1);
  return pedigree.ancestors?.length || 0;
}

// Ein vollständig ausgelesenes Pferd hat 7 Disziplin-Kategorien mit je 4
// Einzeldisziplinen (Western wird zuerst offen angezeigt, die übrigen 6
// erst hinter "Alle Disziplinen anzeigen?" - siehe extractDisciplineGroups).
// Fehlt eine Kategorie ganz oder hat sie weniger als 4 Einträge, war das
// Auslesen unvollständig (z.B. weil "Alle Disziplinen anzeigen?" im Spiel
// nicht angeklickt und der zusätzliche Text daher nicht mitkopiert wurde).
const EXPECTED_DISCIPLINE_COUNTS = {
  Western: 4, Englisch: 4, Rennen: 4, Rodeo: 4, Fahren: 4, Barock: 4, Mehrgang: 4,
};

function hasAllDisciplines(disciplines) {
  if (!disciplines) return false;
  return Object.entries(EXPECTED_DISCIPLINE_COUNTS)
    .every(([category, count]) => (disciplines[category]?.length || 0) >= count);
}

// Kurz-Labels für Daten, die typischerweise fehlen, wenn beim Kopieren aus
// dem Spiel etwas nicht mit erfasst wurde (z.B. weil nicht die ganze Seite
// markiert wurde) - wird sowohl beim Speichern (horseForm.js, ausführliche
// Hinweistexte) als auch in der Übersicht (list.js, Hinweis-Banner über
// den Filtern) genutzt.
function missingDataLabels(horse) {
  const missing = [];
  if (!horse.birthdate) missing.push('Geburtsdatum');
  if (horse.exterior_genetics?.overall?.percent == null) missing.push('Ext%');
  if (!hasPedigreeData(horse.pedigree)) missing.push('Stammbaum');
  if (
    !horse.tournament_potential?.Gesamtpotenzial
    || !horse.tournament_potential?.Begabung
    || !hasAllDisciplines(horse.disciplines)
  ) {
    missing.push('Turnierwerte');
  }
  // Ist ein Pferd laut Reinrassigkeit-Wert nicht zu 100% reinrassig,
  // hätte das Spiel eigentlich eine Rasseanteile-Aufschlüsselung
  // anzubieten gehabt ("Rasseanteile anzeigen?", siehe parser.js
  // extractHeaderBlock) - die aber beim Kopieren nur mitkommt, wenn sie
  // vorher im Spiel aufgeklappt wurde. Das gilt unabhängig davon, ob
  // (zusätzlich zu den Anteilen) eine Haupt-Rasse eingetragen ist.
  if (horse.purebred_pct != null && horse.purebred_pct < 100 && !horse.breed_composition) {
    missing.push('Rasseanteile');
  }
  return missing;
}

// "Pinto" heißt laut MDR-Farbvererbung, dass mindestens 2 der 4
// Scheckungs-Muster (SB/Sabino, SPL/Splashed, O/Overo, To/Tobiano)
// gleichzeitig vorhanden sind - welche genau, lässt sich aus dem Namen
// allein nicht sicher sagen. Sind aber bei den Eltern (zusammen) genau 2
// dieser 4 Muster getestet vorhanden, muss ein als "Pinto" bezeichnetes
// Fohlen (das die Scheckung ja sichtbar zeigt) genau diese 2 geerbt
// haben, da im Genpool der Eltern keine anderen zur Auswahl stehen.
function pintoPatternsFromColors(colorRows) {
  const found = new Set();
  for (const r of colorRows || []) {
    if (isUntestedLocusValue(r.value)) continue;
    const present = extractPresentAlleles(r.value);
    if (!present) continue;
    if (r.label === 'Splashed') found.add('SPL');
    else if (r.label === 'Overo') found.add('O');
    else if (r.label === 'KIT') {
      // Anders als bei den übrigen Loci steht Tobiano/Sabino im
      // Rohwert tatsächlich in Großbuchstaben ("TO"/"SB"), nicht in der
      // gemischt geschriebenen Kürzel-Konvention ("To"/"Sb"), die nur für
      // die abgeleiteten Namens-Hinweise verwendet wird.
      if (present.includes('TO')) found.add('TO');
      if (present.includes('SB')) found.add('SB');
    }
  }
  return found;
}

const PINTO_ALLELE_LOCUS = { SPL: 'Splashed', O: 'Overo', TO: 'KIT', SB: 'KIT' };

// Manuelle Gen-Bestätigung je Locus (siehe colorGeneticsHtml/
// geneOverrideBadge und den Klick-Handler in horseForm.js) - Klick-Zyklus:
// unbekannt (kein Eintrag) -> 1x vorhanden -> 2x vorhanden (reinerbig) ->
// nicht vorhanden -> zurück zu unbekannt.
const LOCUS_PRIMARY_ALLELE = {
  Extension: 'E', Dun: 'D', Champagne: 'Ch', Grey: 'G', Silver: 'Z',
  Overo: 'O', Splashed: 'SPL', Appaloosa: 'Lp', PATN1: 'P1',
  Flaxen: 'fl',
};

// Loci mit mehreren unabhängigen Allelen/Merkmalen statt einem einzigen
// eindeutigen Code (Gegenstück zu LOCUS_PRIMARY_ALLELE) - hier gibt es
// pro Allel einen eigenen Klick-Button. Der Override-Schlüssel ist dann
// nicht der bloße Locus-Name, sondern "Locus:Allel" (z.B. "KIT:To"),
// siehe geneOverrideBadge/colorGeneticsHtml. Cream traegt sowohl Cr
// (Cream-Aufhellung) als auch pl (Pearl, geteilter Locus, siehe
// PHENOTYPE_GENE_HINTS) - beide unabhaengig voneinander bestaetigbar.
const LOCUS_MULTI_ALLELES = {
  KIT: ['To', 'Sb', 'Rn'],
  Agouti: ['A1', 'At', 'Ap'],
  Cream: ['Cr', 'pl'],
};

// Overo ist laut MDR-Doku reinerbig dominant letal (siehe
// PHENOTYPE_GENE_HINTS oben) - "2x vorhanden" wird für diesen Locus daher
// aus dem Klick-Zyklus ausgelassen (nur 1x <-> nicht vorhanden möglich).
const OVERRIDE_STATE_ORDER_DEFAULT = ['het', 'hom', 'absent'];
const OVERRIDE_STATE_ORDER_NO_HOM = ['het', 'absent'];

// Override-Schlüssel sind entweder ein bloßer Locus-Name ("Champagne")
// oder "Locus:Allel" ("KIT:To", siehe LOCUS_MULTI_ALLELES) - dieser Helfer
// liefert in beiden Fällen den reinen Locus-Namen davor.
function localeOfOverrideKey(key) {
  return key.split(':')[0];
}

function overrideStateOrder(key) {
  return localeOfOverrideKey(key) === 'Overo' ? OVERRIDE_STATE_ORDER_NO_HOM : OVERRIDE_STATE_ORDER_DEFAULT;
}

// Naechster Zustand im Klick-Zyklus (siehe overrideStateOrder) - "null"
// steht dabei für "unbekannt" (kein manueller Eintrag), sowohl als
// Start- als auch als Endpunkt des Zyklus.
function nextOverrideState(key, current) {
  const order = overrideStateOrder(key);
  const idx = order.indexOf(current);
  const nextIdx = idx + 1;
  return nextIdx >= order.length ? null : order[nextIdx];
}

// Die 10 im Spiel testbaren Erbkrankheiten (siehe extractSimpleTable
// 'Erbkrankheiten') - anders als bei der Farbgenetik sind hier
// normalerweise ALLE Krankheiten getestet (Rohwerte wie "NN/NN"); fehlt
// eine davon trotzdem im Array (z.B. bei einem noch nicht beim Tierarzt
// getesteten Fohlen), zeigt horseForm.js/diseaseTableHtml dafür eine
// eigene "Nicht getestet"-Zeile mit Klick-Button (gleicher Mechanismus
// wie bei den Farbgenetik-Loci: unbekannt -> Träger -> betroffen -> frei
// -> zurück zu unbekannt, siehe nextOverrideState).
const KNOWN_DISEASE_CODES = ['CA', 'HERDA', 'PSSM', 'EMH', 'ASD', 'HYPP', 'LFS', 'SCID', 'GBED', 'JEB'];

// Anzeige-Reihenfolge für presentGenesSummary (Übersicht/Farbgenetik-
// Zusammenfassung/CSV-Export): Grundfarbe, Aufhellungen, Sonderfarben,
// Scheckungen, Flaxen - unabhängig davon, in welcher Reihenfolge das
// Spiel die Loci testet. "Cream" deckt dabei auch Pearl mit ab (siehe
// LOCUS_MULTI_ALLELES), "KIT" alle Scheckungs-Allele (To/Sb/Rn). Loci
// außerhalb dieser Liste (z.B. Sooty/Rabicano/Pangare) landen am Ende.
const GENE_DISPLAY_ORDER = [
  'Extension', 'Agouti',
  'Cream', 'Dun',
  'Champagne', 'Silver', 'Grey',
  'KIT', 'Overo', 'Splashed', 'Appaloosa', 'PATN1',
  'Flaxen',
];

function sortGenesForDisplay(genes) {
  return [...genes].sort((a, b) => {
    const ai = GENE_DISPLAY_ORDER.indexOf(a.locus);
    const bi = GENE_DISPLAY_ORDER.indexOf(b.locus);
    return (ai === -1 ? GENE_DISPLAY_ORDER.length : ai) - (bi === -1 ? GENE_DISPLAY_ORDER.length : bi);
  });
}

// Fasst alle tatsächlich vorhandenen Gene eines Pferdes zusammen: zuerst
// aus getesteten Loci (siehe extractPresentAlleles), dann - nur für Loci,
// die nicht getestet wurden (bzw. die es als Locus gar nicht gibt, wie
// Sooty/Flaxen) - manuelle Bestätigungen (overrides, siehe
// LOCUS_PRIMARY_ALLELE) mit Vorrang, sonst Hinweise im Fellfarbe-Namen und
// in der Notiz (siehe inferGeneticHintsFromPhenotype - NICHT im frei
// wählbaren Pferdenamen, der zu unzuverlässig ist, siehe dort) und
// optional aus reinerbig-vorhandenen Loci der Eltern (parentHints, siehe
// homozygousPresentHints - wird von horseForm.js anhand des Stammbaums
// befüllt, falls Vater/Mutter in der Datenbank stehen). Das Ergebnis wird
// abschließend in eine feste Anzeige-Reihenfolge gebracht (siehe
// sortGenesForDisplay), unabhängig von der Reihenfolge, in der die
// einzelnen Quellen (getestet/manuell/abgeleitet) hier gesammelt wurden.
function presentGenesSummary(colorRows, coatColorName, notes, horseName, parentHints, overrides, parentMightHavePearl) {
  const rows = colorRows || [];
  const confirmed = [];
  const testedLoci = new Set();
  const ov = overrides || {};

  for (const r of rows) {
    if (isUntestedLocusValue(r.value)) continue;
    testedLoci.add(r.label);
    const alleles = extractPresentAlleles(r.value);
    if (alleles) confirmed.push({ locus: r.label, alleles, source: 'getestet' });
  }

  // Manuell bestätigte (oder als "nicht vorhanden" markierte) Loci/Allele
  // überstimmen die automatisch abgeleiteten Hinweise unten - bei
  // getesteten Loci wird ein Override ignoriert (der Rohwert bleibt
  // maßgeblich). Bei Loci mit mehreren Allelen (LOCUS_MULTI_ALLELES)
  // betrifft das nur das jeweils überschriebene Allel, nicht den ganzen
  // Locus - andere Allele desselben Locus bleiben von der automatischen
  // Ableitung unberührt.
  const overriddenKeys = new Set(Object.keys(ov).filter((k) => ov[k] && !testedLoci.has(localeOfOverrideKey(k))));
  const manual = [];
  for (const key of overriddenKeys) {
    const state = ov[key];
    const locus = localeOfOverrideKey(key);
    const primary = key.includes(':') ? key.split(':')[1] : LOCUS_PRIMARY_ALLELE[key];
    if (!primary || state === 'absent') continue;
    const alleleCode = state === 'hom' ? primary + primary : primary;
    manual.push({ locus, alleles: alleleCode, source: 'manuell' });
  }

  // Der frei wählbare Pferdename wird NICHT mehr nach Farbwörtern
  // durchsucht (anders als früher) - ein Pferd namens "Pearl Mirrow" oder
  // "Sir Classic" hieß fälschlich Pearl-Träger bzw. Champagne, nur weil
  // der Name zufällig wie ein Farbwort aussah, obwohl "Pearl"/"Classic"
  // hier eindeutig Teil des gewählten Namens war (Nutzer-Bugreport). Echte
  // Farbangaben stehen zuverlässig in "coatColorName" (Fellfarbe-Feld) bzw.
  // "notes" - nur die beiden werden hier noch ausgewertet.
  const hints = [
    ...inferGeneticHintsFromPhenotype(coatColorName, parentMightHavePearl).map((h) => ({ ...h, source: 'abgeleitet' })),
    ...inferGeneticHintsFromPhenotype(notes, parentMightHavePearl).map((h) => ({ ...h, source: 'abgeleitet' })),
    ...(parentHints || []).map((h) => ({ locus: h.locus, allele: h.alleles, source: 'elternteil' })),
  ];
  const seen = new Set();
  const inferred = [];
  for (const h of hints) {
    if (testedLoci.has(h.locus)) continue;
    // Override-Schlüssel bei Mehr-Allel-Loci (LOCUS_MULTI_ALLELES) tragen
    // immer den BLOSSEN Allel-Code (z.B. "Cream:pl"), abgeleitete Hinweise
    // aus PHENOTYPE_GENE_HINTS aber oft den reinerbig verdoppelten Code
    // (z.B. "plpl" bei "Perlino Champagne" = Champagne+Pearl, siehe dort) -
    // ein direkter Key-Vergleich ("Cream:plpl" vs. "Cream:pl") traf hier
    // nie zu, wodurch ein manuell gesetztes "Cream:pl: nicht vorhanden"
    // (z.B. weil ein Pferd nachweislich stattdessen CrCr ist statt
    // Champagne+Pearl) den widersprüchlichen abgeleiteten Hinweis nicht
    // unterdrückte - beide Einträge erschienen gleichzeitig. Der Vergleich
    // normalisiert den Hinweis-Code deshalb zuerst auf sein Basis-Allel
    // (das, mit dem der Code beginnt).
    const multiAlleles = LOCUS_MULTI_ALLELES[h.locus];
    const primaryAllele = multiAlleles ? multiAlleles.find((a) => h.allele.startsWith(a)) : null;
    const hKey = multiAlleles ? `${h.locus}:${primaryAllele || h.allele}` : h.locus;
    if (overriddenKeys.has(hKey)) continue;
    const key = h.locus + h.allele;
    if (seen.has(key)) continue;
    seen.add(key);
    inferred.push({ locus: h.locus, alleles: h.allele, source: h.source, baseKey: hKey });
  }

  // Ein Locus hat nur zwei Kopien: liegt zu demselben Allel sowohl eine
  // reinerbige Angabe ("CrCr", z.B. aus "Perlino") als auch eine einfache
  // ("Cr", z.B. garantierte Kopie eines reinerbigen Elternteils) vor, gilt
  // nur die reinerbige - sonst erschienen beide gleichzeitig ("CrCr Cr",
  // Bugreport "Fohlen_Aliada x ~Sun~ X 4Leafs Prisma Angels Bliss").
  const doubledKeys = new Set(inferred.filter((g) => isDoubledAllele(g.alleles)).map((g) => g.baseKey));
  const collapsed = inferred
    .filter((g) => isDoubledAllele(g.alleles) || !doubledKeys.has(g.baseKey))
    .map(({ baseKey, ...g }) => g);

  return sortGenesForDisplay([...confirmed, ...manual, ...collapsed]);
}

// Rezessive Merkmale, die sich nur reinerbig zeigen (Flaxen: "flfl",
// Pearl: "plpl") - ein sichtbar reinerbiges Pferd MUSS zwingend beide
// Eltern als mindestens Träger gehabt haben und vererbt selbst an jedes
// eigene Nachkommen mindestens eine Kopie. "overrideKey" ist der Schlüssel
// in color_gene_overrides (Flaxen ist ein bloßer Locus-Name, Pearl/
// "Cream:pl" ein Mehr-Allel-Schlüssel, siehe LOCUS_MULTI_ALLELES).
// Gebraucht sowohl von horseForm.js (autoInheritFromParents/
// autoUpdateParentCarriers beim Speichern) als auch von
// carrierBackfill.js (Verwaltung, rückwirkender Check über den
// Gesamtbestand - lädt kein horseForm.js).
const RECESSIVE_CARRIER_TRAITS = [
  { label: 'Flaxen', locus: 'Flaxen', homAllele: 'flfl', overrideKey: 'Flaxen' },
  { label: 'Pearl', locus: 'Cream', homAllele: 'plpl', overrideKey: 'Cream:pl' },
];

// "considerOverrides" = true: reflektiert den tatsächlich angezeigten
// Stand (inkl. manueller Bestätigung). "false": ignoriert Overrides,
// prüft NUR die "nackte" Ableitung aus eigener Fellfarbe/Notiz - genutzt,
// um den Bugfall zu erkennen, dass ein (fälschlich oder veraltet)
// gesetztes "het" die eigentlich stärkere abgeleitete "flfl"/"plpl"-
// Anzeige unterdrückt (Bugreport "Hollow Dusk").
function isVisiblyHomozygousForTrait(record, trait, considerOverrides) {
  const genes = presentGenesSummary(
    record.colors, record.coat_color, record.notes, record.name, null,
    considerOverrides ? record.color_gene_overrides : null,
  );
  return genes.some((g) => g.locus === trait.locus && g.alleles === trait.homAllele);
}

// Reinerbig vorhandene Loci eines Elternteils - sowohl bestätigt
// (getestet) als auch abgeleitet (z.B. aus dem Namen "Cremello" oder
// einem doppelten Kürzel "SPLSPL" in der Notiz). Ein reinerbiger
// Elternteil vererbt sein Allel garantiert (100%) - beim Fohlen selbst
// bedeutet das aber erstmal nur EINE garantierte Kopie (mischerbig),
// nicht zwangsläufig reinerbig (siehe parentColorHints). Gebraucht sowohl
// von horseForm.js (Genetik-Tab eines einzelnen Pferds) als auch von
// list.js (Übersichtstabelle/Filter/Kacheln, über einen einmalig
// aufgebauten Namens-Index statt Einzelabfragen, siehe dort).
function parentHomozygousLoci(parent) {
  const genes = presentGenesSummary(parent.colors, parent.coat_color, parent.notes, parent.name, null, parent.color_gene_overrides);
  const map = {};
  for (const g of genes) {
    if (isDoubledAllele(g.alleles)) map[g.locus] = halveDoubledAllele(g.alleles);
  }
  return map;
}

// Ist ein Locus bei GENAU EINEM Elternteil reinerbig vorhanden, weiß man
// beim Fohlen (falls dort selbst nicht vollständig getestet) nur, dass
// mindestens eine Kopie davon vorhanden ist (mischerbig) - welches Allel
// der zweite Elternteil weitergibt, ist Zufall. Sind dagegen BEIDE
// Elternteile für denselben Locus reinerbig mit demselben Allel, ist auch
// das Fohlen zwingend reinerbig dafür.
function parentColorHints(parents) {
  const perParent = parents.map(parentHomozygousLoci);
  const loci = new Set();
  perParent.forEach((m) => Object.keys(m).forEach((l) => loci.add(l)));

  const hints = [];
  for (const locus of loci) {
    const values = perParent.map((m) => m[locus]).filter(Boolean);
    const uniqueValues = [...new Set(values)];
    if (uniqueValues.length === 1 && values.length >= 2) {
      hints.push({ locus, alleles: uniqueValues[0] + uniqueValues[0] });
    } else {
      for (const v of uniqueValues) hints.push({ locus, alleles: v });
    }
  }
  return hints;
}

// Sonderfall "Pinto" (siehe pintoPatternsFromColors): allein aus dem Namen
// lässt sich nicht sagen, welche 2 der 4 Scheckungs-Muster gemeint sind -
// stehen bei den Eltern zusammen aber genau 2 dieser 4 Muster getestet
// vorhanden, muss ein sichtbar "Pinto" bezeichnetes Fohlen genau diese
// geerbt haben.
function pintoParentHints(parents, coatColorName, notes, horseName) {
  // Nur Fellfarbe/Notiz zählen als echte Farbangabe (siehe presentGenesSummary
  // weiter oben) - der Pferdename wird bewusst NICHT mehr durchsucht.
  const isPinto = /\bpinto\b/i.test(`${coatColorName || ''} ${notes || ''}`);
  if (!isPinto) return [];

  const combined = new Set();
  for (const parent of parents) {
    for (const p of pintoPatternsFromColors(parent.colors)) combined.add(p);
  }
  if (combined.size !== 2) return [];

  return [...combined].map((allele) => ({ locus: PINTO_ALLELE_LOCUS[allele], alleles: allele }));
}

// Ob mindestens ein Elternteil überhaupt ein pl-Allel zeigt - einfach
// (Träger) ODER reinerbig, egal ob getestet oder selbst schon abgeleitet
// (z.B. aus "Apricot" im Namen). Anders als parentHomozygousLoci (nur
// reinerbige Loci, für garantierte Vererbung) zählt hier bereits ein
// einzelnes "pl". Wird für die "ambiguousCream"-Einträge in
// PHENOTYPE_GENE_HINTS gebraucht (Cremello/Perlino/Smoky Cream/...): nur
// wenn ein Elternteil nachweislich pl trägt, könnte das zweite "Cr" des
// Fohlens tatsächlich ein "pl" sein (optisch nicht unterscheidbar) - sonst
// bleibt es beim einfacheren Regelfall CrCr.
function parentsMightHavePearl(parents) {
  return parents.some((p) => {
    const entry = (p.colors || []).find((c) => c.label === 'Cream');
    if (entry && !isUntestedLocusValue(entry.value) && /pl/i.test(entry.value)) return true;
    const genes = presentGenesSummary(p.colors, p.coat_color, p.notes, p.name, null, p.color_gene_overrides);
    return genes.some((g) => g.locus === 'Cream' && /pl/i.test(g.alleles));
  });
}

// Schlagwoerter fuers Kennzeichnen eigener Pferde (Verkaufsstatus etc.,
// siehe horse.html "Schlagwörter"/list.js Filter+Anzeige) - bewusst eine
// feste statt frei eintippbaren Liste, damit Farben/Filter eindeutig
// bleiben. Jedes zugewiesene Schlagwort ({label, note}) kann zusätzlich
// einen freien Zusatztext tragen (z.B. "Reserviert" + "für Lisa").
const HORSE_TAG_OPTIONS = [
  { label: 'Verkauf', color: 'var(--danger)' },
  { label: 'Reserviert', color: 'var(--warning)' },
  { label: 'Bleibt', color: 'var(--success)' },
  { label: 'GBH', color: 'var(--tag-purple)' },
  { label: 'LastFoal', color: 'var(--info)' },
  { label: '???', color: 'var(--tag-slate)' },
  { label: 'Exen', color: 'var(--tag-brown)' },
  { label: 'FT', color: 'var(--tag-teal)' },
  { label: 'Turnier', color: 'var(--tag-cyan)' },
  { label: 'Beritt', color: 'var(--tag-navy)' },
  { label: 'Zucht', color: 'var(--tag-pink)' },
  { label: 'Training', color: 'var(--tag-olive)' },
];

function tagColor(label) {
  return HORSE_TAG_OPTIONS.find((t) => t.label === label)?.color || 'var(--muted)';
}

// Verfügbare Kennzahlen-Kacheln für die Übersicht (siehe #dashboard-tiles
// in index.html, DASHBOARD_TILE_DEFS in list.js) - hier nur Id+Label+
// Standardsichtbarkeit, da die eigentliche Berechnung je Kachel Zugriff
// auf die geladenen Pferde-Zeilen braucht (nur in list.js vorhanden).
// Wird sowohl in list.js (Rendern) als auch einstellungen.js (Auswahl +
// Reihenfolge konfigurieren) als gemeinsame Referenzliste gebraucht, damit
// neu hinzugekommene Kacheln bei bereits gespeicherter Auswahl automatisch
// (ausgeblendet) ergänzt werden, siehe mergeDashboardTiles.
const DASHBOARD_TILE_OPTIONS = [
  { id: 'total', label: 'Pferde gesamt', defaultVisible: true },
  { id: 'avgGp', label: 'Ø Gesamtpotential', defaultVisible: true },
  { id: 'avgExt', label: 'Ø Ext', defaultVisible: false },
  { id: 'avgExtPercent', label: 'Ø Ext%', defaultVisible: false },
  { id: 'avgInt', label: 'Ø Int', defaultVisible: false },
  { id: 'zzl', label: 'ZZL-Pferde', defaultVisible: true },
  { id: 'favorites', label: 'Favoriten', defaultVisible: true },
  { id: 'mares', label: 'Stuten', defaultVisible: false },
  { id: 'stallions', label: 'Hengste', defaultVisible: false },
  { id: 'foals', label: 'Fohlen', defaultVisible: false },
  { id: 'diseaseFree', label: 'Erbkrankheitsfrei', defaultVisible: false },
];

// Ergänzt eine gespeicherte Kachel-Auswahl (dashboard_tiles, siehe
// migration_031_favorites_dashboard_tiles.sql) um neu hinzugekommene
// Kacheln aus DASHBOARD_TILE_OPTIONS, die darin noch fehlen (angehängt,
// standardmäßig ausgeblendet außer sie sind neu und defaultVisible) -
// damit ältere gespeicherte Reihenfolgen nicht durch neue Programmversionen
// invalidiert werden. Leere/fehlende Auswahl ergibt die Standardauswahl.
// customTiles (siehe migration_033_custom_dashboard_tiles.sql) sind die
// vom Konto selbst angelegten Kacheln - deren Ids stehen nicht in
// DASHBOARD_TILE_OPTIONS, müssen aber genauso in der Reihenfolge-Liste
// erhalten bleiben (neu angelegte werden ans Ende angehängt, sichtbar).
function mergeDashboardTiles(stored, customTiles) {
  const customIds = new Set((customTiles || []).map((t) => t.id));
  const result = (stored || []).filter((t) => DASHBOARD_TILE_OPTIONS.some((o) => o.id === t.id) || customIds.has(t.id));
  const known = new Set(result.map((t) => t.id));
  for (const opt of DASHBOARD_TILE_OPTIONS) {
    if (!known.has(opt.id)) result.push({ id: opt.id, visible: stored?.length ? false : opt.defaultVisible });
  }
  for (const custom of customTiles || []) {
    if (!known.has(custom.id)) result.push({ id: custom.id, visible: true });
  }
  return result;
}

// Rendert die zugewiesenen Schlagwörter eines Pferds als farbige Badges -
// gemeinsam genutzt von list.js (Übersicht), horseView.js (Ansichtsseite)
// und horseForm.js (Vorschau im Formular). "escapeHtml" wird erst beim
// tatsächlichen Aufruf gebraucht (nicht beim Laden von parser.js selbst)
// und ist dann bereits durch das jeweilige Seiten-Skript global definiert.
function tagsBadgesHtml(tags) {
  return (tags || []).map((tag) => {
    const text = tag.note ? `${tag.label}: ${tag.note}` : tag.label;
    return `<span class="horse-tag-badge" style="background:${tagColor(tag.label)}">${escapeHtml(text)}</span>`;
  }).join('');
}

// Formatiert einen ISO-Zeitstempel (z.B. horses.updated_at) im deutschen
// Format "TT.MM.JJJJ, HH:MM" - wird u.a. für "Zuletzt bearbeitet" auf der
// Ansichtsseite gebraucht (siehe horseView.js).
function formatTimestamp(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// Geburtsdatum (horses.birthdate, "JJJJ-MM-TT") -> Alter in vollen
// Spieljahren (abgerundet) - im Spiel entsprechen 30 reale Tage einem
// Spieljahr, nicht die reale Kalenderzeit. Referenzdatum ist immer
// "heute", das Alter wird also bei jedem Aufruf neu berechnet statt
// gespeichert. Gibt null zurueck, wenn kein/ein ungueltiges Datum
// vorliegt. Von formatAge sowie von den Alters-Hinweisen in list.js
// (checkAgeNotices) genutzt.
//
// WICHTIG: gibt die exakte (nicht gerundete) Anzahl Tage zurueck - ein
// vorzeitiges Abrunden hier wuerde bei jungen Fohlen den bereits
// vergangenen Stundenanteil verschlucken und faelschlich "0 Monate"
// statt "1 Monat" anzeigen (z.B. ein 2,67 Tage altes Fohlen ist mit
// 2,5 Tagen/Monat schon im 1. Monat, floor(2)/2.5 rundet das aber vor
// der Monatsberechnung faelschlich auf 0 Tage runter). Gerundet wird
// erst ganz am Ende in gameAgeYears/formatAge.
const REAL_DAYS_PER_GAME_YEAR = 30;
function gameAgeDays(birthdateIso) {
  if (!birthdateIso) return null;
  const birth = new Date(birthdateIso);
  if (Number.isNaN(birth.getTime())) return null;
  const daysSinceBirth = (Date.now() - birth.getTime()) / 86400000;
  return daysSinceBirth < 0 ? null : daysSinceBirth;
}
function gameAgeYears(birthdateIso) {
  const days = gameAgeDays(birthdateIso);
  return days == null ? null : Math.floor(days / REAL_DAYS_PER_GAME_YEAR);
}

// Geburtsdatum -> {years, months} (volle Spieljahre + volle Monate im
// laufenden Spieljahr, beide abgerundet) - gemeinsame Basis fuer
// formatAge sowie fuer die monatsgenauen Alters-Hinweise in list.js
// (checkAgeNotices, z.B. "Fohlen mit 6 Monaten").
function gameAgeYearsMonths(birthdateIso) {
  const daysSinceBirth = gameAgeDays(birthdateIso);
  if (daysSinceBirth == null) return null;
  const years = Math.floor(daysSinceBirth / REAL_DAYS_PER_GAME_YEAR);
  const remainderDays = daysSinceBirth - years * REAL_DAYS_PER_GAME_YEAR;
  const months = Math.floor(remainderDays / (REAL_DAYS_PER_GAME_YEAR / 12));
  return { years, months };
}

// Formatiert ein Geburtsdatum als Alter in Spieljahren ("X Jahre, Y
// Monate").
function formatAge(birthdateIso) {
  const ym = gameAgeYearsMonths(birthdateIso);
  if (!ym) return '';
  const { years, months } = ym;
  const parts = [];
  if (years > 0) parts.push(`${years} J`);
  if (months > 0 || !years) parts.push(`${months} M`);
  return parts.join(', ');
}

// Prüft, ob ein Pferd mindestens eines der ausgewählten Schlagwörter
// trägt (ODER-Verknüpfung) - "__none__" findet Pferde ganz ohne
// Schlagwort. Von list.js (Übersicht-Filter) und durchschnitt.js
// (Ø-Filter) genutzt.
function matchesTags(row, selectedLabels) {
  return selectedLabels.some((label) => {
    if (label === '__none__') return !(row.tags || []).length;
    return (row.tags || []).some((t) => t.label === label);
  });
}

// --- Checkbox-Dropdowns (Schlagwörter, Genetik, EKH, ...) ---
// Generisches Mehrfachauswahl-Dropdown (Markup: .checkdrop > .checkdrop-
// toggle + .checkdrop-panel, siehe css/style.css) - von list.js und
// durchschnitt.js genutzt.

function wireCheckDropdowns() {
  document.querySelectorAll('.checkdrop').forEach((root) => {
    const toggle = root.querySelector('.checkdrop-toggle');
    toggle.addEventListener('click', (e) => {
      e.stopPropagation();
      const panel = root.querySelector('.checkdrop-panel');
      const wasOpen = !panel.hidden;
      closeAllCheckDropdowns();
      panel.hidden = wasOpen;
    });
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.checkdrop')) closeAllCheckDropdowns();
  });
}

function closeAllCheckDropdowns() {
  document.querySelectorAll('.checkdrop-panel').forEach((p) => { p.hidden = true; });
}

function populateCheckDropdown(rootId, values, { noneOption, extra, tristate } = {}) {
  const panel = document.querySelector(`#${rootId} .checkdrop-panel`);
  panel.innerHTML = '';
  const makeItem = tristate ? checkDropdownTristateItem : checkDropdownItem;

  if (noneOption) panel.appendChild(makeItem('__none__', noneOption));
  for (const v of values) panel.appendChild(makeItem(v, v));
  for (const { value, label } of extra || []) panel.appendChild(makeItem(value, label));

  if (!noneOption && !values.length && !(extra || []).length) {
    const empty = document.createElement('div');
    empty.className = 'checkdrop-empty';
    empty.textContent = 'Keine Werte vorhanden';
    panel.appendChild(empty);
  }

  if (tristate) {
    panel.addEventListener('click', (e) => {
      const item = e.target.closest('.checkdrop-tristate');
      if (!item) return;
      cycleTristateItem(item);
      updateCheckDropdownLabel(rootId);
    });
    panel.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const item = e.target.closest('.checkdrop-tristate');
      if (!item) return;
      e.preventDefault();
      cycleTristateItem(item);
      updateCheckDropdownLabel(rootId);
    });
  } else {
    panel.addEventListener('change', () => updateCheckDropdownLabel(rootId));
  }
}

function checkDropdownItem(value, label) {
  const wrap = document.createElement('label');
  wrap.className = 'checkdrop-item';
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.value = value;
  wrap.appendChild(cb);
  wrap.appendChild(document.createTextNode(label));
  return wrap;
}

// Dreifach-Zustand statt einfacher Checkbox (siehe Nutzerwunsch "auch
// anwählen, ausschließen, abwählen" für Genetik/EKH-Filter) - ein Klick
// zyklt neutral -> anwählen (UND/ODER-Einschluss, siehe
// applyClientFilters) -> ausschließen -> neutral. data-state trägt den
// aktuellen Zustand direkt am Element statt einer Checkbox, da es hier
// drei statt zwei Zustände sind.
const TRISTATE_CYCLE = { neutral: 'include', include: 'exclude', exclude: 'neutral' };

function checkDropdownTristateItem(value, label) {
  const wrap = document.createElement('div');
  wrap.className = 'checkdrop-item checkdrop-tristate';
  wrap.dataset.value = value;
  wrap.dataset.state = 'neutral';
  wrap.tabIndex = 0;
  wrap.setAttribute('role', 'button');
  const box = document.createElement('span');
  box.className = 'tristate-box';
  wrap.appendChild(box);
  wrap.appendChild(document.createTextNode(label));
  return wrap;
}

function cycleTristateItem(item) {
  item.dataset.state = TRISTATE_CYCLE[item.dataset.state] || 'neutral';
}

function updateCheckDropdownLabel(rootId) {
  const root = document.getElementById(rootId);
  const toggle = root.querySelector('.checkdrop-toggle');
  const checked = root.querySelectorAll('.checkdrop-panel input[type=checkbox]:checked, .checkdrop-panel .checkdrop-tristate:not([data-state="neutral"])');
  toggle.textContent = checked.length ? `${checked.length} ausgewählt` : 'Alle';
}

function getCheckDropdownSelected(rootId) {
  return [...document.querySelectorAll(`#${rootId} .checkdrop-panel input[type=checkbox]:checked`)].map((cb) => cb.value);
}

// Für Dreifach-Zustand-Dropdowns (siehe checkDropdownTristateItem) - statt
// eines flachen Arrays wie bei getCheckDropdownSelected zwei getrennte
// Listen, da "anwählen" (UND/ODER-Einschluss) und "ausschließen" fachlich
// unterschiedlich in die Filterung eingehen (siehe applyClientFilters).
function getCheckDropdownTristate(rootId) {
  const include = [];
  const exclude = [];
  document.querySelectorAll(`#${rootId} .checkdrop-panel .checkdrop-tristate`).forEach((item) => {
    if (item.dataset.state === 'include') include.push(item.dataset.value);
    else if (item.dataset.state === 'exclude') exclude.push(item.dataset.value);
  });
  return { include, exclude };
}

function setCheckDropdownTristate(rootId, state) {
  const include = new Set(state?.include || []);
  const exclude = new Set(state?.exclude || []);
  document.querySelectorAll(`#${rootId} .checkdrop-panel .checkdrop-tristate`).forEach((item) => {
    if (include.has(item.dataset.value)) item.dataset.state = 'include';
    else if (exclude.has(item.dataset.value)) item.dataset.state = 'exclude';
    else item.dataset.state = 'neutral';
  });
  updateCheckDropdownLabel(rootId);
}

function resetCheckDropdown(rootId) {
  document.querySelectorAll(`#${rootId} .checkdrop-panel input[type=checkbox]`).forEach((cb) => { cb.checked = false; });
  document.querySelectorAll(`#${rootId} .checkdrop-panel .checkdrop-tristate`).forEach((item) => { item.dataset.state = 'neutral'; });
  updateCheckDropdownLabel(rootId);
}

function setCheckDropdownSelected(rootId, values) {
  const wanted = new Set(values || []);
  document.querySelectorAll(`#${rootId} .checkdrop-panel input[type=checkbox]`).forEach((cb) => {
    cb.checked = wanted.has(cb.value);
  });
  updateCheckDropdownLabel(rootId);
}

// Holt ALLE Zeilen einer Supabase-Abfrage über .range()-Seiten, statt sich
// auf das serverseitige Standardlimit (PostgREST: 1000 Zeilen je Anfrage)
// zu verlassen - bei über 1000 Pferden im Gesamtbestand (siehe
// Nutzerfeedback bei der Pferd-Navigation, "count: 1082" trotz
// unfilterter Abfrage) fehlten sonst stillschweigend die hintersten
// Zeilen. queryBuilder muss ein noch nicht ausgeführter Supabase-Query
// sein (z.B. supabaseClient.from('horses').select('*')) - .range() wird
// hier je Seite selbst angehängt.
async function fetchAllRows(queryBuilder, pageSize = 1000) {
  // Stabile Sortierung nach id (an eine vorhandene Sortierung des Aufrufers
  // angehängt, sie bleibt maßgeblich): .range() OHNE ORDER BY liefert keine
  // garantierte Reihenfolge - zwischen zwei Seiten-Abrufen kann sich die
  // physische Zeilenreihenfolge ändern (z.B. wenn die Verwandtschafts-
  // Berechnung oder jemand Pferde aktualisiert), dann fehlen einzelne Pferde
  // in der zusammengesetzten Liste oder tauchen doppelt auf. Folge z.B.:
  // bei einzelnen Fohlen verschwanden die "Bestes Kind"-Sterne, weil ein
  // Geschwister im geladenen Bestand fehlte.
  queryBuilder = queryBuilder.order('id', { ascending: true });
  const rows = [];
  const seenIds = new Set();
  let from = 0;
  for (;;) {
    const { data, error } = await queryBuilder.range(from, from + pageSize - 1);
    if (error) return { data: rows.length ? rows : null, error };
    for (const row of data || []) {
      // Zeilen mit id nur einmal übernehmen (Sicherheitsnetz gegen Doppelte
      // an Seitengrenzen, falls zwischen zwei Abrufen ein Pferd neu
      // angelegt wurde).
      if (row && row.id !== undefined) {
        if (seenIds.has(row.id)) continue;
        seenIds.add(row.id);
      }
      rows.push(row);
    }
    if (!data || data.length < pageSize) break;
    from += pageSize;
  }
  return { data: rows, error: null };
}

// Genutzt beim direkten Bild-Paste (siehe horseForm.js) und bei der
// nachträglichen Bestandsbild-Komprimierung (siehe imageBackfill.js), um
// aus dem MIME-Type der hochzuladenden Datei eine Dateiendung abzuleiten.
const IMAGE_EXTENSION_BY_MIME_TYPE = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

// Verkleinert/komprimiert ein Bild vor dem Hochladen in den "horse-images"-
// Storage-Bucket (Egress: unkomprimierte Screenshots/Fotos waren bisher oft
// mehrere MB groß, wurden aber in der Übersichtstabelle nur als 40x40px-
// Thumbnail angezeigt - jede Zeile lud trotzdem das volle Originalbild).
// Genutzt sowohl beim direkten Bild-Paste (siehe horseForm.js) als auch bei
// der nachträglichen Bestandsbild-Komprimierung (siehe verwaltung.html).
// Läuft über eine <img>+<canvas>-Zwischenstation: auf max. 1600px lange
// Kante herunterskaliert (reicht für die größte Anzeige, das Hero-Bild im
// Profil, deutlich üppiger) und als JPEG mit 85% Qualität neu kodiert -
// das reduziert typische Foto-/Screenshot-Dateien um 80-95%, ohne sichtbar
// an Qualität zu verlieren. GIFs werden NICHT komprimiert (Animation ginge
// beim Neukodieren als JPEG verloren) und unverändert zurückgegeben.
// Schlägt die Kompression aus irgendeinem Grund fehl (z.B. sehr alter
// Browser ohne canvas.toBlob), wird einfach die Originaldatei zurückgegeben
// statt den Aufruf ganz abzubrechen.
async function compressImageFile(file, maxDimension = 1600, quality = 0.85) {
  if (file.type === 'image/gif') return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    // Nur übernehmen, wenn das Ergebnis tatsächlich kleiner ist (bei sehr
    // kleinen/bereits stark komprimierten Bildern kann JPEG durch den
    // Format-Wechsel gelegentlich größer werden als das Original).
    return blob && blob.size < file.size ? blob : file;
  } catch {
    return file;
  }
}

// --- Besitzernamen: einheitliche Schreibweise ---
// Nutzerwunsch 2026-11-15: Groß-/Kleinschreibung bei Besitzernamen (Bestandsabgleich,
// Besitzer wechseln, Formular, Verpaarungs-Log) einheitlich halten - "nawira13" wird
// automatisch zu "Nawira13", bei allen Konten. Als richtige Schreibweise gilt die
// HÄUFIGSTE unter den vorhandenen Pferden (Groß-/Kleinschreibung egal verglichen);
// bei Gleichstand die mit Großbuchstaben, dann alphabetisch. Unbekannte Namen
// (noch kein Pferd) bleiben, wie eingegeben (nur getrimmt).
function buildOwnerIndex(owners) {
  const variants = new Map(); // klein -> Map(Schreibweise -> Anzahl)
  for (const raw of owners || []) {
    const name = String(raw ?? '').trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (!variants.has(key)) variants.set(key, new Map());
    const m = variants.get(key);
    m.set(name, (m.get(name) || 0) + 1);
  }
  const index = new Map();
  for (const [key, m] of variants) {
    const best = [...m.entries()].sort((a, b) =>
      b[1] - a[1]
      || (/[A-ZÄÖÜ]/.test(b[0]) ? 1 : 0) - (/[A-ZÄÖÜ]/.test(a[0]) ? 1 : 0)
      || a[0].localeCompare(b[0], 'de'))[0][0];
    index.set(key, best);
  }
  return index;
}

function canonicalOwnerName(input, index) {
  const name = String(input ?? '').trim();
  if (!name) return '';
  return index?.get(name.toLowerCase()) || name;
}

// Besitzer-Index aus der Datenbank (einmal je Seite geladen, nur die Spalte
// "owner"); auf der Übersicht stattdessen der schon geladene Bestand
// (allHorsesCache), ohne zusätzlichen Abruf.
let ownerIndexPromise = null;
function loadOwnerIndex() {
  if (typeof allHorsesCache !== 'undefined' && allHorsesCache?.length) {
    return Promise.resolve(buildOwnerIndex(allHorsesCache.map((h) => h.owner)));
  }
  if (!ownerIndexPromise) {
    ownerIndexPromise = fetchAllRows(supabaseClient.from('horses').select('owner'))
      .then(({ data }) => buildOwnerIndex((data || []).map((h) => h.owner)))
      .catch(() => new Map());
  }
  return ownerIndexPromise;
}

async function canonicalOwner(input) {
  return canonicalOwnerName(input, await loadOwnerIndex());
}

// Bekannte Besitzer fuer Auswahllisten: je Name nur die richtige Schreibweise.
function knownOwnerNames(index) {
  return [...index.values()].sort((a, b) => a.localeCompare(b, 'de'));
}

// Hinweis "2 Jahre alt" (Übersicht): alle Pferde im 3. Spieljahr (Alter genau 2 Jahre), die nicht
// als erledigt abgehakt sind. Sie fallen mit dem 3. Geburtstag von selbst heraus.
function horsesAgedTwo(horses, doneIds = []) {
  const done = new Set(doneIds);
  return (horses || []).filter((h) => gameAgeYearsMonths(h.birthdate)?.years === 2 && !done.has(h.id));
}

// --- Hengst-Abzeichen ("Entthront"/"Krone", Übersicht) ---
// Nutzerwunsch 2026-12-16: zwei verschiedene Kronen - je nachdem, ob es um Söhne DERSELBEN
// oder einer FREMDEN Rasse geht.
// - type (gleiche Rasse): 'crown' (goldene Krone) = ZZL und noch kein Sohn derselben Rasse;
//   'outclassed' (Silbermedaille) = ein Sohn derselben Rasse ist überall besser.
// - foreign (fremde Rasse, unabhängig davon): 'silver' (silberne Krone) = ZZL und mindestens ein
//   Sohn einer anderen Rasse; 'bronze' (Bronzemedaille) = ein Sohn einer anderen Rasse ist
//   überall besser (ersetzt die silberne Krone, gilt wie "Entthront" auch ohne ZZL).
// sons: [{ breed, ... }]; isBetter(son) sagt, ob der Sohn in allen Werten besser ist.
function stallionBadgeState({ breed, breedingAllowed, sons = [], isBetter }) {
  const same = sons.filter((s) => s.breed === breed);
  const other = sons.filter((s) => s.breed !== breed);
  let type = null;
  if (!same.length) type = breedingAllowed === true ? 'crown' : null;
  else if (same.some(isBetter)) type = 'outclassed';
  let foreign = null;
  if (other.length) foreign = other.some(isBetter) ? 'bronze' : (breedingAllowed === true ? 'silver' : null);
  return type || foreign ? { type, foreign } : null;
}

// --- Pferdebilder im eigenen Speicher (Bucket "horse-images") ---
// Nutzerwunsch 2026-10-14: Bilder liegen im eigenen Speicher (statt nur als Link
// auf das Spiel, wo sie verschwinden koennen), werden nur beim Aendern der
// Bild-Adresse neu geholt und beim Loeschen des Pferds mitgeloescht. Die
// Edge Function store-horse-image (supabase/functions) holt das Spielbild beim
// Speichern ab, verkleinert es und legt es unter <pferde-id>/<zeitstempel>.png|jpg
// plus kleiner Vorschau <zeitstempel>_t.png|jpg ab (siehe migration_049).
const HORSE_IMAGE_BUCKET = 'horse-images';

// Kleine Vorschau-Datei zu einem gespeicherten Pferdebild (nur fuer Bilder im
// Pferde-Ordner-Format, sonst die Adresse unveraendert) - fuer die kleinen
// Bilder der Uebersichtstabelle.
function horseImageThumbUrl(url) {
  if (typeof url !== 'string') return url;
  return url.replace(/(\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/\d+)\.(png|jpg)$/i, '$1_t.$2');
}

// Pfad im Bucket, falls die Adresse auf eine Datei im eigenen Bucket zeigt.
function horseImageStoragePath(url) {
  if (typeof url !== 'string') return null;
  const prefix = supabaseClient.storage.from(HORSE_IMAGE_BUCKET).getPublicUrl('').data.publicUrl;
  return url.startsWith(prefix) ? decodeURIComponent(url.slice(prefix.length)) : null;
}

// Holt/verkleinert/speichert das Bild eines gespeicherten Pferds (Edge Function).
// Liefert { status, ... } - "stored" bei Erfolg, sonst bleibt die Bild-Adresse
// unveraendert (z.B. "fetch-failed" bei einem toten Spiel-Link). Wirft nie.
async function storeHorseImage(horseId) {
  try {
    const { data, error } = await supabaseClient.functions.invoke('store-horse-image', { body: { horse_id: horseId } });
    if (error) return { status: 'error', error: error.message };
    return data || { status: 'error', error: 'leere Antwort' };
  } catch (e) {
    return { status: 'error', error: String(e?.message || e) };
  }
}

// Loescht die Datei(en) einer ersetzten/entfernten Bild-Adresse im eigenen
// Bucket (Bild und Vorschau). Aeltere Dateien ohne Pferde-Ordner koennen von
// mehreren Pferden gemeinsam genutzt werden - die werden nur geloescht, wenn
// kein Pferd mehr darauf zeigt. Best-effort, wirft nie.
async function removeStoredHorseImage(url) {
  try {
    const path = horseImageStoragePath(url);
    if (!path) return;
    if (!path.includes('/')) {
      const { count } = await supabaseClient.from('horses').select('id', { count: 'exact', head: true }).eq('image_url', url);
      if (count) return;
    }
    const paths = [path];
    const thumbPath = horseImageStoragePath(horseImageThumbUrl(url));
    if (thumbPath && thumbPath !== path) paths.push(thumbPath);
    await supabaseClient.storage.from(HORSE_IMAGE_BUCKET).remove(paths);
  } catch (e) {
    console.warn('Bild im Speicher konnte nicht entfernt werden:', e);
  }
}

// Loescht Pferde UND ihre Bilder im eigenen Speicher (einheitlich fuer alle
// Loesch-Stellen). Liefert { error }; die Bilder werden erst nach erfolgreichem
// Loeschen der Pferde entfernt (best-effort).
async function deleteHorsesAndImages(ids) {
  const list = (Array.isArray(ids) ? ids : [ids]).filter(Boolean);
  if (!list.length) return { error: null };
  const { data: rows } = await supabaseClient.from('horses').select('id, image_url').in('id', list);
  const { error } = await supabaseClient.from('horses').delete().in('id', list);
  if (error) return { error };
  try {
    const bucket = supabaseClient.storage.from(HORSE_IMAGE_BUCKET);
    const paths = [];
    for (const id of list) {
      const { data: files } = await bucket.list(id);
      (files || []).forEach((f) => paths.push(id + '/' + f.name));
    }
    if (paths.length) await bucket.remove(paths);
    for (const r of rows || []) {
      const p = horseImageStoragePath(r.image_url);
      if (p && !p.includes('/')) await removeStoredHorseImage(r.image_url);
    }
  } catch (e) {
    console.warn('Bilder gelöschter Pferde konnten nicht entfernt werden:', e);
  }
  return { error: null };
}

// Ersatz für window.prompt() - native prompt()-Dialoge werden in manchen
// Browsern/Kontexten (z.B. eingebettete Ansichten, manche mobile Browser,
// nach "Diese Seite daran hindern, weitere Dialoge zu erstellen") ohne
// jede Fehlermeldung stillschweigend unterdrückt, der Dialog erscheint
// dann einfach nie (Nutzer-Feedback "als Vorlage speichern geht nicht").
// Erwartet ein #prompt-modal mit #prompt-modal-title/-label/-input/
// -ok/-cancel im aktuellen HTML (siehe index.html/verpaarung.html).
// Verhält sich wie prompt(): löst mit dem eingegebenen Text auf, oder mit
// null bei "Abbrechen"/Escape.
function showPromptModal(title, label, defaultValue) {
  return new Promise((resolve) => {
    const modal = document.getElementById('prompt-modal');
    document.getElementById('prompt-modal-title').textContent = title;
    document.getElementById('prompt-modal-label').textContent = label;
    const input = document.getElementById('prompt-modal-input');
    const okBtn = document.getElementById('prompt-modal-ok');
    const cancelBtn = document.getElementById('prompt-modal-cancel');
    input.value = defaultValue || '';
    modal.hidden = false;
    input.focus();
    input.select();

    const cleanup = () => {
      modal.hidden = true;
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      input.removeEventListener('keydown', onKeydown);
    };
    const onOk = () => { const value = input.value; cleanup(); resolve(value); };
    const onCancel = () => { cleanup(); resolve(null); };
    const onKeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); onOk(); }
      else if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
    };
    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    input.addEventListener('keydown', onKeydown);
  });
}

// Ersatz für window.confirm() - dieselbe stillschweigende Unterdrückung
// wie bei window.prompt() (siehe showPromptModal oben), betraf u.a. das
// Löschen eigener Dashboard-Kacheln (Nutzer-Feedback "löschen
// funktioniert nicht"). Erwartet ein #confirm-modal mit #confirm-modal-
// title/-message/-ok/-cancel im aktuellen HTML. Verhält sich wie
// confirm(): löst mit true (OK) oder false (Abbrechen/Escape) auf.
function showConfirmModal(title, message, okLabel) {
  return new Promise((resolve) => {
    const modal = document.getElementById('confirm-modal');
    document.getElementById('confirm-modal-title').textContent = title;
    document.getElementById('confirm-modal-message').textContent = message;
    const okBtn = document.getElementById('confirm-modal-ok');
    const cancelBtn = document.getElementById('confirm-modal-cancel');
    okBtn.textContent = okLabel || 'OK';
    modal.hidden = false;
    okBtn.focus();

    const cleanup = () => {
      modal.hidden = true;
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      document.removeEventListener('keydown', onKeydown);
    };
    const onOk = () => { cleanup(); resolve(true); };
    const onCancel = () => { cleanup(); resolve(false); };
    const onKeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); onOk(); }
      else if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
    };
    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    document.addEventListener('keydown', onKeydown);
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    parseHorseText, HORSE_TAG_OPTIONS, tagColor, tagsBadgesHtml, formatTimestamp, formatAge,
    gameAgeDays, gameAgeYears, gameAgeYearsMonths, matchesTags,
    // Farbgenetik-Ableitung (siehe tests/parser.test.js) - reine Funktionen
    // ohne DOM-Abhängigkeit, deshalb auch unter Node testbar.
    normalizeBreed, inferGeneticHintsFromPhenotype, isUntestedLocusValue,
    extractPresentAlleles, isHomozygousPresent, homozygousPresentHints,
    isDoubledAllele, halveDoubledAllele, pintoPatternsFromColors,
    presentGenesSummary, parentHomozygousLoci, parentColorHints,
    pintoParentHints, parentsMightHavePearl, missingDataLabels,
    TRISTATE_CYCLE, cycleTristateItem, findPedigreeSuspects, fetchAllRows, genderGroup, horseImageThumbUrl, stallionBadgeState, horsesAgedTwo, buildOwnerIndex, canonicalOwnerName, knownOwnerNames,
    RECESSIVE_CARRIER_TRAITS, isVisiblyHomozygousForTrait,
  };
}
