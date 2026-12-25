-- =============================================================================
-- R_005 - function - what the server asks, one query for SQL and the Data API
-- =============================================================================

-- A function runs with the rights of who calls it, so the grants of the roles
-- are what protects the rows, over SQL and over the Data API alike.
create or replace function memory_list(
  in_team        text,
  in_viewer      text,
  in_owner_days  int,
  in_most        int,
  in_about       text default null,
  in_author      text default null,
  in_chain       bigint default null,
  in_ids         bigint[] default null,
  in_kind        text default null,
  in_rank        text default null,
  in_state       text default null,
  in_text        text default null
)
returns table (
  author       text,
  body         text,
  commit_hash  text,
  created_at   timestamptz,
  id           bigint,
  kind         memory_kind,
  link         text,
  owner        text,
  owner_left   boolean,
  peer         memory_peer,
  quote        text,
  replaces     bigint,
  repo         text,
  saved_by     text,
  state        text,
  about        text[],
  replaced_by  bigint
)
language sql stable security invoker set search_path from current as $f$
  with recursive later (root, id) as (
    select replaces, id
    from memory
    where team_id = in_team
      and replaces is not null
    union all
    select l.root, m.id
    from later l
    join memory m on m.replaces = l.id
  ),
  chain (id) as (
    with recursive up (id, replaces) as (
      select id, replaces
      from memory
      where team_id = in_team
        and id = in_chain
      union all
      select m.id, m.replaces
      from memory m
      join up on m.id = up.replaces
    ),
    down (id) as (
      select id
      from up
      where replaces is null
      union all
      select m.id
      from memory m
      join down on m.replaces = down.id
    )
    select id
    from down
  ),
  dropped as (
    select d.source_id, bool_or(x.peer = 'collaborator' and x.quote is not null) as requoted
    from memory d
    join later l on l.root = d.id
    join memory x on x.id = l.id
      and x.withdrawn_at is null
    where d.team_id = in_team
      and d.kind = 'decision'
      and d.withdrawn_at is null
    group by d.source_id
  ),
  standing as (
    select
      m.*,
      case
        when m.withdrawn_at is not null then 'withdrawn'
        when m.proof is not null then 'done'
        when m.peer = 'collaborator' and m.quote is not null then 'quoted'
        else 'proposed'
      end as state,
      coalesce(
        m.owner like 'Claude@%'
        and not exists (
          select 1
          from agent a
          where a.short = substr(m.owner, 8)
            and a.seen_at > now() - make_interval(days => in_owner_days)
        ),
        false
      ) as owner_left
    from memory m
    where m.team_id = in_team
  )
  select
    s.author,
    s.body,
    c.commit_hash,
    s.created_at,
    s.id,
    s.kind,
    c.link,
    s.owner,
    s.owner_left,
    s.peer,
    s.quote,
    s.replaces,
    c.repo,
    s.saved_by,
    s.state,
    array(
      select n.name
      from memory_node mn
      join node n on n.id = mn.node_id
      where mn.memory_id = s.id
      order by n.name
    ) as about,
    (
      select x.id
      from memory x
      where x.replaces = s.id
        and x.withdrawn_at is null
    ) as replaced_by
  from standing s
  join source c on c.id = s.source_id
  where (in_chain is not null and s.id in (select id from chain))
    or (in_chain is null and not (
      exists (
        select 1
        from later l
        join memory x on x.id = l.id
        where l.root = s.id
          and x.withdrawn_at is null
      )
      and (s.kind = 'ask' or s.state <> 'quoted' or exists (
        select 1
        from later l
        join memory x on x.id = l.id
        where l.root = s.id
          and x.withdrawn_at is null
          and x.peer = 'collaborator'
          and x.quote is not null
      ))
    )
    and not (
      s.kind in ('dead_end', 'reason')
      and exists (
        select 1
        from dropped p
        where p.source_id = s.source_id
          and (s.state <> 'quoted' or p.requoted)
      )
      and not exists (
        select 1
        from memory d
        where d.source_id = s.source_id
          and d.team_id = s.team_id
          and d.kind = 'decision'
          and d.withdrawn_at is null
          and not exists (
            select 1
            from later l
            join memory x on x.id = l.id
            where l.root = d.id
              and x.withdrawn_at is null
          )
      )
    )
    and (not (in_about is null and in_author is null and in_chain is null and in_ids is null
      and in_kind is null and in_state is null and in_text is null) or (
      s.state <> 'withdrawn'
      and ((s.kind = 'ask' and s.state <> 'done') or s.state = 'quoted' or s.kind = 'dead_end')
    ))
    and (in_about is null or exists (
      select 1
      from memory_node mn
      join node n on n.id = mn.node_id
      where mn.memory_id = s.id
        and (
          lower(n.name) = lower(in_about)
          or (n.key <> '' and n.key = node_key(in_about))
        )
    ))
    and (in_ids is null or s.id = any(in_ids))
    and (in_author is null or s.author = in_author)
    and (in_kind is null or s.kind::text = in_kind)
    and (in_state is null or s.state = in_state)
    and (
      in_text is null
      or memory_words(s.body) @@ websearch_to_tsquery('english', coalesce(in_text, ''))
    ))
  order by
    case when in_chain is not null then s.created_at end,
    case when in_chain is not null then s.id end,
    case
      when not (in_about is null and in_author is null and in_chain is null and in_ids is null
      and in_kind is null and in_state is null and in_text is null) or s.kind <> 'ask' or s.state = 'done' then 3
      when s.owner = in_viewer then 0
      when s.owner is null or s.owner_left then 1
      else 2
    end,
    s.state = 'withdrawn',
    in_rank is not null
      and memory_words(s.body) @@ websearch_to_tsquery('english', coalesce(in_rank, '')) desc,
    ts_rank_cd(memory_words(s.body), websearch_to_tsquery('english', coalesce(in_text, ''))) desc,
    s.created_at desc,
    s.id desc
  limit in_most
