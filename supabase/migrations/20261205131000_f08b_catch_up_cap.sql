-- F08-B: bound recurrence catch-up work per invocation -----------------------
-- recurrence_catch_up() posted every due occurrence in one call. A rule left
-- dormant for years could queue thousands of ledger postings in a single request
-- (and each sync retried them all). Post at most 200 occurrences per run; the
-- rest stay 'upcoming' and are picked up by the next sync. Nothing is lost: a
-- retry is also idempotent by occurrence id.

create or replace function private.recurrence_catch_up(p_uid uuid) returns int
language plpgsql security definer set search_path = public as $$
declare o record; n int := 0; v_cap constant int := 200;
begin
  for o in
    select o2.id from public.recurrence_occurrences o2
      join public.recurrence_rules r on r.id = o2.rule_id and r.user_id = o2.user_id
     where o2.user_id = p_uid and o2.status = 'upcoming' and r.status = 'active' and r.auto_post
       and o2.due_at <= now()
     order by o2.due_at
  loop
    exit when n >= v_cap;
    begin
      perform private.post_occurrence(p_uid, private.stable_uuid('auto:' || o.id::text), o.id, null, null, null, null, null, null);
      n := n + 1;
    exception when others then
      update public.recurrence_occurrences set last_error = left(sqlerrm, 200) where id = o.id;
    end;
  end loop;
  return n;
end; $$;

revoke execute on function private.recurrence_catch_up(uuid) from public, anon, authenticated;
