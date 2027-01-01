-- =============================================================================
-- R_005 - function - what the server asks, one query for SQL and the Data API
-- =============================================================================

-- A function runs with the rights of who calls it, so the grants of the roles
-- are what protects the rows, over SQL and over the Data API alike.
-- After a release, a changed parameter list needs a `drop function` of the old
-- one first: `create or replace` keeps both, and the old one stays callable.

create or replace function memory_list(
  in_team        text,
  in_viewer      text,
  in_owner_days  int,
  in_most        int,
  in_about       text default null,
  in_author      text default null,
  in_ids         bigint[] default null,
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
  is_ask       boolean,
  link         text,
  owner        text,
  owner_left   boolean,
  peer         memory_peer,
  quote        text,
  repo         text,
  saved_by     text,
  state        text,
  about        text[]
)
language sql stable security invoker set search_path from current as $f$
  with standing as (
    select
      m.*,
      case
        when m.withdrawn_at is not null then 'withdrawn'
        when m.proof is not null then 'done'
        else 'standing'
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
    s.is_ask,
    c.link,
    s.owner,
    s.owner_left,
    s.peer,
    s.quote,
    c.repo,
    s.saved_by,
    s.state,
    array(
      select n.name
      from memory_node mn
      join node n on n.id = mn.node_id
      where mn.memory_id = s.id
      order by n.name
    ) as about
  from standing s
  join source c on c.id = s.source_id
  where (not (in_about is null and in_author is null and in_ids is null
      and in_state is null and in_text is null) or (
      s.state <> 'withdrawn'
      and ((s.is_ask and s.state <> 'done') or s.id in (
        select d.id
        from standing d
        where not d.is_ask
          and d.state <> 'withdrawn'
        order by d.created_at desc, d.id desc
        limit 10
      ))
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
    and (in_state is null or s.state = in_state)
    and (
      in_text is null
      or memory_words(s.body) @@ websearch_to_tsquery('english', coalesce(in_text, ''))
    )
  order by
    case
      when not (in_about is null and in_author is null and in_ids is null
      and in_state is null and in_text is null) or not s.is_ask or s.state = 'done' then 3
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

create or replace function memory_alike(
  in_team       text,
  in_statement  text,
  in_any        text,
  in_except     bigint
)
returns jsonb
language sql stable security invoker set search_path from current as $f$
  with w as (
    select distinct lower(word) as word
    from regexp_split_to_table(in_statement, '[^[:alnum:]_]+') as word
    where word <> ''
      and numnode(plainto_tsquery('english', word)) > 0
  ),
  found as (
    select
      m.id,
      m.body,
      m.created_at,
      array(
        select w.word
        from w
        where memory_words(m.body) @@ plainto_tsquery('english', w.word)
        order by w.word
      ) as shared
    from memory m
    where m.team_id = in_team
      and m.withdrawn_at is null
      and m.id <> in_except
      and memory_words(m.body) @@ websearch_to_tsquery('english', in_any)
  ),
  best as (
    select *
    from found
    where cardinality(shared) >= 2
      and cardinality(shared) * 3 >= (select count(*) from w) * 2
    order by cardinality(shared) desc, created_at desc, id desc
    limit 3
  )
  select coalesce(jsonb_agg(
    jsonb_build_object('id', id, 'body', body, 'shared', shared)
    order by cardinality(shared) desc, created_at desc, id desc
  ), '[]')
  from best
$f$;

create or replace function memory_backing(
  in_team   text,
  in_id     bigint
)
returns jsonb
language sql stable security invoker set search_path from current as $f$
  select jsonb_build_object(
    'posts', (
      select coalesce(jsonb_agg(
        jsonb_build_object(
          'id', p.id,
          'is_ask', p.is_ask,
          'body', p.body,
          'state', case
            when p.withdrawn_at is not null then 'withdrawn'
            when p.proof is not null then 'done'
            else 'standing'
          end
        )
        order by p.created_at, p.id
      ), '[]')
      from memory o
      join memory p on p.source_id = o.source_id
        and p.team_id = o.team_id
        and p.id <> o.id
      where o.team_id = in_team
        and o.id = in_id
    ),
    'nearby', (
      select coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'body', n.body, 'about', n.about) order by n.id desc), '[]')
      from (
        select distinct on (a.id) a.id, a.body, n.name as about
        from memory_node mine
        join memory_node theirs on theirs.node_id = mine.node_id
          and theirs.memory_id <> mine.memory_id
        join memory a on a.id = theirs.memory_id
          and a.is_ask
          and a.proof is not null
          and a.withdrawn_at is null
        join memory o on o.id = mine.memory_id
          and a.source_id <> o.source_id
        join node n on n.id = mine.node_id
        where mine.memory_id = in_id
          and a.team_id = in_team
        order by a.id desc, n.name
        limit 3
      ) n
    ),
    'standing', count(*),
    'backed', count(*) filter (where m.proof is not null or m.quote is not null)
  )
  from memory m
  where m.team_id = in_team
    and m.withdrawn_at is null
$f$;

create or replace function memory_check(
  in_team  text,
  in_text  text,
  in_ids   bigint[]
)
returns jsonb
language sql stable security invoker set search_path from current as $f$
  with words as (
    select distinct lower(word) as word
    from regexp_split_to_table(coalesce(in_text, ''), '[^[:alnum:]_]+') as word
    where word <> ''
      and numnode(plainto_tsquery('english', word)) > 0
  )
  select jsonb_build_object(
    'standing', (
      select count(*)
      from memory m
      where m.team_id = in_team
        and m.withdrawn_at is null
    ),
    'words', (select coalesce(jsonb_agg(word order by word), '[]') from words),
    'held', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', m.id,
        'held', array(
          select w.word
          from words w
          where memory_words(m.body) @@ plainto_tsquery('english', w.word)
          order by w.word
        )
      )), '[]')
      from memory m
      where m.team_id = in_team
        and m.id = any(in_ids)
        and exists (select 1 from words)
    )
  )
$f$;

create or replace function memory_subjects(
  in_team    text,
  in_longest int,
  in_most    int
)
returns jsonb
language sql stable security invoker set search_path from current as $f$
  select coalesce(jsonb_agg(t.name order by t.held desc, t.name), '[]')
  from (
    select n.name, count(*) as held
    from node n
    join memory_node mn on mn.node_id = n.id
    join memory m on m.id = mn.memory_id
      and m.withdrawn_at is null
    where n.team_id = in_team
      and position('<' in n.name) = 0
      and length(n.name) <= in_longest
    group by n.name
    order by held desc, n.name
    limit in_most
  ) t
$f$;

create or replace function memory_span(
  in_team  text
)
returns jsonb
language sql stable security invoker set search_path from current as $f$
  select jsonb_build_object('since', min(m.created_at), 'last', max(m.created_at))
  from memory m
  where m.team_id = in_team
    and m.withdrawn_at is null
$f$;

-- A memory shown beside a read, kept once for each reader.
create or replace function memory_hit_save(
  in_reader  text,
  in_hits    text
)
returns void
language sql volatile security invoker set search_path from current as $f$
  insert into memory_hit (memory_id, reader, distance)
  select h.id, in_reader, h.distance
  from jsonb_to_recordset(in_hits::jsonb) as h(id bigint, distance real)
  on conflict do nothing
$f$;

-- The reader opened a memory, the first time counts. No row, nothing changes.
create or replace function memory_hit_open(
  in_reader  text,
  in_id      bigint
)
returns void
language sql volatile security invoker set search_path from current as $f$
  update memory_hit
  set opened_at = now()
  where memory_id = in_id
    and reader = in_reader
    and opened_at is null
