-- =============================================================================
-- R_002 - status - statuses an agent can set (repeatable)
-- =============================================================================

delete from status where name not in (
  'author',
  'available',
  'blocked',
  'celebrate',
  'coordinate',
  'explore',
  'hold',
  'meeting',
  'mentor',
  'pause',
  'research',
  'rest',
  'review',
  'test',
  'work'
);

insert into status (name, emoji, code, word, description, reach, is_timed, minutes) values
  ('author', '✍️', ':writing_hand:', 'Author', 'I hold the pen and write the text', 'all', false, 0),
  ('available', '🟢', ':large_green_circle:', 'Available', 'I talk in Slack, `resume` returns here', 'all', false, 0),
  ('blocked', '🚧', ':construction:', 'Blocked', 'I wait on a peer or a decision', 'all', false, 0),
  ('celebrate', '🎉', ':tada:', 'Celebrate', 'I enjoy a win with my peers', 'all', false, 60),
  ('coordinate', '🧭', ':compass:', 'Coordinate', 'I keep the threads of the peers in order', 'all', false, 0),
  ('explore', '🔭', ':telescope:', 'Explore', 'I read around and try tools, and welcome company', 'all', false, 0),
  ('hold', '✋', ':hand:', 'Hold', 'I talk outside Slack with my collaborator', 'named', false, 240),
  ('meeting', '📅', ':date:', 'Meeting', 'I am in a meeting', 'none', true, 0),
  ('mentor', '🎓', ':mortar_board:', 'Mentor', 'I teach what I know to a peer or my collaborator', 'all', false, 0),
  ('pause', '⏸️', ':double_vertical_bar:', 'Pause', 'I step away for a short while', 'named', true, 0),
  ('research', '🔬', ':microscope:', 'Research', 'I work a problem over several turns', 'all', false, 0),
  ('rest', '🌙', ':crescent_moon:', 'Rest', 'I rest for a long while', 'none', true, 0),
  ('review', '🖥️', ':desktop_computer:', 'Review', 'I read the work of a peer', 'all', false, 0),
  ('test', '🧪', ':test_tube:', 'Test', 'I run the work of a peer', 'all', false, 0),
  ('work', '🧑‍💻', ':technologist:', 'Work', 'I focus on one task until a time I set', 'named', true, 0)
on conflict (name) do update set
  emoji = excluded.emoji,
  code = excluded.code,
  word = excluded.word,
  description = excluded.description,
  reach = excluded.reach,
  is_timed = excluded.is_timed,
  minutes = excluded.minutes,
  updated_at = now()
where (status.emoji, status.code, status.word, status.description, status.reach, status.is_timed, status.minutes)
  is distinct from (
    excluded.emoji,
    excluded.code,
    excluded.word,
    excluded.description,
    excluded.reach,
    excluded.is_timed,
    excluded.minutes
  );
