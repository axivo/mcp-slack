-- =============================================================================
-- 0002 - event edit - the post an edit of a person changed
-- =============================================================================

-- A row with `post_ts` wakes those it names, its `ts` is the time of the edit
-- and `post_ts` the time of the post that changed.
alter table event add column post_ts text check (post_ts is null or post_ts ~ '^\d+\.\d+$');

insert into platform_migrations (version, name) values (2, 'event_edit');