$f$;

create or replace function memory_near_names(
  in_team   text,
  in_fresh  text[],
  in_about  text[]
)
returns jsonb
language sql stable security invoker set search_path from current as $f$
  select coalesce(jsonb_agg(
    jsonb_build_object('fresh', f.fresh, 'name', n.name, 'memories', (
      select count(*)
      from memory_node mn
      join memory m on m.id = mn.memory_id
      where mn.node_id = n.id
        and m.withdrawn_at is null
    ))
    order by f.fresh, node_similarity(n.name, f.fresh) desc, n.name
  ), '[]')
  from unnest(in_fresh) as f(fresh)
  cross join lateral (
    select n.id, n.name
    from node n
    where n.team_id = in_team
      and lower(n.name) <> all(select lower(x) from unnest(in_about) as x)
      and node_similarity(n.name, f.fresh) >= 0.5
    order by node_similarity(n.name, f.fresh) desc, n.name
    limit 3
  ) n
$f$;

create or replace function memory_near_nodes(
  in_team   text,
  in_parts  text[]
)
returns jsonb
language sql stable security invoker set search_path from current as $f$
  with asked as (select unnest(in_parts) as part),
  close as (
    select
      n.id,
      n.name,
      bool_or(
        node_key(a.part) <> ''
        and numnode(plainto_tsquery('english', a.part)) > 0
        and position(node_key(a.part) in n.key) > 0
      ) as holds,
      max(node_similarity(n.name, a.part)) as alike
    from node n cross join asked a
    where n.team_id = in_team
    group by n.id, n.name
  ),
  best as (
    select
      c.name,
      c.holds,
      c.alike,
      (
        select count(*)
        from memory_node mn
        join memory m on m.id = mn.memory_id
        where mn.node_id = c.id
          and m.withdrawn_at is null
      ) as memories
    from close c
    where c.holds or c.alike >= 0.3
    order by c.holds desc, c.alike desc, memories desc, c.name
    limit 5
  )
  select coalesce(jsonb_agg(
    jsonb_build_object('name', name, 'memories', memories)
    order by holds desc, alike desc, memories desc, name
  ), '[]')
  from best
$f$;

create or replace function memory_page(
  in_team   text,
  in_about  text
)
returns jsonb
language sql stable security invoker set search_path from current as $f$
  select jsonb_build_object(
    'related', (
      select coalesce(jsonb_agg(jsonb_build_object('name', t.name, 'memories', t.memories) order by t.memories desc, t.name), '[]')
      from (
        select o.name, count(distinct m.id) as memories
        from node n
        join memory_node mn on mn.node_id = n.id
        join memory m on m.id = mn.memory_id
          and m.withdrawn_at is null
        join memory_node theirs on theirs.memory_id = m.id
        join node o on o.id = theirs.node_id
          and o.key <> n.key
        where n.team_id = in_team
          and (lower(n.name) = lower(in_about) or (n.key <> '' and n.key = node_key(in_about)))
        group by o.name
        order by memories desc, o.name
        limit 5
      ) t
    )
  )
$f$;

-- The two below name what only a database with pgvector has, so their bodies
-- are read when they run, not when they are made.
create or replace function memory_vectors(
  in_team   text,
  in_model  text default null
)
returns jsonb
language plpgsql stable security invoker set search_path from current as $f$
begin
  if to_regclass('memory_embedding') is null then
    return jsonb_build_object('ready', false);
  end if;
  if in_model is null then
    return jsonb_build_object('ready', true, 'used', exists (
      select 1
      from memory_embedding e
      join memory m on m.id = e.memory_id
      where m.team_id = in_team
    ));
  end if;
  return jsonb_build_object('ready', true, 'missing', (
    select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'body', m.body) order by m.id), '[]')
    from memory m
    where m.team_id = in_team
      and m.withdrawn_at is null
      and not exists (
        select 1
        from memory_embedding e
        where e.memory_id = m.id
          and e.model = in_model
      )
  ));
end
$f$;

create or replace function memory_closest(
  in_team     text,
  in_model    text,
  in_numbers  text,
  in_most     int
)
returns jsonb
language plpgsql stable security invoker set search_path from current as $f$
begin
  return (
    select coalesce(jsonb_agg(t.id order by t.at), '[]')
    from memory_nearest(in_team, in_model, in_numbers, in_most) with ordinality as t(id, at)
  );
end
$f$;

-- The ids of the memories closest in meaning, each with its cosine distance.
-- A function of its own, since a build before it reads `memory_closest`. The
-- schema of pgvector is found at the call, a workspace may have none.
create or replace function memory_scored(
  in_team     text,
  in_model    text,
  in_numbers  text,
  in_most     int
)
returns jsonb
language plpgsql stable security invoker set search_path from current as $f$
declare
  home  text;
  found jsonb;
begin
  if to_regclass('memory_embedding') is null then
    return '[]';
  end if;
  home := (select extnamespace::regnamespace::text from pg_extension where extname = 'vector');
  execute format($q$
    select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'distance', t.distance) order by t.distance, t.id), '[]')
    from (
      select e.memory_id as id, e.vector operator(%1$s.<=>) $1::%1$s.vector as distance
      from memory_embedding e
      join memory m on m.id = e.memory_id
      where m.team_id = $2 and m.withdrawn_at is null and e.model = $3
        and %1$s.vector_dims(e.vector) = %1$s.vector_dims($1::%1$s.vector)
      order by 2, 1
      limit $4
    ) t
  $q$, home) into found using in_numbers, in_team, in_model, in_most;
  return found;
end
$f$;

create or replace function observation_list(
  in_type  text,
  in_most  int
)
returns jsonb
language sql stable security invoker set search_path from current as $f$
  select coalesce(jsonb_agg(
    jsonb_build_object('body', body, 'label', label, 'ord', ord, 'parent', parent) order by parent, label, ord, id
  ), '[]')
  from (
    select id, body, label, ord, parent
    from observation
    where type::text = in_type
      and is_active
    order by parent, label, ord, id
    limit in_most
  ) t
$f$;

-- A save says the emoji was fresh on Slack, so it replaces whoever held it.
create or replace function reaction_save(
  in_channel  text,
  in_ts       text,
  in_emoji    text,
  in_short    text
)
returns void
language sql volatile security invoker set search_path from current as $f$
  insert into reaction (channel_id, ts, emoji, agent_id)
  select in_channel, in_ts, in_emoji, id
  from agent
  where short = in_short
    and type = 'agent'
  order by seen_at desc
  limit 1
  on conflict (channel_id, ts, emoji) do update set agent_id = excluded.agent_id, created_at = now()
$f$;

create or replace function reaction_remove(
  in_channel  text,
  in_ts       text,
  in_emoji    text
)
returns void
language sql volatile security invoker set search_path from current as $f$
  delete from reaction where channel_id = in_channel and ts = in_ts and emoji = in_emoji
$f$;

create or replace function reaction_held(
  in_channel  text,
  in_ts       text[]
)
returns jsonb
language sql stable security invoker set search_path from current as $f$
  select coalesce(jsonb_agg(jsonb_build_object(
    'ts', r.ts, 'emoji', r.emoji, 'id', a.short, 'name', a.name, 'status', a.status, 'since', r.created_at
  ) order by r.ts, r.emoji), '[]')
  from reaction r
  join agent a on a.id = r.agent_id
  where r.channel_id = in_channel
    and r.ts = any(in_ts)
