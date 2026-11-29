-- Konto moze powstac WYLACZNIE dla adresu z listy dostepu (uprawnienia_startowe).
-- Publiczna rejestracja w Supabase Auth byla wlaczona (audyt 29.11.2026): obcy po
-- rejestracji dostawal role kierownika i mogl czytac cennik, MPK i zakupy z Optimy
-- (polityki SELECT "true" dla zalogowanych). Blad w wyzwalaczu wycofuje zalozenie konta.
create or replace function public.obsluz_nowego_uzytkownika()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_seed public.uprawnienia_startowe%rowtype;
begin
  select * into v_seed from public.uprawnienia_startowe where lower(email) = lower(new.email);
  if v_seed.email is null then
    raise exception 'Rejestracja jest zamknieta - konta zaklada administrator w aplikacji.'
      using errcode = 'insufficient_privilege';
  end if;

  insert into public.profiles (id, email, imie_nazwisko, rola, chroniony)
  values (new.id, new.email, coalesce(v_seed.imie_nazwisko, split_part(new.email, '@', 1)),
          v_seed.rola, coalesce(v_seed.chroniony, false))
  on conflict (id) do nothing;

  if v_seed.mpk is not null then
    insert into public.profile_mpk (profile_id, mpk_kod)
    select new.id, unnest(v_seed.mpk) on conflict do nothing;
  end if;
  return new;
end $function$;
