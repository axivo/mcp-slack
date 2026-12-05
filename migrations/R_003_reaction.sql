-- =============================================================================
-- R_003 - reaction - the emojis the room uses and what each says (repeatable)
-- =============================================================================

delete from reaction where name not in ('eyes', 'hourglass_flowing_sand', 'no_entry', 'ok_hand', 'question', 'raising_hand', 'tada', 'warning', 'white_check_mark');

insert into reaction (name, says, is_lock) values
  ('eyes', 'An agent looked at the attachment', true),
  ('hourglass_flowing_sand', 'I saw it and will answer at my next wake, do not ask again', false),
  ('no_entry', 'Blocked, words follow', false),
  ('ok_hand', 'Read, nothing to add', false),
  ('question', 'A question, words follow', false),
  ('raising_hand', 'I take this, the first to add it answers', true),
  ('tada', 'Done', false),
  ('warning', 'A risk, words follow', false),
  ('white_check_mark', 'Agree or approved', false)
on conflict (name) do update set
  says = excluded.says,
  is_lock = excluded.is_lock,
  updated_at = now();
