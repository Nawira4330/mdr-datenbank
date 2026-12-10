-- Migration: Referenzkopien (foal_reference_data) nur noch vom Admin änderbar/löschbar
-- + Ansicht "geloeschte_pferde" für die Übersicht (Häkchen "Gelöschte Pferde").
--
-- 1. Bisher durfte jedes eingeloggte Konto Referenzkopien über die Schnittstelle ändern oder
--    löschen (migration_011: "using (true)"). Das war nötig, weil der Kopier-Trigger
--    copy_horse_to_reference_data() beim Speichern eines Pferds mit den Rechten des speichernden
--    Kontos schreibt. Jetzt:
--    - Der Kopier-Trigger läuft mit den Rechten seines Besitzers (security definer) - das
--      normale Speichern/Ändern von Pferden funktioniert unverändert für alle Konten.
--    - Direktes UPDATE und DELETE auf foal_reference_data dürfen nur noch die beiden Admin-Konten
--      (dieselbe Liste wie ADMIN_EMAILS in js/auth.js, hier serverseitig per E-Mail-Claim
--      geprüft, wie schon bei migration_045). INSERT bleibt für alle eingeloggten Konten offen
--      (das Fohlen-Popup im Verpaarungs-Log legt so nicht behaltene Fohlen an), Lesen ebenso.
--    Das Löschen eines ACCOUNTS löscht weiterhin dessen Kopien mit (Fremdschlüssel "on delete
--    cascade") - das ist kein Zugriff über die Schnittstelle.
--
-- 2. Ansicht geloeschte_pferde: je Name die neueste Kopie eines behaltenen Pferds, das nicht
--    mehr in "horses" steht (weder mit dieser ID noch unter diesem Namen). Spalten und Namen
--    entsprechen der Übersichtsliste (exterior_genetics nur "overall", pedigree_father/_mother =
--    die ersten zwei Vorfahren), damit die Übersicht die Zeilen wie normale Pferde anzeigen kann.
--    Nicht enthalten: Schlagwörter und Geburtsdatum (werden in der Kopie nicht gespeichert).
--
-- Im Supabase Dashboard unter "SQL Editor" einfügen und ausführen.

-- 1. Kopier-Trigger mit den Rechten des Funktionsbesitzers
alter function public.copy_horse_to_reference_data() security definer;
alter function public.copy_horse_to_reference_data() set search_path = public;

-- Nur der Trigger selbst soll die Funktion nutzen
revoke all on function public.copy_horse_to_reference_data() from public, anon, authenticated;

drop policy if exists "foal_reference_data_update_authenticated" on public.foal_reference_data;
drop policy if exists "foal_reference_data_update_admin" on public.foal_reference_data;
create policy "foal_reference_data_update_admin" on public.foal_reference_data
  for update to authenticated
  using ((auth.jwt() ->> 'email') in ('lisa-jacobi@hotmail.com', 'nawira13@benutzer.mdr-datenbank.local'))
  with check ((auth.jwt() ->> 'email') in ('lisa-jacobi@hotmail.com', 'nawira13@benutzer.mdr-datenbank.local'));

drop policy if exists "foal_reference_data_delete_authenticated" on public.foal_reference_data;
drop policy if exists "foal_reference_data_delete_admin" on public.foal_reference_data;
create policy "foal_reference_data_delete_admin" on public.foal_reference_data
  for delete to authenticated
  using ((auth.jwt() ->> 'email') in ('lisa-jacobi@hotmail.com', 'nawira13@benutzer.mdr-datenbank.local'));

-- 2. Ansicht für gelöschte Pferde (security_invoker: die Zeilenregeln des abfragenden Kontos gelten)
create or replace view public.geloeschte_pferde
with (security_invoker = on) as
select distinct on (r.name)
  r.id, r.name, r.external_id, r.gender, r.breed, r.breed_composition, r.coat_color, r.disease_free,
  r.owner, r.breeding_allowed, r.hlp_slp, r.genetic_diseases, r.disease_gene_overrides, r.colors,
  r.color_gene_overrides, r.exterior_genetics -> 'overall' as exterior_genetics, r.exterior_descriptive,
  r.temperament, r.tournament_potential,
  coalesce(r.pedigree -> 'ancestors' -> 0, r.pedigree -> 1) as pedigree_father,
  coalesce(r.pedigree -> 'ancestors' -> 1, r.pedigree -> 2) as pedigree_mother,
  r.notes, r.image_url, r.updated_at
from public.foal_reference_data r
where r.kept
  and r.name is not null
  and not exists (
    select 1 from public.horses h
    where h.name = r.name or (r.horse_id is not null and h.id = r.horse_id)
  )
order by r.name, r.updated_at desc, r.id;

grant select on public.geloeschte_pferde to authenticated;
