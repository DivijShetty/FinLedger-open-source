-- Regional preferences: let users update their own time zone, currency, date
-- format and time format. Currency changes only the denomination that formats
-- integer amounts; it never converts or rewrites stored financial values.

alter table public.user_preferences
  drop constraint user_preferences_date_format_check;

alter table public.user_preferences
  add constraint user_preferences_date_format_check
  check (date_format in ('DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD', 'DD MMM YYYY'));

alter table public.user_preferences
  add column time_format text not null default '12h'
    constraint user_preferences_time_format_check check (time_format in ('12h', '24h'));

-- ISO 4217 currencies with two decimal minor units, so every amount stays
-- representable exactly in the existing integer-paise storage model.
alter table public.user_preferences
  drop constraint user_preferences_currency_check;

alter table public.user_preferences
  add constraint user_preferences_currency_check
  check (
    currency in (
      'AED', 'ARS', 'AUD', 'BDT', 'BGN', 'BRL', 'CAD', 'CHF',
      'CNY', 'COP', 'CZK', 'DKK', 'EGP', 'EUR', 'GBP', 'GHS',
      'HKD', 'HUF', 'IDR', 'ILS', 'INR', 'KES', 'KZT', 'LKR',
      'MAD', 'MXN', 'MYR', 'NGN', 'NOK', 'NPR', 'NZD', 'PEN',
      'PHP', 'PKR', 'PLN', 'QAR', 'RON', 'RUB', 'SAR', 'SEK',
      'SGD', 'THB', 'TRY', 'TWD', 'TZS', 'UAH', 'USD', 'ZAR'
    )
  );

-- Accept only identifiers known to the database's IANA time zone catalogue.
create or replace function private.is_valid_time_zone(p_zone text)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1 from pg_catalog.pg_timezone_names where name = p_zone
  );
$$;

create or replace function private.validate_user_preferences_timezone()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not private.is_valid_time_zone(new.timezone) then
    raise exception 'Unknown time zone: %', new.timezone using errcode = '22023';
  end if;
  return new;
end;
$$;

create trigger user_preferences_timezone_check
  before insert or update of timezone on public.user_preferences
  for each row execute function private.validate_user_preferences_timezone();

-- Existing RLS still restricts rows to the current user; the column grant
-- restricts which preferences may be written.
grant update (timezone, currency, date_format, time_format)
  on table public.user_preferences to authenticated;
