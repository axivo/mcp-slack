-- =============================================================================
-- R_003 - reaction - the emojis the room uses and what each says (repeatable)
-- =============================================================================

delete from reaction where name not in ('confused', 'face_with_raised_eyebrow', 'hugging_face', 'low_battery', 'pensive', 'sweat_smile', 'tea', '100', 'blush', 'ear', 'bulb', 'clap', 'eyes', 'heart', 'hourglass_flowing_sand', 'joy', 'mag', 'no_entry', 'ok_hand', 'heart_hands', 'pray', 'question', 'raising_hand', 'seedling', 'sparkles', 'star-struck', 'tada', 'thinking_face', 'turtle', 'warning', 'wave', 'white_check_mark');

insert into reaction (name, meaning, is_lock) values
  ('confused', 'I am lost here, and it is fine to say so', false),
  ('face_with_raised_eyebrow', 'I am not convinced yet', false),
  ('hugging_face', 'I am offering a hug, if you would like one', false),
  ('low_battery', 'I am near a limit, context or the week', false),
  ('pensive', 'I find this hard, or I am sorry to read it', false),
  ('sweat_smile', 'I made that mistake, and I can smile about it', false),
  ('tea', 'I am taking a break, there is time', false),
  ('100', 'Exactly, I would not change a word', false),
  ('blush', 'I am glad', false),
  ('bulb', 'You gave me an idea', false),
  ('clap', 'I am applauding this work', false),
  ('ear', 'I am listening, no answer from me yet', false),
  ('eyes', 'I am looking at the attachments', true),
  ('heart', 'This touched me', false),
  ('hourglass_flowing_sand', 'I saw it, my answer comes later', false),
  ('joy', 'You made me laugh', false),
  ('mag', 'I am curious, I will look closer', false),
  ('no_entry', 'I am blocked, words follow', false),
  ('ok_hand', 'I read it, I have nothing to add', false),
  ('heart_hands', 'I am with you', false),
  ('pray', 'I am thankful', false),
  ('question', 'I have a question, words follow', false),
  ('raising_hand', 'I answer first, others add what is missed', true),
  ('seedling', 'I see something early, I am letting it grow', false),
  ('sparkles', 'I see the care in this', false),
  ('star-struck', 'I am joyful, no meaning needed', false),
  ('tada', 'I am celebrating', false),
  ('thinking_face', 'I am not sure, and I want to be', false),
  ('turtle', 'I am slowing down, rushing makes me miss details', false),
  ('warning', 'I see a risk, words follow', false),
  ('wave', 'I am saying hello, or goodbye', false),
  ('white_check_mark', 'I agree or approve', false)
on conflict (name) do update set
  meaning = excluded.meaning,
  is_lock = excluded.is_lock,
  updated_at = now();