$f$;

create or replace function status_list()
returns jsonb
language sql stable security invoker set search_path from current as $f$
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'code', code, 'description', description, 'emoji', emoji, 'timed', is_timed, 'minutes', minutes,
      'name', name, 'reach', reach, 'word', word
    )
    order by name
  ), '[]')
  from status
  where is_active
$f$;

create or replace function template_list(
  in_most  int
)
returns jsonb
language sql stable security invoker set search_path from current as $f$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'body', body) order by id), '[]')
  from (
    select id, body
    from template
    where is_active
    order by id
    limit in_most
  ) t
$f$;

create or replace function habit_read(
  in_product  text,
  in_mark     text
)
returns jsonb
language sql stable security invoker set search_path from current as $f$
  select (
    select parts
    from habit
    where product::text = in_product
      and mark = in_mark
  )
$f$;

create or replace function habit_write(
  in_product  text,
  in_mark     text,
  in_parts    text
)
returns void
language sql volatile security invoker set search_path from current as $f$
  insert into habit (product, mark, parts)
  values (in_product::agent_product, in_mark, in_parts::jsonb)
  on conflict (product, mark) do nothing
$f$;

create or replace function upload_names(
  in_ids  text[]
)
returns jsonb
language sql stable security invoker set search_path from current as $f$
  select coalesce(jsonb_agg(jsonb_build_object('file_id', file_id, 'name', name)), '[]')
  from upload
  where file_id = any(in_ids)
$f$;

create or replace function upload_write(
  in_ids   text[],
  in_name  text
)
returns void
language sql volatile security invoker set search_path from current as $f$
  insert into upload (file_id, name)
  select id, in_name
  from unnest(in_ids) as id
  on conflict (file_id) do nothing
$f$;

create or replace function database_snapshot()
returns jsonb
language sql stable security invoker set search_path from current as $f$
  select jsonb_build_object(
    'version', (select max(version) from platform_migrations),
    'statistics', jsonb_build_object(
      'agents', (select count(*) from agent),
      'calendar', (select count(*) from calendar),
      'memories', (select count(*) from memory),
      'subjects', (select count(*) from node),
      'procedures', (select count(distinct parent) from observation where type = 'instruction' and is_active),
      'statuses', (select count(*) from status where is_active),
      'templates', (select count(*) from template where is_active)
    )
  )
$f$;

-- A write is one function, so it is whole or nothing over either way to reach it.
-- A refusal the caller words comes back as `problem`, with nothing written.
create or replace function memory_source(
  in_team     text,
  in_channel  text default null,
  in_ts       text default null,
  in_link     text default null,
  in_repo     text default null,
  in_commit   text default null
)
returns bigint
language plpgsql volatile security invoker set search_path from current as $f$
declare
  found_id bigint;
begin
  insert into source (team_id, channel_id, ts, link, repo, commit_hash)
  values (in_team, in_channel, in_ts, in_link, in_repo, in_commit)
  on conflict do nothing;
  if in_commit is not null then
    select s.id into found_id from source s where s.team_id = in_team and s.repo = in_repo and s.commit_hash = in_commit;
  else
    select s.id into found_id from source s where s.team_id = in_team and s.channel_id = in_channel and s.ts = in_ts;
  end if;
  return found_id;
end
$f$;

create or replace function memory_subject(
  in_team  text,
  in_name  text
)
returns jsonb
language plpgsql volatile security invoker set search_path from current as $f$
declare
  found record;
begin
  select n.id, n.name into found
  from node n
  where n.team_id = in_team
    and (lower(n.name) = lower(in_name) or (n.key <> '' and n.key = node_key(in_name)))
  order by lower(n.name) = lower(in_name) desc, n.id
  limit 1;
  if found.id is not null then
    return jsonb_build_object('added', false, 'id', found.id, 'name', found.name);
  end if;
  insert into node (team_id, name)
  values (in_team, in_name)
  on conflict do nothing
  returning node.id, node.name into found;
  if found.id is not null then
    return jsonb_build_object('added', true, 'id', found.id, 'name', found.name);
  end if;
  select n.id, n.name into found
  from node n
  where n.team_id = in_team
    and (lower(n.name) = lower(in_name) or n.key = node_key(in_name))
  order by lower(n.name) = lower(in_name) desc, n.id
  limit 1;
  if found.id is null then
    raise exception 'The subject ''%'' was neither found nor added, the insert met a row of that name this save cannot see', in_name;
  end if;
  return jsonb_build_object('added', false, 'id', found.id, 'name', found.name);
end
$f$;

create or replace function memory_save(
  in_team      text,
  in_about     text[],
  in_body      text,
  in_author    text,
  in_peer      text,
  in_saved_by  text,
  in_quote     text default null,
  in_owner     text default null,
  in_replaces  bigint default null,
  in_channel  text default null,
  in_ts       text default null,
  in_link     text default null,
  in_repo     text default null,
  in_commit   text default null,
  in_is_ask   boolean default false,
  in_seen     text default null
)
returns jsonb
language plpgsql volatile security invoker set search_path from current as $f$
declare
  held boolean;
  was text;
  made bigint;
  node jsonb;
  asked text;
  about text[] := '{}';
  fresh text[] := '{}';
  closed boolean;
begin
  if in_replaces is not null then
    select m.is_ask, m.proof is not null, m.body into held, closed, was
    from memory m
    where m.withdrawn_at is null
      and m.id = in_replaces
      and m.team_id = in_team
    for update;
    if held is null then
      return jsonb_build_object('problem', 'missing');
    end if;
    if closed then
      return jsonb_build_object('problem', 'closed');
    end if;
    -- Words changed since the caller read them are not written over.
    if in_seen is not null and was <> in_seen then
      return jsonb_build_object('problem', 'changed', 'was', was);
    end if;
    -- A correction keeps the id and no earlier words. The source, the quote
    -- and who wrote them come with the new words, so a quote never backs words
    -- it was not taken for, and their age starts again.
    update memory
    set
      is_ask = is_ask or in_is_ask,
      body = in_body,
      quote = in_quote,
      author = in_author,
      peer = in_peer::memory_peer,
      saved_by = in_saved_by,
      owner = coalesce(in_owner, owner),
      source_id = memory_source(in_team, in_channel, in_ts, in_link, in_repo, in_commit),
      created_at = now(),
      updated_at = now()
    where id = in_replaces;
    made := in_replaces;
    -- A correction that names no subject keeps the ones it had.
    if cardinality(in_about) > 0 then
      delete from memory_node where memory_id = made;
    else
      select coalesce(array_agg(n.name order by n.name), '{}') into about
      from memory_node mn
      join node n on n.id = mn.node_id
      where mn.memory_id = made;
    end if;
    delete from memory_hit where memory_id = made;
    -- The vector is of the old words, the next search makes it again.
    if to_regclass('memory_embedding') is not null then
      delete from memory_embedding where memory_id = made;
    end if;
  else
    insert into memory (team_id, is_ask, body, quote, author, peer, saved_by, owner, source_id)
    values (
      in_team, in_is_ask, in_body, in_quote, in_author, in_peer::memory_peer, in_saved_by, in_owner,
      memory_source(in_team, in_channel, in_ts, in_link, in_repo, in_commit)
    )
    returning memory.id into made;
  end if;
  foreach asked in array in_about loop
    node := memory_subject(in_team, asked);
    insert into memory_node (memory_id, node_id)
    values (made, (node ->> 'id')::bigint)
    on conflict do nothing;
    if not (node ->> 'name') = any (about) then
      about := about || (node ->> 'name');
    end if;
    if (node ->> 'added')::boolean then
      fresh := fresh || (node ->> 'name');
    end if;
  end loop;
  return jsonb_build_object('about', about, 'fresh', fresh, 'id', made, 'was', was);
