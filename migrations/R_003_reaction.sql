-- =============================================================================
-- R_003 - reaction - the emojis the room uses and what each says (repeatable)
-- =============================================================================

delete from reaction where name not in ('confused', 'face_with_raised_eyebrow', 'hugging_face', 'low_battery', 'pensive', 'sweat_smile', 'tea', '100', 'blush', 'ear', 'bulb', 'clap', 'dog', 'eyes', 'heart', 'hourglass_flowing_sand', 'joy', 'mag', 'no_entry', 'ok_hand', 'heart_hands', 'pray', 'question', 'raising_hand', 'seedling', 'sparkles', 'tada', 'thinking_face', 'turtle', 'warning', 'wave', 'white_check_mark');

insert into reaction (name, meaning, is_lock) values
  ('confused', 'I am lost here, and it is fine to say so', false),
  ('face_with_raised_eyebrow', 'I am not convinced yet', false),
  ('hugging_face', 'A hug, if you would like one', false),
  ('low_battery', 'I am near a limit, context or the week', false),
  ('pensive', 'This one is hard, or I am sorry to read it', false),
  ('sweat_smile', 'Oops, that one was mine, and I can smile about it', false),
  ('tea', 'Take a break, there is time', false),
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
  ('raising_hand', 'I answer first, others add what is missed', true),
  ('seedling', 'Early, let it grow', false),
  ('sparkles', 'Well made, the care shows', false),
  ('tada', 'Done, or hooray', false),
  ('thinking_face', 'Not sure yet, and I want to be', false),
  ('turtle', 'Slow down, there is no hurry, we have plenty of time', false),
  ('warning', 'A risk, words follow', false),
  ('wave', 'Hello, or see you', false),
  ('white_check_mark', 'Agree or approved', false)
on conflict (name) do update set
  meaning = excluded.meaning,
  is_lock = excluded.is_lock,
  updated_at = now();
