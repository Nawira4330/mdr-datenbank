-- Migration: gespeicherte Vorlagen für den Verpaarungsratgeber im
-- Zuchtplaner (MDR-Planer) je Konto - Partner-Rassen, Schwerpunkt,
-- Sortierung, Farbwünsche, Schlagwörter, Besitzer. Angelegt/bearbeitet in
-- einstellungen.html (js/zuchtplanerVorlagen.js) oder direkt im Zuchtplaner
-- (mdr-planer/js/vorlagen.js). "is_default" = beim Öffnen automatisch
-- angewendete Vorlage (höchstens eine je Konto).
--
-- Im Supabase Dashboard unter "SQL Editor" einfuegen und ausfuehren.

create table if not exists public.zuchtplaner_presets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  settings jsonb not null,
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  unique (user_id, name)
);

create unique index if not exists zuchtplaner_presets_one_default
  on public.zuchtplaner_presets (user_id) where is_default;

alter table public.zuchtplaner_presets enable row level security;

drop policy if exists "zuchtplaner_presets_select_own" on public.zuchtplaner_presets;
create policy "zuchtplaner_presets_select_own" on public.zuchtplaner_presets
  for select to authenticated using (auth.uid() = user_id);

drop policy if exists "zuchtplaner_presets_insert_own" on public.zuchtplaner_presets;
create policy "zuchtplaner_presets_insert_own" on public.zuchtplaner_presets
  for insert to authenticated with check (auth.uid() = user_id);

drop policy if exists "zuchtplaner_presets_update_own" on public.zuchtplaner_presets;
create policy "zuchtplaner_presets_update_own" on public.zuchtplaner_presets
  for update to authenticated using (auth.uid() = user_id);

drop policy if exists "zuchtplaner_presets_delete_own" on public.zuchtplaner_presets;
create policy "zuchtplaner_presets_delete_own" on public.zuchtplaner_presets
  for delete to authenticated using (auth.uid() = user_id);