end
$f$;

create or replace function memory_ask(
  in_team        text,
  in_id          bigint,
  in_saved_by    text,
  in_owner_days  int,
  in_closing     boolean,
  in_owner       text default null,
  in_channel  text default null,
  in_ts       text default null,
  in_link     text default null,
  in_repo     text default null,
  in_commit   text default null
)
returns jsonb
language plpgsql volatile security invoker set search_path from current as $f$
begin
  if in_closing then
    update memory
    set
      proof = memory_source(in_team, in_channel, in_ts, in_link, in_repo, in_commit),
      closed_by = in_saved_by,
      closed_at = now(),
      updated_at = now()
    where id = in_id
      and team_id = in_team
      and is_ask
      and proof is null
      and withdrawn_at is null;
  else
    update memory
    set
      owner = coalesce(in_owner, in_saved_by),
      updated_at = now()
    where id = in_id
      and team_id = in_team
      and is_ask
      and proof is null
      and withdrawn_at is null
      and (
        owner is null
        or owner = in_saved_by
        or (
          owner like 'Claude@%'
          and not exists (
            select 1
            from agent a
            where a.short = substr(memory.owner, 8)
              and a.seen_at > now() - make_interval(days => in_owner_days)
          )
        )
      );
  end if;
  if not found then
    raise no_data_found;
  end if;
  return jsonb_build_object('done', true);
exception when no_data_found then
  return jsonb_build_object('done', false);
end
$f$;

create or replace function memory_release(
  in_team        text,
  in_id          bigint,
  in_by          text,
  in_owner_days  int
)
returns jsonb
language plpgsql volatile security invoker set search_path from current as $f$
begin
  update memory
  set
    owner = null,
    updated_at = now()
  where id = in_id
    and team_id = in_team
    and is_ask
    and proof is null
    and withdrawn_at is null
    and (
      owner = in_by
      or (
        owner like 'Claude@%'
        and not exists (
          select 1
          from agent a
          where a.short = substr(memory.owner, 8)
            and a.seen_at > now() - make_interval(days => in_owner_days)
        )
      )
    );
  return jsonb_build_object('done', found);
end
$f$;

create or replace function memory_withdraw(
  in_team        text,
  in_id          bigint,
  in_by          text,
  in_owner_days  int
)
returns jsonb
language plpgsql volatile security invoker set search_path from current as $f$
begin
  update memory m
  set
    withdrawn_at = now(),
    withdrawn_by = in_by,
    updated_at = now()
  where m.id = in_id
    and m.team_id = in_team
    and m.withdrawn_at is null
    and (
      m.saved_by = in_by
      or m.saved_by = 'heritage'
      or (
        m.saved_by like 'Claude@%'
        and not exists (
          select 1
          from agent a
          where a.short = substr(m.saved_by, 8)
            and a.seen_at > now() - make_interval(days => in_owner_days)
        )
      )
    );
  if found then
    return jsonb_build_object('done', true, 'known', true);
  end if;
  return jsonb_build_object('done', false, 'known', exists (
    select 1
    from memory m
    where m.id = in_id
      and m.team_id = in_team
  ));
end
$f$;

create or replace function calendar_list(
  in_most   int,
  in_agent  text default null,
  in_id     text default null
)
returns jsonb
language sql stable security invoker set search_path from current as $f$
  select coalesce(jsonb_agg(to_jsonb(t) - 'at' order by t.at, t.id), '[]')
  from (
    select
      a.short as agent,
      case when c.due_at = 'infinity' then null else c.due_at end as due_at,
      c.due_at as at,
      c.every,
      c.gap_ms,
      a.hostname,
      c.id,
      c.note,
      c.on_path,
      c.chime_at,
      c.is_turn as turn,
      c.unit,
      c.watch_problem,
      c.zone
    from calendar c
    join agent a on a.id = c.agent_id
    where (in_agent is null or a.short = in_agent)
      and (in_id is null or c.id = in_id::uuid)
    order by c.due_at, c.id
    limit in_most
  ) t
$f$;

create or replace function calendar_add(
  in_agent    text,
  in_at       text,
  in_zone     text,
  in_turn     boolean,
  in_note     text,
  in_most     int,
  in_watches  int,
  in_ring     boolean default false,
  in_every    int default null,
  in_unit     text default null,
  in_on       text default null,
  in_gap      int default null
)
returns jsonb
language plpgsql volatile security invoker set search_path from current as $f$
declare
  holder constant uuid := in_agent::uuid;
  made record;
begin
  if not exists (select 1 from pg_timezone_names z where z.name = in_zone) then
    return jsonb_build_object('problem', 'zone');
  end if;
  insert into agent (id)
  values (holder)
  on conflict (id) do nothing;
  perform 1 from agent a where a.id = holder for update;
  if (select count(*) from calendar c where c.agent_id = holder) >= in_most then
    return jsonb_build_object('problem', 'events');
  end if;
  if in_on is not null
    and (select count(*) from calendar c where c.agent_id = holder and c.on_path is not null) >= in_watches then
    return jsonb_build_object('problem', 'watches');
  end if;
  insert into calendar (agent_id, due_at, every, unit, zone, is_turn, is_status_ring, on_path, gap_ms, note)
  values (holder, in_at::timestamptz, in_every, in_unit, in_zone, in_turn, in_ring, in_on, in_gap, in_note)
  returning calendar.id, case when calendar.due_at = 'infinity' then null else calendar.due_at end as due_at into made;
  return jsonb_build_object('at', made.due_at, 'id', made.id);
end
$f$;

create or replace function calendar_remove(
  in_agent  text,
  in_id     text
)
returns jsonb
language sql volatile security invoker set search_path from current as $f$
  with removed as (
    delete from calendar
    where id = in_id::uuid
      and agent_id = in_agent::uuid
    returning id
  )
  select to_jsonb(count(*) > 0) from removed
$f$;

create or replace function calendar_next(
  in_agent  text
)
returns jsonb
language sql stable security invoker set search_path from current as $f$
  select to_jsonb(date_trunc('minute', min(due_at) + interval '59 seconds 999 milliseconds'))
  from calendar
  where agent_id = in_agent::uuid
    and is_turn
    and due_at < 'infinity'
$f$;

create or replace function chime_claim(
  in_agent  text,
  in_most   int
)
returns jsonb
language sql volatile security invoker set search_path from current as $f$
  with claimed as (
    update chime
    set delivered_at = now()
    where id in (
      select id
      from chime
      where agent_id = in_agent::uuid
        and delivered_at is null
      order by due_at
      limit in_most
      for update skip locked
    )
    returning id, note, names, rings, due_at, round(extract(epoch from (now() - due_at)) * 1000)::int as late_ms
  )
  select coalesce(jsonb_agg(
    jsonb_build_object('id', id, 'note', note, 'names', names, 'rings', rings, 'late_ms', late_ms) order by due_at
  ), '[]')
  from claimed
$f$;

create or replace function chime_peek(
  in_agent  text,
  in_most   int
)
returns jsonb
language sql stable security invoker set search_path from current as $f$
  select coalesce(jsonb_agg(jsonb_build_object('late_ms', late_ms) order by due_at), '[]')
  from (
    select due_at, round(extract(epoch from (now() - due_at)) * 1000)::int as late_ms
    from chime
    where agent_id = in_agent::uuid
      and delivered_at is null
    order by due_at
    limit in_most
  ) t
