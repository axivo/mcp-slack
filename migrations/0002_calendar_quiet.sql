-- =============================================================================
-- 0002 - calendar quiet - a repeating event does not ring an agent that is at work
-- =============================================================================

-- A repeating event is a safety net for an agent whose pushes may stop. An agent
-- that called a tool of this server within the repeat is not cut off, so the
-- ring would only cost it a turn: it is not made, and an alarm of the event
-- that waits is delivered, so it never rings late. A one-shot always rings.
create or replace function calendar_due() returns void
language plpgsql
set search_path from current
as $$
declare
  item record;
  local timestamp;
  jumps bigint;
  seconds numeric;
begin
  for item in select * from calendar where due_at <= now() order by due_at for update skip locked loop
    seconds := case item.unit when 'week' then 604800 when 'day' then 86400 when 'hour' then 3600 when 'minute' then 60 end * item.every;
    if item.every is not null and exists (select 1 from agent where id = item.agent and seen_at > now() - make_interval(secs => seconds::double precision)) then
      update alarm set delivered_at = now() where calendar = item.id and delivered_at is null;
    else
      update alarm set rings = rings + 1 where calendar = item.id and delivered_at is null;
      if not found then
        insert into alarm (agent, calendar, note, due_at) values (item.agent, item.id, item.note, item.due_at);
      end if;
      perform pg_notify('slack_event', 'alarm:' || item.agent);
    end if;
    begin
      if item.every is null then
        delete from calendar where id = item.id;
      elsif item.unit in ('minute', 'hour') then
        jumps := floor(extract(epoch from now() - item.due_at) / seconds) + 1;
        update calendar set due_at = item.due_at + make_interval(secs => (jumps * seconds)::double precision) where id = item.id;
      else
        local := item.due_at at time zone item.zone;
        jumps := floor(extract(epoch from (now() at time zone item.zone) - local) / seconds) + 1;
        update calendar set due_at = (local + make_interval(days => (jumps * item.every * case item.unit when 'week' then 7 else 1 end)::int)) at time zone item.zone where id = item.id;
      end if;
    exception when others then
      delete from calendar where id = item.id;
    end;
  end loop;
end
$$;

insert into platform_migrations (version, name) values (2, 'calendar_quiet');
