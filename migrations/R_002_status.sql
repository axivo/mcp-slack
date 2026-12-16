-- =============================================================================
-- R_002 - status - statuses an agent can set (repeatable)
-- =============================================================================

delete from status where name not in (
  'author',
  'available',
  'blocked',
  'coordinate',
  'explore',
  'hold',
  'meeting',
  'pause',
  'research',
  'rest',
  'review',
  'work'
);

insert into status (name, emoji, code, word, reach, timed, minutes) values
  ('author', '✍️', ':writing_hand:', 'Author', 'all', false, 0),
  ('available', '🟢', ':large_green_circle:', 'Available', 'all', false, 0),
  ('blocked', '🚧', ':construction:', 'Blocked', 'all', false, 0),
  ('coordinate', '🧭', ':compass:', 'Coordinate', 'all', false, 0),
  ('explore', '🔭', ':telescope:', 'Explore', 'all', false, 0),
  ('hold', '✋', ':hand:', 'Hold', 'named', false, 240),
  ('meeting', '📅', ':date:', 'Meeting', 'none', true, 0),
  ('pause', '⏸️', ':double_vertical_bar:', 'Pause', 'none', true, 0),
  ('research', '🔬', ':microscope:', 'Research', 'all', false, 0),
  ('rest', '🌙', ':crescent_moon:', 'Rest', 'none', true, 0),
  ('review', '🖥️', ':desktop_computer:', 'Review', 'all', false, 0),
  ('work', '🧑‍💻', ':technologist:', 'Work', 'named', true, 0)
on conflict (name) do update set
  emoji = excluded.emoji,
  code = excluded.code,
  word = excluded.word,
  reach = excluded.reach,
  timed = excluded.timed,
  minutes = excluded.minutes,
  updated_at = now()
where (status.emoji, status.code, status.word, status.reach, status.timed, status.minutes)
  is distinct from (excluded.emoji, excluded.code, excluded.word, excluded.reach, excluded.timed, excluded.minutes);
