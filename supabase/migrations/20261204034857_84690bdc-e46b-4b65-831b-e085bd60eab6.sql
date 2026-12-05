create or replace function private.request_fingerprint(p_payload jsonb) returns text language plpgsql immutable set search_path = pg_catalog as $$
declare p jsonb := p_payload;
begin
 if p ? 'entries' and jsonb_typeof(p->'entries')='array' then
   p := jsonb_set(p,'{entries}',coalesce((select jsonb_agg(value order by value->>'account_id',value->>'amount_paise') from jsonb_array_elements(p->'entries')),'[]'::jsonb));
 end if;
 return encode(sha256(convert_to(p::text,'UTF8')),'hex');
end $$;
revoke all on function private.request_fingerprint(jsonb) from public, anon, authenticated;
create or replace function private.claim_request(p_uid uuid,p_request_id uuid,p_kind text,p_target uuid,p_payload jsonb)
returns table(seen boolean,result_id uuid) language plpgsql security definer set search_path = public as $$
declare r public.ledger_requests%rowtype; fp text := private.request_fingerprint(p_payload);
begin
 if p_request_id is null then raise exception 'A request id is required'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_uid::text||p_request_id::text,0));
 select * into r from public.ledger_requests where user_id=p_uid and request_id=p_request_id;
 if not found then return query select false,null::uuid; return; end if;
 if r.kind<>p_kind or r.target_id is distinct from p_target or r.fingerprint not in (fp,md5(p_payload::text)) then
  raise exception 'This request ID was already used for a different operation';
 end if;
 return query select true,r.result_id;
end $$;
create or replace function private.finish_request(p_uid uuid,p_request_id uuid,p_kind text,p_target uuid,p_payload jsonb,p_result uuid)
returns void language sql security definer set search_path = public as $$
 insert into public.ledger_requests(user_id,request_id,kind,target_id,fingerprint,result_id)
 values(p_uid,p_request_id,p_kind,p_target,private.request_fingerprint(p_payload),p_result);
$$;
create or replace function private.check_refund_cap(p_id uuid) returns void language plpgsql set search_path=public as $$
declare t public.transactions%rowtype; o public.transactions%rowtype; total_refunded bigint; original_amount bigint;
begin
 select * into t from public.transactions where id=p_id;
 if not found then return; end if;
 if t.type='refund' and t.refund_of_id is not null then
   select * into o from public.transactions where id=t.refund_of_id;
 elsif t.type='expense' or exists(select 1 from public.transactions where refund_of_id=p_id and status='posted') then
   o := t;
 else return; end if;
 select coalesce(sum(e.amount_paise),0) into total_refunded from public.transactions r join public.transaction_entries e on e.transaction_id=r.id
 where r.refund_of_id=o.id and r.status='posted';
 select -coalesce(sum(amount_paise),0) into original_amount from public.transaction_entries where transaction_id=o.id;
 if (total_refunded>0 or (t.type='refund' and t.status='posted')) and (o.type<>'expense' or o.status<>'posted' or o.user_id<>t.user_id) then
   raise exception 'Active refunds require a posted expense belonging to the same owner';
 end if;
 if total_refunded>original_amount then raise exception 'Refunds exceed the original expense'; end if;
 if exists(select 1 from public.transactions r where r.refund_of_id=o.id and r.status='posted' and
 (r.occurred_at at time zone 'Asia/Kolkata')::date < (o.occurred_at at time zone 'Asia/Kolkata')::date) then
   raise exception 'A refund cannot be dated before its original expense';
 end if;
end $$;
create or replace function private.category_selection_guard() returns trigger language plpgsql security definer set search_path=public as $$
begin
 if new.category_id is not null and (tg_op='INSERT' or new.category_id is distinct from old.category_id) then
   perform 1 from public.categories where id=new.category_id and user_id=new.user_id and archived_at is null for share;
   if not found then raise exception 'Choose an active category'; end if;
 end if;
 return new;
end $$;
revoke all on function private.category_selection_guard() from public,anon,authenticated;
create trigger transactions_category_selection before insert or update on public.transactions for each row execute function private.category_selection_guard();