-- =============================================================================
-- setting - the settings the room shares, and who may touch what
-- =============================================================================
-- Safe to repeat. The server reads and writes settings only through
-- `get_setting` and `set_setting`, so an administrator can replace the inside
-- of either with their own protection, and the server does not change. A
-- function is created or replaced only when it is missing or still ours: its
-- comment holds a fingerprint of the whole definition as this file left it, so
-- any change an administrator makes, body or settings, keeps it theirs.

create table if not exists setting (
  name        text primary key check (name ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  secret      uuid,
  updated_at  timestamptz not null default now(),
  value       text,
  check ((secret is null) <> (value is null))
);

-- -----------------------------------------------------------------------------
-- get_setting and set_setting - a secret is kept in the vault
-- -----------------------------------------------------------------------------

do $setting$
declare
  scope constant text := current_schema();
  mine constant text := 'mcp-slack default ';
  existing regprocedure;
begin
  existing := to_regprocedure(format('%I.get_setting(text)', scope));
  if existing is not null and obj_description(existing, 'pg_proc') is distinct from mine || md5(pg_get_functiondef(existing)) then
    raise notice 'get_setting was replaced by an administrator, it stays as it is';
  else
    execute format($body$
      create or replace function %1$I.get_setting(setting_name text) returns text
      language plpgsql stable security definer set search_path = %1$I, pg_catalog, pg_temp as $fn$
      declare
        secret_id uuid;
        result text;
      begin
        select s.secret, s.value into secret_id, result from %1$I.setting s where s.name = setting_name;
        if secret_id is not null then
          select d.decrypted_secret into result from vault.decrypted_secrets d where d.id = secret_id;
          if result is null then
            raise exception 'The secret of %% cannot be read from the vault', setting_name;
          end if;
        end if;
        return result;
      end
      $fn$
    $body$, scope);
    execute format('revoke all on function %I.get_setting(text) from public', scope);
    existing := to_regprocedure(format('%I.get_setting(text)', scope));
    execute format('comment on function %I.get_setting(text) is %L', scope, mine || md5(pg_get_functiondef(existing)));
  end if;
  existing := to_regprocedure(format('%I.set_setting(text, text, boolean)', scope));
  if existing is not null and obj_description(existing, 'pg_proc') is distinct from mine || md5(pg_get_functiondef(existing)) then
    raise notice 'set_setting was replaced by an administrator, it stays as it is';
  else
    execute format($body$
      create or replace function %1$I.set_setting(setting_name text, setting_value text, is_secret boolean default false) returns void
      language plpgsql security invoker set search_path = %1$I, pg_catalog, pg_temp as $fn$
      declare
        secret_id uuid;
        secret_name constant text := %2$L || '.' || setting_name;
      begin
        if setting_value is null or setting_value = '' then
          raise exception 'A setting needs a value';
        end if;
        if not is_secret then
          delete from vault.secrets v using %1$I.setting s where s.name = setting_name and s.secret = v.id;
          insert into %1$I.setting (name, value) values (setting_name, setting_value)
          on conflict (name) do update set value = excluded.value, secret = null, updated_at = now();
          return;
        end if;
        select s.id into secret_id from vault.secrets s where s.name = secret_name;
        if secret_id is null then
          secret_id := vault.create_secret(setting_value, secret_name);
        else
          perform vault.update_secret(secret_id, setting_value);
        end if;
        insert into %1$I.setting (name, secret) values (setting_name, secret_id)
        on conflict (name) do update set secret = excluded.secret, value = null, updated_at = now();
      end
      $fn$
    $body$, scope, scope);
    execute format('revoke all on function %I.set_setting(text, text, boolean) from public', scope);
    existing := to_regprocedure(format('%I.set_setting(text, text, boolean)', scope));
    execute format('comment on function %I.set_setting(text, text, boolean) is %L', scope, mine || md5(pg_get_functiondef(existing)));
  end if;
end
$setting$;

-- -----------------------------------------------------------------------------
-- the server role - what an agent of the room may touch
-- -----------------------------------------------------------------------------

-- A group role named after the schema, with no login. An administrator makes
-- each login a member. It reads the instructions, writes the traffic of the
-- room, reads a setting through the function, and can neither drop, truncate,
-- change an instruction nor write a setting. Limits on connections and on the
-- time of a statement belong to each login, a group role cannot hold them.

do $access$
declare
  scope constant text := current_schema();
  role_name constant text := current_schema() || '_server';
begin
  if not exists (select 1 from pg_roles where rolname = role_name) then
    begin
      execute format('create role %I nologin', role_name);
    exception
      when insufficient_privilege then
        raise warning 'Role % was not created, this login may not create roles: grant your own role what this file lists', role_name;
        return;
    end;
  end if;
  execute format('revoke all on all tables in schema %I from %I', scope, role_name);
  execute format('grant usage on schema %I to %I', scope, role_name);
  execute format('grant select on observation, platform_migrations, platform_repeatable, reaction, status, template to %I', role_name);
  execute format('grant select, insert on calendar, event, follow, habits to %I', role_name);
  execute format('grant select, insert, update on agent, lease, mark, scan to %I', role_name);
  execute format('grant select, insert on whisper to %I', role_name);
  execute format('grant select on alarm to %I', role_name);
  execute format('grant update (delivered_at) on alarm, whisper to %I', role_name);
  execute format('grant delete on calendar, follow, mark to %I', role_name);
  execute format('grant execute on function %I.get_setting(text) to %I', scope, role_name);
end
$access$;

-- The jobs run these as the owner, nobody else needs to.
revoke execute on function prune() from public;
revoke execute on function calendar_due() from public;