$f$;

-- Over the Data API a login is the role of the workspace when its row of
-- `auth.users` names that role, so PostgREST must be allowed to become it, and
-- must serve the schema. A database without PostgREST needs neither. The admin
-- role is not given to it, so settings are never written over HTTPS.
do $access$
declare
  scope constant text := current_schema();
  admin_name constant text := current_schema() || '_admin';
  role_name constant text := current_schema() || '_user';
  served text;
begin
  execute format('revoke all on function %I.memory_list(text, text, int, int, text, text, bigint, bigint[], text, text, text, text) from public', scope);
  if not exists (select 1 from pg_roles where rolname = role_name) then
    return;
  end if;
  execute format('grant execute on function %I.memory_list(text, text, int, int, text, text, bigint, bigint[], text, text, text, text) to %I', scope, role_name);
  if not exists (select 1 from pg_roles where rolname = 'authenticator') then
    return;
  end if;
  begin
    execute format('grant %I to authenticator', role_name);
    if exists (
      select 1
      from pg_auth_members m
      join pg_roles r on r.oid = m.roleid
      join pg_roles g on g.oid = m.member
      where r.rolname = admin_name
        and g.rolname = 'authenticator'
    ) then
      execute format('revoke %I from authenticator', admin_name);
    end if;
    select split_part(setting, '=', 2) into served
    from pg_roles r, unnest(r.rolconfig) as setting
    where r.rolname = 'authenticator'
      and setting like 'pgrst.db_schemas=%';
    served := coalesce(served, 'public, graphql_public');
    if not scope = any (string_to_array(replace(served, ' ', ''), ',')) then
      execute format('alter role authenticator set pgrst.db_schemas = %L', served || ', ' || scope);
    end if;
    notify pgrst, 'reload config';
    notify pgrst, 'reload schema';
  exception when insufficient_privilege then
    raise warning 'The Data API was not opened to %, this login may not change the role authenticator', scope;
  end;
end
$access$;