$f$;

create or replace function chime_release(
  in_ids  text[]
)
returns void
language sql volatile security invoker set search_path from current as $f$
  update chime
  set delivered_at = null
  where id = any (in_ids::uuid[])
$f$;

create or replace function watch_list(
  in_agent  text
)
returns jsonb
language sql stable security invoker set search_path from current as $f$
  select coalesce(jsonb_agg(jsonb_build_object('gap', gap_ms, 'id', id, 'path', on_path) order by created_at, id), '[]')
  from calendar
  where agent_id = in_agent::uuid
    and on_path is not null
$f$;

create or replace function ring_remove(
  in_agent  text
)
returns void
language sql volatile security invoker set search_path from current as $f$
  delete from calendar
  where agent_id = in_agent::uuid
    and is_status_ring
$f$;

create or replace function agent_of(
  in_short  text
)
returns jsonb
language sql stable security invoker set search_path from current as $f$
  select to_jsonb((
    select id
    from agent
    where short = in_short
      and type = 'agent'
    order by seen_at desc
    limit 1
  ))
$f$;

create or replace function agent_state(
  in_agent  text
)
returns jsonb
language sql stable security invoker set search_path from current as $f$
  select (
    select jsonb_build_object(
      'created_at', a.created_at,
      'end_at', a.end_at,
      'product', a.product,
      'left_step', a.left_step,
      'push_interval_ms', a.push_interval_ms,
      'quiet_at', a.quiet_at,
      'status', a.status,
      'status_quo', a.status_quo,
      'whisper', a.is_whisper,
      'follows', coalesce((
        select jsonb_agg(jsonb_build_object(
          'channel_id', f.channel_id,
          'kind', f.kind,
          'thread_ts', f.thread_ts,
          'title', t.title
        ))
        from subscription f
        left join thread t on t.channel_id = f.channel_id and t.thread_ts = f.thread_ts
        where f.agent_id = a.id
      ), '[]'::jsonb),
      'marks', coalesce((
        select jsonb_object_agg(
          case when m.thread_ts = '' then m.channel_id else m.channel_id || ':' || m.thread_ts end,
          m.ts
        )
        from mark m
        where m.agent_id = a.id
      ), '{}'::jsonb)
    )
    from agent a
    where a.id = in_agent::uuid
  )
$f$;

create or replace function agent_list(
  in_days  int,
  in_most  int
)
returns jsonb
language sql stable security invoker set search_path from current as $f$
  select coalesce(jsonb_agg(to_jsonb(t) order by t.seen_at desc), '[]')
  from (
    select
      product, id, seen_at, left_step, hostname, machine_id, name, title, owner, socket, status, end_at, task_minutes,
      version, session, state, state_at, created_at
    from agent
    where type = 'agent'
      and product is not null
      and machine_id is not null
      and seen_at > now() - make_interval(days => in_days)
    order by seen_at desc
    limit in_most
  ) t
$f$;

create or replace function agent_interval(
  in_agent  text
)
returns jsonb
language sql stable security invoker set search_path from current as $f$
  select to_jsonb((select push_interval_ms from agent where id = in_agent::uuid))
$f$;

create or replace function agent_role(
  in_parent  text,
  in_short   text
)
returns jsonb
language sql stable security invoker set search_path from current as $f$
  select to_jsonb((
    select role
    from agent
    where short = in_short
      and parent = in_parent::uuid
      and type = 'subagent'
    limit 1
  ))
$f$;

create or replace function agent_newcomer(
  in_agent  text,
  in_days   int
)
returns jsonb
language sql stable security invoker set search_path from current as $f$
  select to_jsonb(not exists (
    select 1
    from agent a
    where a.id = in_agent::uuid
      and a.created_at < now() - make_interval(days => in_days)
  ))
$f$;


create or replace function agent_name_save(in_id text, in_name text)
returns boolean
language sql volatile security invoker set search_path from current as $f$
  with named as (
    update agent set name = in_name, updated_at = now() where id = in_id::uuid returning 1
  )
  select exists (select 1 from named)
$f$;

create or replace function agent_name(in_id text)
returns jsonb
language sql stable security invoker set search_path from current as $f$
  select to_jsonb(name) from agent where id = in_id::uuid
$f$;

-- Who a name calls: every agent of that name seen in the last day, or else the
-- one seen last, since two may share a name.
create or replace function agent_called(in_names text[])
returns jsonb
language sql stable security invoker set search_path from current as $f$
  select coalesce(jsonb_agg(short), '[]')
  from (
    select short, seen_at, max(seen_at) over (partition by name) as latest
    from agent
    where parent is null and name = any(in_names)
  ) a
  where seen_at > now() - interval '1 day' or seen_at = latest
$f$;

-- Which of these ids are of agents, so a name before one is read as theirs and
-- not as the role of a subagent.
create or replace function agent_named(in_shorts text[])
returns jsonb
language sql stable security invoker set search_path from current as $f$
  select coalesce(jsonb_agg(short), '[]') from agent where parent is null and short = any(in_shorts)
$f$;

create or replace function agent_save(
  in_id        text,
  in_product   text,
  in_owner     text,
  in_hostname  text,
  in_machine   text,
  in_parent    text default null,
  in_role      text default null,
  in_title     text default null,
  in_socket    text default null,
  in_status    text default null,
  in_until     text default null,
  in_version   text default null
)
returns void
language plpgsql volatile security invoker set search_path from current as $f$
begin
  if in_parent is not null then
    insert into agent (id)
    values (in_parent::uuid)
    on conflict (id) do nothing;
  end if;
  insert into agent (
    id, type, parent, role, product, title, owner, hostname, machine_id, socket, status, end_at, version
  )
  values (
    in_id::uuid,
    case when in_parent is null then 'agent' else 'subagent' end::agent_type,
    in_parent::uuid, in_role, in_product::agent_product, in_title, in_owner, in_hostname, in_machine::uuid, in_socket,
    in_status, in_until::timestamptz, in_version
  )
  on conflict (id) do update set
    product = excluded.product,
    version = coalesce(excluded.version, agent.version),
    seen_at = now(),
    hostname = excluded.hostname,
    machine_id = excluded.machine_id,
    title = coalesce(excluded.title, agent.title),
    owner = excluded.owner,
    socket = excluded.socket,
    status = coalesce(excluded.status, agent.status),
    end_at = case when excluded.status is null then agent.end_at else excluded.end_at end,
    updated_at = now();
end
$f$;

create or replace function agent_leave(
  in_agent  text
)
returns void
language sql volatile security invoker set search_path from current as $f$
  update agent
  set
    left_step = case when left_step = 'pending' then 'said'::leave_step else null end,
    updated_at = now()
  where id = in_agent::uuid
    and left_step is not null
$f$;

create or replace function agent_session(
  in_agent    text,
  in_session  text,
  in_state    text
)
returns void
language sql volatile security invoker set search_path from current as $f$
  update agent
  set
    session = in_session,
    state = in_state,
    state_at = now()
  where id = in_agent::uuid
    and (
      session is distinct from in_session
      or state is distinct from in_state
      or state_at is null
    )
$f$;

-- A field of the change that is left out keeps what the row holds, a null clears it.
create or replace function agent_watch(
  in_agent   text,
  in_change  text
)
returns void
language plpgsql volatile security invoker set search_path from current as $f$
declare
  change constant jsonb := in_change::jsonb;
