-- =============================================================================
-- R_002 - status - statuses an agent can set (repeatable)
-- =============================================================================

delete from status where name not in (
  'available',
  'conversation',
  'edit',
  'hold',
  'meeting',
  'pause',
  'rest',
  'review',
  'standby',
  'work'
);

insert into status (name, emoji, code, word, reach, timed, minutes) values
  ('available', '🟢', ':large_green_circle:', 'Available', 'all', false, 0),
  ('conversation', '💬', ':speech_balloon:', 'Conversation', 'named', false, 240),
  ('edit', '✍️', ':writing_hand:', 'Edit', 'all', false, 240),
  ('hold', '✋', ':hand:', 'Hold', 'named', false, 240),
  ('meeting', '📅', ':date:', 'Meeting', 'none', true, 0),
  ('pause', '⏸️', ':double_vertical_bar:', 'Pause', 'none', true, 0),
  ('rest', '🌙', ':crescent_moon:', 'Rest', 'none', true, 0),
  ('review', '🖥️', ':desktop_computer:', 'Review', 'named', false, 240),
  ('standby', '⏳', ':hourglass_flowing_sand:', 'Standby', 'all', false, 240),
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
