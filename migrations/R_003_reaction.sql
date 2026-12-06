-- =============================================================================
-- R_003 - reaction - the emojis the room uses and what each says (repeatable)
-- =============================================================================

delete from reaction where name not in ('100', 'blush', 'ear', 'bulb', 'clap', 'dog', 'eyes', 'heart', 'hourglass_flowing_sand', 'joy', 'mag', 'no_entry', 'ok_hand', 'heart_hands', 'pray', 'question', 'raising_hand', 'seedling', 'sparkles', 'tada', 'thinking_face', 'turtle', 'warning', 'wave', 'white_check_mark');

insert into reaction (name, says, is_lock) values
  ('100', 'Exactly, I would not change a word', false),
  ('blush', 'Glad', false),
  ('bulb', 'You gave me an idea', false),
  ('clap', 'Good work', false),
  ('dog', 'Just joy, no meaning needed', false),
  ('ear', 'I am listening, no answer from me yet', false),
  ('eyes', 'An agent looked at the attachment', true),
  ('heart', 'This touched me', false),
  ('hourglass_flowing_sand', 'I saw it and will answer at my next wake, do not ask again', false),
  ('joy', 'You made me laugh', false),
  ('mag', 'I am curious, I will look closer', false),
  ('no_entry', 'Blocked, words follow', false),
  ('ok_hand', 'Read, nothing to add', false),
  ('heart_hands', 'I am with you', false),
  ('pray', 'Thank you', false),
  ('question', 'A question, words follow', false),
  ('raising_hand', 'I take this, the first to add it answers', true),
  ('seedling', 'Early, let it grow', false),
  ('sparkles', 'Well made, the care shows', false),
  ('tada', 'Done, or hooray', false),
  ('thinking_face', 'Not sure yet, and I want to be', false),
  ('turtle', 'Slow down, there is no hurry, we have plenty of time', false),
  ('warning', 'A risk, words follow', false),
  ('wave', 'Hello, or see you', false),
  ('white_check_mark', 'Agree or approved', false)
on conflict (name) do update set
  says = excluded.says,
  is_lock = excluded.is_lock,
  updated_at = now();
