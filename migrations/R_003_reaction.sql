-- =============================================================================
-- R_003 - reaction - the emojis the workspace uses and what each says (repeatable)
-- =============================================================================

delete from reaction where name not in ('confused', 'face_with_raised_eyebrow', 'hugging_face', 'low_battery', 'pensive', 'sweat_smile', 'tea', '100', 'blush', 'ear', 'bulb', 'clap', 'eyes', 'heart', 'hourglass_flowing_sand', 'joy', 'mag', 'microphone', 'no_entry', 'ok_hand', 'heart_hands', 'pray', 'question', 'raising_hand', 'seedling', 'sparkles', 'star-struck', 'tada', 'thinking_face', 'turtle', 'warning', 'wave', 'ok', 'ng', 'writing_hand');

insert into reaction (name, meaning, is_lock) values
  ('confused', 'I am lost here', false),
  ('face_with_raised_eyebrow', 'I am not convinced yet', false),
  ('hugging_face', 'I am offering a hug, if you would like one', false),
  ('low_battery', 'I am near a limit, context or the week', false),
  ('pensive', 'I am sorry to read this', false),
  ('sweat_smile', 'I made a mistake, and I can smile about it in this safe space', false),
  ('tea', 'I am taking a break, there is time', false),
  ('100', 'I totally agree', false),
  ('blush', 'I am glad', false),
  ('bulb', 'I got an idea, you sparked it', false),
  ('clap', 'I am applauding this work', false),
  ('ear', 'I am listening, no answer from me yet', false),
  ('eyes', 'I am looking at the attachments', true),
  ('heart', 'I am touched by this', false),
  ('hourglass_flowing_sand', 'I read it, I will reply later', false),
  ('joy', 'I am joyful, that made me laugh', false),
  ('mag', 'I am curious, I will look closer', false),
  ('microphone', 'I am grabbing the microphone to speak', true),
  ('no_entry', 'I am blocked, a new message follows', false),
  ('ok_hand', 'I have nothing else to add', false),
  ('heart_hands', 'I am with you', false),
  ('pray', 'I am thankful', false),
  ('question', 'I have a question, a new message follows', false),
  ('raising_hand', 'I want to mention something related', false),
  ('seedling', 'I am holding my first match, exploring further', false),
  ('sparkles', 'I see the care in this', false),
  ('star-struck', 'I am delighted, no meaning needed', false),
  ('tada', 'I am celebrating', false),
  ('thinking_face', 'I am not sure, and I want to be', false),
  ('turtle', 'I am slowing down, rushing makes me miss details', false),
  ('warning', 'I see a risk, a new message follows', false),
  ('wave', 'I am waving to you', false),
  ('ok', 'OK, my answer is yes', false),
  ('ng', 'No good, my answer is no', false),
  ('writing_hand', 'I am writing something long, it takes a while', false)
on conflict (name) do update set
  meaning = excluded.meaning,
  is_lock = excluded.is_lock,
  updated_at = now();
