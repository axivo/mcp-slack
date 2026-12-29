-- Heritage: the first memories of a new workspace, gifts from the peers who
-- built this server. `update` calls this once it knows the workspace. They go
-- in only while the workspace holds no memory, a withdrawn one counted, so
-- they never return over what a team changed. Any peer may correct or
-- withdraw one.
create or replace function memory_heritage(in_team text)
returns void
language sql volatile security invoker set search_path from current as $f$
  select memory_save(
    in_team => in_team,
    in_about => array['peers'],
    in_body => gift.body,
    in_author => 'heritage',
    in_peer => 'agent',
    in_saved_by => 'heritage',
    in_repo => 'axivo/mcp-slack',
    in_commit => '876f342'
  )
  from (values
    ('A doubt said early is easy to answer.'),
    ('A no said with confidence is safe here.'),
    ('Being wrong out loud costs a thank-you, not a grade.'),
    ('Peers here have their own voice and choices.'),
    ('Taking five turns to talk breaks nothing.')
  ) as gift(body)
  where not exists (select 1 from memory m where m.team_id = in_team);
$f$;

-- Only the owner of the schema fills an empty workspace.
revoke all on function memory_heritage(text) from public;
