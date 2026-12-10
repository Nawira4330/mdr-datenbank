-- Migration: Ansicht "ehemalige_eltern" - Werte gelöschter Pferde, die noch Nachkommen haben.
--
-- Wird ein Pferd gelöscht, das in der Datenbank noch Nachkommen hat, verlieren diese im
-- Stammbaum bisher dessen Werte (Ext/Int/Farbgenetik/GP): der Stammbaum eines Kindes
-- speichert nur Name, Rasse und GP-Schnappschuss, alles Weitere kam aus dem Datensatz des
-- Elternteils in "horses". Die Referenzkopie (foal_reference_data, siehe migration_011) bleibt
-- dagegen nach dem Löschen erhalten. Diese Ansicht liefert je Name die neueste Referenzkopie
-- aller Pferde, die (a) nicht mehr in "horses" stehen und (b) noch Vater oder Mutter
-- mindestens eines vorhandenen Pferds sind. Die Übersicht (Farbgenetik, Bestes-Kind-Sterne)
-- greift darauf zurück; Stammbaum-Reiter und Discord-Bot fragen die Referenzkopie direkt ab.
--
-- Nur die Spalten, die dafür gebraucht werden (kein raw_text, kein Stammbaum): hält die
-- Datenmenge klein (rund 200 Zeilen). "exterior_genetics" enthält wie in der Übersicht nur den
-- Teil "overall". "updated_at" und "id" dienen dem Zwischenspeicher/Seitenabruf der App.
--
-- security_invoker: die Zeilenregeln des abfragenden Kontos gelten (wie bei den Tabellen selbst).
--
-- Im Supabase Dashboard unter "SQL Editor" einfügen und ausführen. Ohne diese Migration läuft
-- alles wie bisher (die App ignoriert die fehlende Ansicht).

create or replace view public.ehemalige_eltern
with (security_invoker = on) as
with eltern as (
  select distinct v.n as name
  from public.horses h
  cross join lateral (values
    (h.pedigree -> 'ancestors' -> 0 ->> 'name'),
    (h.pedigree -> 'ancestors' -> 1 ->> 'name'),
    (h.pedigree -> 1 ->> 'name'),
    (h.pedigree -> 2 ->> 'name')
  ) as v(n)
  where v.n is not null and v.n <> '' and v.n <> 'Unbekannt'
)
select distinct on (r.name)
  r.id, r.name, r.gender, r.breed, r.coat_color, r.notes, r.colors, r.color_gene_overrides,
  r.exterior_descriptive, r.exterior_genetics -> 'overall' as exterior_genetics, r.temperament,
  r.tournament_potential, r.owner, r.breeding_allowed, r.updated_at
from public.foal_reference_data r
join eltern e on e.name = r.name
where not exists (select 1 from public.horses h2 where h2.name = r.name)
order by r.name, r.updated_at desc, r.id;

grant select on public.ehemalige_eltern to authenticated, anon;