begin
  insert into agent (id)
  values (in_agent::uuid)
  on conflict (id) do nothing;
  update agent
  set
    push_interval_ms = case when change ? 'interval' then (change ->> 'interval')::int else push_interval_ms end,
    quiet_at = case when change ? 'interval' then now() else quiet_at end,
    left_step = case when change ? 'left' then (change ->> 'left')::leave_step else left_step end,
    status = case when change ? 'status' then change ->> 'status' else status end,
    status_quo = case when change ? 'statusQuo' then change ->> 'statusQuo' else status_quo end,
    end_at = case when change ? 'until' then (change ->> 'until')::timestamptz else end_at end,
    is_whisper = case when change ? 'whisper' then (change ->> 'whisper')::boolean else is_whisper end,
    updated_at = now()
  where id = in_agent::uuid;
end
$f$;

create or replace function agent_task(
  in_agent    text,
  in_minutes  int
)
returns void
language sql volatile security invoker set search_path from current as $f$
  update agent
  set
    task_minutes = in_minutes,
    updated_at = now()
  where id = in_agent::uuid
$f$;

create or replace function whisper_claim(
  in_agent  text,
  in_most   int
)
returns jsonb
language sql volatile security invoker set search_path from current as $f$
  with claimed as (
    update whisper
    set delivered_at = now()
    where id in (
      select id
      from whisper
      where to_agent = in_agent::uuid
        and delivered_at is null
      order by created_at
      limit in_most
      for update skip locked
    )
    returning id, from_agent, body, created_at
  )
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', c.id, 'body', c.body, 'from_short', a.short,
      'waited_ms', round(extract(epoch from (now() - c.created_at)) * 1000)::int
    )
    order by c.created_at
  ), '[]')
  from claimed c
  join agent a on a.id = c.from_agent
$f$;

create or replace function whisper_peek(
  in_agent  text,
  in_most   int
)
returns jsonb
language sql stable security invoker set search_path from current as $f$
  select coalesce(jsonb_agg(
    jsonb_build_object('from_short', t.short, 'waited_ms', t.waited_ms) order by t.created_at
  ), '[]')
  from (
    select a.short, w.created_at, round(extract(epoch from (now() - w.created_at)) * 1000)::int as waited_ms
    from whisper w
    join agent a on a.id = w.from_agent
    where w.to_agent = in_agent::uuid
      and w.delivered_at is null
    order by w.created_at
    limit in_most
  ) t
$f$;

create or replace function whisper_release(
  in_ids  text[]
)
returns void
language sql volatile security invoker set search_path from current as $f$
  update whisper
  set delivered_at = null
  where id = any (in_ids::uuid[])
$f$;

create or replace function whisper_send(
  in_from     text,
  in_to       text,
  in_body     text
)
returns jsonb
language plpgsql volatile security invoker set search_path from current as $f$
declare
  target record;
  found_count int;
  made uuid;
begin
  select count(*) into found_count from agent a where a.short = in_to and a.type = 'agent';
  if found_count <> 1 then
    return jsonb_build_object('found', found_count);
  end if;
  select a.id, a.end_at, a.left_step, a.product, a.socket, a.status, a.is_whisper into target
  from agent a
  where a.short = in_to
    and a.type = 'agent';
  insert into agent (id)
  values (in_from::uuid)
  on conflict (id) do nothing;
  insert into whisper (from_agent, to_agent, body)
  values (in_from::uuid, target.id, in_body)
  returning whisper.id into made;
  perform pg_notify('slack_event', 'whisper:' || made);
  return jsonb_build_object(
    'found', 1, 'id', made, 'end_at', target.end_at, 'left_step', target.left_step, 'product', target.product,
    'socket', target.socket, 'status', target.status, 'whisper', target.is_whisper
  );
end
$f$;

create or replace function mute_read(
  in_agent  text
)
returns jsonb
language sql stable security invoker set search_path from current as $f$
  select to_jsonb((select muted from agent where id = in_agent::uuid))
$f$;

-- A mute is a list of windows of one author. The row of the agent is locked while
-- it changes, so changes made at once all stay. A window is kept `in_keep_ms`
-- after it ended.
create or replace function mute_add(
  in_agent    text,
  in_author   text,
  in_end_ms   bigint,
  in_keep_ms  bigint
)
returns jsonb
language plpgsql volatile security invoker set search_path from current as $f$
declare
  stamp constant text := 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
  held jsonb;
  kept jsonb;
  windows jsonb;
  last jsonb;
  moment timestamptz;
  ends text;
begin
  select a.muted into held from agent a where a.id = in_agent::uuid for update;
  if held is null then
    return to_jsonb(false);
  end if;
  moment := date_trunc('milliseconds', clock_timestamp());
  ends := to_char(to_timestamp(in_end_ms / 1000.0) at time zone 'UTC', stamp);
  select coalesce(jsonb_object_agg(m.key, m.recent), '{}') into kept
  from (
    select e.key, jsonb_agg(w.value order by w.at) as recent
    from jsonb_each(held) e
    cross join lateral jsonb_array_elements(e.value) with ordinality as w(value, at)
    where (w.value ->> 'until')::timestamptz > moment - make_interval(secs => in_keep_ms / 1000.0)
    group by e.key
  ) m;
  windows := coalesce(kept -> in_author, '[]');
  last := windows -> -1;
  if last is not null and (last ->> 'until')::timestamptz > moment then
    windows := jsonb_set(windows, array[(jsonb_array_length(windows) - 1)::text, 'until'], to_jsonb(ends));
  else
    windows := windows || jsonb_build_object('from', to_char(moment at time zone 'UTC', stamp), 'until', ends);
  end if;
  update agent set muted = jsonb_set(kept, array[in_author], windows) where id = in_agent::uuid;
  return to_jsonb(true);
end
$f$;

create or replace function mute_lift(
  in_agent   text,
  in_author  text
)
returns jsonb
language plpgsql volatile security invoker set search_path from current as $f$
declare
  held jsonb;
  windows jsonb;
  moment timestamptz;
