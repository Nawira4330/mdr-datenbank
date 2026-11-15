-- Migration: Beim Besitzerwechsel wird auch horses.user_id auf den Account des neuen
-- Besitzers gesetzt.
--
-- Hintergrund: horses.user_id ist mit "on delete cascade" an den Account gebunden, der
-- das Pferd angelegt hat. Wechselt ein Pferd den Besitzer (Bestandsabgleich, "Besitzer
-- wechseln", Formular), blieb user_id beim alten Account - wird der gelöscht, verschwinden
-- auch alle Pferde, die längst jemand anderem gehören (Fall Bella_99: Account lässt sich
-- nicht löschen / würde Pferde mitnehmen).
--
-- Regel: Der Account zu einem Besitzernamen ist der Login "<name>@benutzer.mdr-datenbank.local"
-- (siehe resolveLoginEmail in js/auth.js, Groß-/Kleinschreibung egal). Gibt es so einen
-- Account, wird user_id des Pferds darauf gesetzt - bei JEDEM UPDATE, das den Besitzer ändert
-- (App, Bot oder SQL). Gibt es keinen passenden Account (z.B. Name mit Leerzeichen oder noch
-- kein Konto), bleibt user_id unverändert. Die Referenzkopie (foal_reference_data) wird hier
-- gleich mit umgehängt: der bestehende Kopier-Trigger (copy_horse_to_reference_data) setzt
-- user_id nur beim ERSTEN Anlegen der Kopie, nie bei späteren Änderungen - sonst bliebe sie
-- beim alten Account und würde mit dessen Löschung verschwinden.
--
-- Bestehende Pferde werden NICHT angefasst (nur künftige Besitzerwechsel).
--
-- Im Supabase Dashboard unter "SQL Editor" einfügen und ausführen.

create or replace function public.horses_set_user_id_on_owner_change()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_id uuid;
begin
  if new.owner is distinct from old.owner and nullif(trim(new.owner), '') is not null then
    select id into v_id
    from auth.users
    where lower(email) = lower(trim(new.owner)) || '@benutzer.mdr-datenbank.local'
    limit 1;
    if v_id is not null then
      new.user_id := v_id;
      update public.foal_reference_data set user_id = v_id where horse_id = new.id and user_id is distinct from v_id;
    end if;
  end if;
  return new;
end;
$$;

-- Nur der Trigger selbst soll die Funktion nutzen (sie liest auth.users).
revoke all on function public.horses_set_user_id_on_owner_change() from public, anon, authenticated;

-- Name beginnt mit "horses_o...": läuft vor horses_set_updated_at (Trigger feuern alphabetisch).
drop trigger if exists horses_owner_user_id on public.horses;
create trigger horses_owner_user_id
before update of owner on public.horses
for each row execute function public.horses_set_user_id_on_owner_change();
