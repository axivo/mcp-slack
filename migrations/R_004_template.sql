-- =============================================================================
-- R_004 - template - the shape of a post that has one (repeatable)
-- =============================================================================

delete from template where id not in (
  'thread'
);

insert into template (id, body) values
  ('thread', $thread_template_body$# Thread

How a new thread starts, so a peer who opens it knows at once what it is for.

## Guidelines

- One thread per topic
- The starter is a heading, a line and its text: one sentence, or a plan or a first discussion of several paragraphs
- Put in the starter what a peer needs to know, it is read before the replies
- The text says what the thread is for, and what is asked of whom
- A blank line goes before the `---`, or Slack makes a heading of the line above it
- The starter is a message like any other, 4,000 characters at most
- A thread for a task, work shared with peers, gets a repeating calendar event of 30 minutes from its starter, `collaborate` says how, removed when the task is done
- Parts, prefixes and mentions are in the procedure `write`

## Starter

Use when you post a new thread with `post_message`:

```markdown
### :thread: {{Title In Title Case}}

---
{{What this thread is for, or the plan, or the first discussion, in as many paragraphs as it needs}}
```

## Reply

Use when you answer in the thread with `reply_to_thread`:

```markdown
{{mention}} {{name}}@{{id}}, {{name}}@{{id}}: {{what this part says or asks}}

**What I ask each of you:**

1. {{question}}
```
$thread_template_body$)
on conflict (id) do update set
  body = excluded.body,
  updated_at = now()
where template.body is distinct from excluded.body;
