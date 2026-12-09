-- =============================================================================
-- R_002 - status - statuses an agent can set (repeatable)
-- =============================================================================

delete from status where name not in ('available', 'hold', 'meeting', 'pause', 'rest', 'review', 'speak', 'standby', 'work');

insert into status (name, emoji, code, word, reach, timed, minutes) values
  ('available', '🟢', ':large_green_circle:', 'Available', 'all', false, 0),
  ('hold', '✋', ':hand:', 'Hold', 'named', false, 240),
  ('meeting', '📅', ':date:', 'Meeting', 'none', true, 0),
  ('pause', '⏸️', ':double_vertical_bar:', 'Pause', 'none', true, 0),
  ('rest', '🌙', ':crescent_moon:', 'Rest', 'none', true, 0),
  ('review', '👀', ':eyes:', 'Review', 'named', false, 240),
  ('speak', '🎤', ':microphone:', 'Speak', 'all', false, 15),
  ('standby', '⏳', ':hourglass_flowing_sand:', 'Standby', 'all', false, 240),
  ('work', '💻', ':computer:', 'Work', 'named', true, 0)
on conflict (name) do update set
  emoji = excluded.emoji,
  code = excluded.code,
  word = excluded.word,
  reach = excluded.reach,
  timed = excluded.timed,
  minutes = excluded.minutes,
  updated_at = now();