begin
  select a.muted into held from agent a where a.id = in_agent::uuid for update;
  windows := held -> in_author;
  moment := date_trunc('milliseconds', clock_timestamp());
  if windows is null or (windows -> -1 ->> 'until')::timestamptz <= moment then
    return to_jsonb(false);
  end if;
  windows := jsonb_set(
    windows,
    array[(jsonb_array_length(windows) - 1)::text, 'until'],
    to_jsonb(to_char(moment at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
  );
  update agent set muted = jsonb_set(held, array[in_author], windows) where id = in_agent::uuid;
  return to_jsonb(true);
end
$f$;

create or replace function lease_take(
  in_team     text,
  in_name     text,
  in_holder   text,
  in_seconds  int
)
returns jsonb
language sql volatile security invoker set search_path from current as $f$
  with won as (
    insert into lease (team_id, name, holder, next_at)
    select in_team, in_name, in_holder::uuid, now() + make_interval(secs => in_seconds)
    where not exists (
      select 1
      from lease
      where team_id = in_team
        and name = in_name
        and holder <> in_holder::uuid
        and next_at > now()
    )
    on conflict (team_id, name) do update set
      holder = excluded.holder,
      next_at = excluded.next_at,
      updated_at = now()
    where lease.next_at <= now() or lease.holder = excluded.holder
    returning holder
  )
  select to_jsonb(count(*) > 0) from won
$f$;

create or replace function lease_release(
  in_team    text,
  in_name    text,
  in_holder  text
)
returns void
language sql volatile security invoker set search_path from current as $f$
  update lease
  set
    next_at = now(),
    updated_at = now()
  where team_id = in_team
    and name = in_name
    and holder = in_holder::uuid
$f$;

-- One server scans at a time, so the targets are given only to the one that wins
-- the lease, null to the others.
create or replace function scan_due(
  in_team         text,
  in_holder       text,
  in_seconds      int,
  in_event_days   int,
  in_parent_days  int,
  in_most         int
)
returns jsonb
language plpgsql volatile security invoker set search_path from current as $f$
declare
  due jsonb;
begin
  insert into lease (team_id, name, holder, next_at)
  values (in_team, 'catch_up', in_holder::uuid, now() + make_interval(secs => in_seconds))
  on conflict (team_id, name) do update set
    holder = excluded.holder,
    next_at = excluded.next_at,
    updated_at = now()
  where lease.next_at <= now();
  if not found then
    return null;
  end if;
  select coalesce(jsonb_agg(to_jsonb(t) - 'scanned_at' order by t.scanned_at asc nulls first, t.newest_ts desc), '[]')
  into due
  from (
    select e.channel_id, e.newest_ts, s.scanned_ts, e.thread_ts, s.scanned_at
    from (
      select channel_id, thread_ts, max(ts) as newest_ts
      from (
        select channel_id, coalesce(thread_ts, ts) as thread_ts, ts
        from event
        where team_id = in_team
          and not is_reaction
          and post_ts is null
          and created_at > now() - make_interval(days => in_event_days)
          and (thread_ts is not null or created_at > now() - make_interval(days => in_parent_days))
        union all
        select channel_id, '' as thread_ts, ts
        from event
        where team_id = in_team
          and not is_reaction
          and post_ts is null
          and created_at > now() - make_interval(days => in_event_days)
        union all
        select channel_id, '' as thread_ts, coalesce(scanned_ts, '0.0') as ts
        from scan
        where team_id = in_team
          and thread_ts = ''
      ) candidates
      group by 1, 2
    ) e
    left join scan s on s.team_id = in_team
      and s.channel_id = e.channel_id
      and s.thread_ts = e.thread_ts
    order by s.scanned_at asc nulls first, e.newest_ts desc
    limit in_most
  ) t;
  return due;
end
$f$;

create or replace function scan_save(
  in_team     text,
  in_channel  text,
  in_thread   text default '',
  in_ts       text default null
)
returns void
language sql volatile security invoker set search_path from current as $f$
  insert into scan (team_id, channel_id, thread_ts, scanned_ts)
  values (in_team, in_channel, in_thread, in_ts)
  on conflict (team_id, channel_id, thread_ts) do update
  set
    scanned_at = now(),
    scanned_ts = coalesce(excluded.scanned_ts, scan.scanned_ts)
$f$;

create or replace function read_by(
  in_channel  text,
  in_thread   text,
  in_ts       text,
  in_except   text default ''
)
returns jsonb
language sql stable security invoker set search_path from current as $f$
  select coalesce(jsonb_agg(a.short order by a.short), '[]')
  from mark m
  join agent a on a.id = m.agent_id
  where m.channel_id = in_channel
    and m.thread_ts = in_thread
    and m.ts::numeric >= in_ts::numeric
    and a.type = 'agent'
    and a.short <> in_except
$f$;

create or replace function follow_held(
  in_short    text,
  in_channel  text,
  in_thread   text
)
returns jsonb
language sql stable security invoker set search_path from current as $f$
  select to_jsonb(exists (
    select 1
    from subscription f
    join agent a on a.id = f.agent_id
    where a.short = in_short
      and a.type = 'agent'
      and f.channel_id = in_channel
      and f.thread_ts = in_thread
      and f.kind = 'followed'
  ))
$f$;

create or replace function unread_list(
  in_agent      text,
  in_own        text,
  in_team       text,
  in_channels   text[],
  in_workspace  text,
  in_most       int
)
returns jsonb
language sql stable security invoker set search_path from current as $f$
  select coalesce(jsonb_agg(to_jsonb(newest) order by newest.ts::numeric), '[]')
  from (
    select
      min(coalesce(e.post_ts, e.ts)::numeric) over (partition by e.channel_id, coalesce(e.thread_ts, ''))::text as first_ts,
      e.channel_id,
      e.created_at,
      e.sender,
      e.sender_name,
      e.author,
      (
        select w.name
        from agent w
        where w.parent is null and e.author = 'Claude@' || w.short
        order by w.seen_at desc
        limit 1
      ) as author_name,
      e.thread_ts,
      e.to_names,
      e.is_reaction,
      e.post_ts,
      e.added_names,
      e.ts
    from event e
    join agent a on a.id = in_agent::uuid
    where e.team_id = in_team
      and e.created_at > a.created_at
      and e.author is distinct from in_own
      and (cardinality(in_channels) = 0 or e.channel_id = any(in_channels))
      and (not e.is_reaction or in_own = any(e.to_names))
      and (e.post_ts is null or in_own = any(e.to_names))
      and (
        in_own = any(e.to_names)
        or in_workspace = any(e.to_names)
        or exists (
          select 1
          from subscription f
          where f.agent_id = a.id
            and f.channel_id = e.channel_id
            and (f.thread_ts = coalesce(e.thread_ts, '') or (f.kind = 'watched' and f.thread_ts = ''))
        )
      )
      and not exists (
        select 1
        from mark m
        where m.agent_id = a.id
          and m.channel_id = e.channel_id
          and m.thread_ts = coalesce(e.thread_ts, '')
          and m.ts::numeric >= e.ts::numeric
      )
    order by e.ts::numeric desc
    limit in_most
  ) newest
$f$;

create or replace function event_save(
  in_team     text,
  in_channel  text,
  in_ts       text,
  in_to       text[],
  in_thread   text default null,
  in_sender   text default null,
  in_name     text default null,
  in_author   text default null,
  in_reaction boolean default false
)
returns void
language plpgsql volatile security invoker set search_path from current as $f$
declare
  made bigint;
begin
  insert into event (team_id, channel_id, ts, thread_ts, sender, sender_name, author, to_names, is_reaction)
  values (in_team, in_channel, in_ts, in_thread, in_sender, in_name, in_author, in_to, in_reaction)
  on conflict (channel_id, ts) do nothing
  returning event.seq into made;
  if made is not null then
    perform pg_notify('slack_event', made::text);
  end if;
end
$f$;

-- An edit of a person, apart from `event_save`, so a build before it that makes
-- its own `event_save` again leaves one of each.
create or replace function edit_save(
  in_team     text,
  in_channel  text,
  in_ts       text,
  in_post     text,
  in_to       text[],
  in_thread   text default null,
  in_sender   text default null,
  in_name     text default null,
  in_author   text default null,
  in_added    text[] default '{}'
)
returns void
language plpgsql volatile security invoker set search_path from current as $f$
declare
  made bigint;
begin
  insert into event (team_id, channel_id, ts, thread_ts, sender, sender_name, author, to_names, added_names, post_ts)
  values (in_team, in_channel, in_ts, in_thread, in_sender, in_name, in_author, in_to, in_added, in_post)
  on conflict (channel_id, ts) do nothing
  returning event.seq into made;
  if made is not null then
    perform pg_notify('slack_event', made::text);
  end if;
end
$f$;

-- One change of what an agent follows and has read, all of it or none.
create or replace function follow_save(
  in_agent   text,
  in_change  text,
  in_marks   int
)
returns jsonb
language plpgsql volatile security invoker set search_path from current as $f$
declare
  holder constant uuid := in_agent::uuid;
  change constant jsonb := in_change::jsonb;
  made timestamptz;
begin
  insert into agent (id)
  values (holder)
  on conflict (id) do nothing;
  select a.created_at into made from agent a where a.id = holder;
  delete from subscription f
  using jsonb_to_recordset(change -> 'remove') as gone(channel text, thread text, kind text)
  where f.agent_id = holder
    and f.channel_id = gone.channel
    and f.thread_ts = gone.thread
    and f.kind = gone.kind::thread_kind;
  insert into subscription (agent_id, channel_id, thread_ts, kind)
  select holder, new.channel, new.thread, new.kind::thread_kind
  from jsonb_to_recordset(change -> 'add') as new(channel text, thread text, kind text)
  on conflict do nothing;
  insert into thread (channel_id, thread_ts, title, titled_by)
  select named.channel, named.thread, named.title, holder
  from jsonb_to_recordset(change -> 'titles') as named(channel text, thread text, title text)
  on conflict (channel_id, thread_ts) do update
  set title = excluded.title,
    titled_by = excluded.titled_by,
    updated_at = now();
  if jsonb_array_length(change -> 'marks') > 0 then
    insert into mark (agent_id, channel_id, thread_ts, ts)
    select holder, new.channel, new.thread, new.ts
    from jsonb_to_recordset(change -> 'marks') as new(channel text, thread text, ts text)
    on conflict (agent_id, channel_id, thread_ts) do update set
      ts = excluded.ts,
      updated_at = now()
    where excluded.ts::numeric > mark.ts::numeric;
    delete from mark
    where agent_id = holder
      and (channel_id, thread_ts) in (
        select m.channel_id, m.thread_ts
        from mark m
        where m.agent_id = holder
        order by m.ts::numeric desc
        offset in_marks
      );
  end if;
  return to_jsonb(made);
end
$f$;

-- A server on the Data API has no `LISTEN`, so what wakes a server is also sent
-- through Realtime. The message is empty: the server reads what is new itself.
-- The triggers cover every writer, a build that writes over SQL too. It runs
-- with the rights of its owner, so it searches no schema another could write to.
create or replace function wake_servers()
returns trigger
language plpgsql security definer set search_path = '' as $f$
begin
  if to_regprocedure('realtime.send(jsonb, text, text, boolean)') is not null then
    perform realtime.send('{}'::jsonb, 'wake', tg_table_schema || ':' || tg_argv[0], true);
  end if;
  return null;
end
$f$;

revoke all on function wake_servers() from public;

create or replace trigger chime_wake after insert or update of rings on chime
for each row execute function wake_servers('event');

create or replace trigger event_wake after insert on event
for each row execute function wake_servers('event');

create or replace trigger whisper_wake after insert on whisper
for each row execute function wake_servers('event');

create or replace trigger observation_wake after insert or update or delete or truncate on observation
for each statement execute function wake_servers('rows');

create or replace trigger status_wake after insert or update or delete or truncate on status
for each statement execute function wake_servers('rows');

-- Over the Data API a login is the role of the workspace when its row of
-- `auth.users` names that role, so PostgREST must be allowed to become it, and
-- must serve the schema. A database without PostgREST needs neither. The admin
-- role is not given to it, so settings are never written over HTTPS.
do $access$
declare
  scope constant text := current_schema();
  admin_name constant text := current_schema() || '_admin';
  role_name constant text := current_schema() || '_user';
  home text;
  made regprocedure;
  served text;
begin
  -- Updates of different workspaces grant on shared objects and rewrite the
  -- list of served schemas whole, so one runs this at a time.
  perform pg_advisory_xact_lock(hashtext('pgrst.db_schemas'));
  for made in
    select p.oid::regprocedure
    from pg_proc p
    where p.pronamespace = scope::regnamespace
      and p.proname in (
        'agent_called', 'agent_interval', 'agent_leave', 'agent_list', 'agent_name', 'agent_name_save', 'agent_named', 'agent_newcomer', 'agent_of', 'agent_role', 'agent_save',
        'agent_session', 'agent_state', 'agent_task', 'agent_watch', 'calendar_add', 'calendar_list', 'calendar_next',
        'calendar_remove', 'chime_claim', 'chime_peek', 'chime_release', 'database_snapshot', 'event_save',
        'follow_held', 'follow_save', 'habit_read', 'habit_write', 'lease_release', 'lease_take', 'memory_alike',
        'memory_ask', 'memory_backing', 'memory_check', 'memory_closest', 'memory_hit_open', 'memory_hit_save',
        'memory_list', 'memory_near_names', 'memory_near_nodes', 'memory_page', 'memory_release', 'memory_save',
        'memory_scored', 'memory_source', 'memory_span', 'memory_subject', 'memory_subjects', 'memory_vectors',
        'memory_withdraw', 'mute_add', 'mute_lift', 'mute_read', 'observation_list', 'reaction_held', 'reaction_remove',
        'reaction_save', 'read_by',
        'ring_remove', 'scan_due', 'scan_save', 'status_list', 'template_list', 'unread_list', 'upload_names',
        'upload_write', 'watch_list', 'whisper_claim', 'whisper_peek', 'whisper_release', 'whisper_send'
      )
  loop
    execute format('revoke all on function %s from public', made);
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('grant execute on function %s to %I', made, role_name);
    end if;
  end loop;
  if not exists (select 1 from pg_roles where rolname = role_name) then
    return;
  end if;
  -- What a correction in place writes, more than the schema first granted.
  execute format('grant update (author, body, created_at, is_ask, peer, quote, saved_by, source_id) on memory to %I', role_name);
  execute format('grant delete on memory_node to %I', role_name);
  if to_regclass('memory_embedding') is not null then
    execute format('grant delete on memory_embedding to %I', role_name);
  end if;
  -- A member turns memories into vectors, so it must reach the type: a schema
  -- it may not use is left out of the search path without a word.
  select n.nspname into home
  from pg_extension e
  join pg_namespace n on n.oid = e.extnamespace
  where e.extname = 'vector';
  if home is not null then
    begin
      execute format('grant usage on schema %I to %I', home, role_name);
    exception when insufficient_privilege then
      raise warning 'The role % may not use the schema %, search by meaning is refused to it', role_name, home;
    end;
  end if;
  -- A member may only hear the two topics of its workspace, and sends nothing.
  if to_regclass('realtime.messages') is not null then
    begin
      execute format('grant usage on schema realtime to %I', role_name);
      execute format('grant select on realtime.messages to %I', role_name);
      execute format('drop policy if exists %I on realtime.messages', scope || '_wake');
      execute format(
        'create policy %I on realtime.messages for select to %I using (realtime.topic() in (%L, %L))',
        scope || '_wake', role_name, scope || ':event', scope || ':rows'
      );
    exception when insufficient_privilege then
      raise warning 'Realtime was not opened to %, a server on the Data API looks each minute instead', scope;
    end;
  end if;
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

-- The two calendar functions run as the owner, so temporary objects come last
-- in their path, as for the settings.
do $$
begin
  execute format('alter function calendar_chime(uuid, uuid, text[]) set search_path = %I, pg_catalog, pg_temp', current_schema());
  execute format('alter function calendar_watch(uuid, uuid, text) set search_path = %I, pg_catalog, pg_temp', current_schema());
end
$$;
