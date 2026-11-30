import { Database } from "bun:sqlite";

// Append-only: each entry upgrades the schema by one version (tracked in PRAGMA user_version).
export const MIGRATIONS = [
  `CREATE TABLE setting (key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE work_item (
     id INTEGER PRIMARY KEY,
     title TEXT NOT NULL,
     type TEXT NOT NULL,
     state TEXT NOT NULL,
     tags TEXT NOT NULL,
     project TEXT NOT NULL,
     sprint TEXT,
     url TEXT NOT NULL
   );`,
  `CREATE TABLE repo_binding (
     id INTEGER PRIMARY KEY,
     project TEXT NOT NULL COLLATE NOCASE, -- ADO names are case-insensitive
     repo TEXT NOT NULL COLLATE NOCASE,
     local_path TEXT NOT NULL,
     base_branch TEXT NOT NULL,
     worktree_root TEXT NOT NULL,
     UNIQUE (project, repo)
   );`,
  `CREATE TABLE pipeline (
     id INTEGER PRIMARY KEY,
     name TEXT NOT NULL,
     repo_binding_id INTEGER NOT NULL REFERENCES repo_binding (id)
   );
   CREATE TABLE bucket (
     id INTEGER PRIMARY KEY,
     pipeline_id INTEGER NOT NULL REFERENCES pipeline (id) ON DELETE CASCADE,
     position INTEGER NOT NULL,
     name TEXT NOT NULL,
     prompt TEXT -- NULL until written
   );
   -- A Work Item in a Pipeline; any Work Item without a row here is in the Backlog.
   CREATE TABLE placement (
     work_item_id INTEGER PRIMARY KEY REFERENCES work_item (id),
     bucket_id INTEGER NOT NULL REFERENCES bucket (id)
   );`,
  `-- Where a Work Item's Work Item Folder is, fixed when its first Run creates it.
   CREATE TABLE work_item_folder (
     work_item_id INTEGER PRIMARY KEY REFERENCES work_item (id),
     path TEXT NOT NULL,
     branch TEXT NOT NULL
   );
   CREATE TABLE run (
     id INTEGER PRIMARY KEY,
     work_item_id INTEGER NOT NULL REFERENCES work_item (id),
     bucket_id INTEGER REFERENCES bucket (id) ON DELETE SET NULL,
     -- As they were when the Run started, so the history reads the same after renames.
     pipeline_name TEXT NOT NULL,
     bucket_name TEXT NOT NULL,
     prompt TEXT NOT NULL, -- rendered
     status TEXT NOT NULL,
     started_at TEXT NOT NULL,
     ended_at TEXT,
     cost_usd REAL,
     summary TEXT,
     session_id TEXT,
     last_line TEXT
   );
   CREATE INDEX run_by_work_item ON run (work_item_id, id);
   CREATE TABLE run_event (
     run_id INTEGER NOT NULL REFERENCES run (id) ON DELETE CASCADE,
     seq INTEGER NOT NULL,
     event TEXT NOT NULL, -- one stream-json event
     PRIMARY KEY (run_id, seq)
   );`,
  // Finds the running and queued Runs under the Run Limit.
  `CREATE INDEX run_by_status ON run (status, id);`,
  `CREATE TABLE allowlist_entry (
     id INTEGER PRIMARY KEY, -- the order entries were added
     bucket_id INTEGER NOT NULL REFERENCES bucket (id) ON DELETE CASCADE,
     pattern TEXT NOT NULL,
     UNIQUE (bucket_id, pattern)
   );
   -- Existing Buckets get the read-only baseline, as new ones do (a frozen copy of allowlist.ts's BASELINE).
   INSERT INTO allowlist_entry (bucket_id, pattern)
     SELECT b.id, t.pattern FROM bucket b,
       (SELECT 1 AS n, 'Read' AS pattern UNION ALL SELECT 2, 'Grep' UNION ALL SELECT 3, 'Glob'
        UNION ALL SELECT 4, 'Bash(git status:*)' UNION ALL SELECT 5, 'Bash(git diff:*)') t
     ORDER BY b.id, t.n;
   -- A tool call Claude asked the user about during a Run.
   CREATE TABLE approval (
     id INTEGER PRIMARY KEY,
     run_id INTEGER NOT NULL REFERENCES run (id) ON DELETE CASCADE,
     tool_name TEXT NOT NULL,
     input TEXT NOT NULL, -- JSON
     pattern TEXT NOT NULL, -- what Approve adds to the Allowlist
     decision TEXT, -- 'approved', 'denied' or 'abandoned' (asked as a Now Nudge cut its turn short); NULL until answered
     requested_at TEXT NOT NULL
   );
   CREATE INDEX approval_by_run ON approval (run_id, id);
   CREATE INDEX approval_pending ON approval (id) WHERE decision IS NULL;`,
  `-- 1 when the Run was stopped and left uncommitted changes, which lock its Work Item until discarded or committed.
   ALTER TABLE run ADD COLUMN dirty INTEGER NOT NULL DEFAULT 0;`,
  `-- The ADO state a Status Bucket sets; NULL for a Prompt Bucket, which keeps its Prompt in prompt.
   ALTER TABLE bucket ADD COLUMN state TEXT;`,
  // Clean Up once kept the Runs of the Work Items it took out of their Pipelines, which then couldn't leave the cache.
  `DELETE FROM run WHERE work_item_id NOT IN (SELECT work_item_id FROM placement)
     AND work_item_id NOT IN (SELECT work_item_id FROM work_item_folder);`,
  `-- Where a Prompt Bucket's Allowlist review is: 'proposing', 'proposed' or 'failed'; NULL once reviewed (existing
   -- Buckets count as reviewed) or while there's no Prompt.
   ALTER TABLE bucket ADD COLUMN review TEXT;
   ALTER TABLE bucket ADD COLUMN proposal TEXT; -- JSON list of the tool patterns Claude proposed
   ALTER TABLE bucket ADD COLUMN review_error TEXT; -- why Claude couldn't propose`,
  `-- A browser that receives Sticky Notifications.
   CREATE TABLE push_subscription (endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL);
   -- A Work Item whose Sticky Notification is on screen, until the user deals with it.
   CREATE TABLE sticky_notification (work_item_id INTEGER PRIMARY KEY REFERENCES work_item (id) ON DELETE CASCADE);`,
  `-- A Prompt Bucket's options: the Claude model and effort its Runs use (NULL for Claude Code's own default), and 1 when
   -- each finished Run's result is posted to the Work Item as an ADO comment.
   ALTER TABLE bucket ADD COLUMN model TEXT;
   ALTER TABLE bucket ADD COLUMN effort TEXT;
   ALTER TABLE bucket ADD COLUMN post_result INTEGER NOT NULL DEFAULT 0;
   -- When the Run's result was posted to ADO, or why it couldn't be.
   ALTER TABLE run ADD COLUMN comment_posted_at TEXT;
   ALTER TABLE run ADD COLUMN comment_error TEXT;
   -- 1 when the last Backlog refresh didn't return this Work Item, which stays only because it's in a Pipeline.
   ALTER TABLE work_item ADD COLUMN out_of_scope INTEGER NOT NULL DEFAULT 0;`,
  `-- JSON list of the Work Item's open Predecessors as of the last Backlog refresh that returned it.
   ALTER TABLE work_item ADD COLUMN predecessors TEXT NOT NULL DEFAULT '[]';`,
  `-- A Backlog Work Item Lined Up for a Pipeline; id orders them, oldest first. Gone once it leaves the Backlog or the
   -- Pipeline is deleted.
   CREATE TABLE lined_up (
     id INTEGER PRIMARY KEY,
     work_item_id INTEGER NOT NULL UNIQUE REFERENCES work_item (id) ON DELETE CASCADE,
     pipeline_id INTEGER NOT NULL REFERENCES pipeline (id) ON DELETE CASCADE
   );`,
  `-- The tokens the Run used: a live tally of Claude's messages, replaced by Claude's own totals when it reports a result.
   -- NULL until the Run starts.
   ALTER TABLE run ADD COLUMN input_tokens INTEGER;
   ALTER TABLE run ADD COLUMN output_tokens INTEGER;
   ALTER TABLE run ADD COLUMN cache_read_tokens INTEGER;
   ALTER TABLE run ADD COLUMN cache_write_tokens INTEGER;`,
  `-- A Run always puts AskUserQuestion and ExitPlanMode to the user; take off what earlier Approvals added.
   DELETE FROM allowlist_entry WHERE pattern IN ('AskUserQuestion', 'ExitPlanMode');`,
  `-- Something a Run asked the user mid-Run with AskUserQuestion. Never an Approval: it never touches the Allowlist.
   CREATE TABLE question (
     id INTEGER PRIMARY KEY,
     run_id INTEGER NOT NULL REFERENCES run (id) ON DELETE CASCADE,
     questions TEXT NOT NULL, -- JSON, as AskUserQuestion asked them
     requested_at TEXT NOT NULL,
     outcome TEXT NOT NULL DEFAULT 'pending', -- 'pending', 'answered', 'skipped' or 'abandoned' (its Run ended first)
     answers TEXT -- JSON map of each question's text to the answer Claude got; NULL until answered
   );
   CREATE INDEX question_by_run ON question (run_id, id);
   CREATE INDEX question_pending ON question (id) WHERE outcome = 'pending';`,
  `-- A Question can also be skipped (outcome 'skipped'), with the note the user left Claude, if any.
   ALTER TABLE question ADD COLUMN note TEXT;`,
  `-- When the user Dismissed a Run that finished in its Pipeline's last Bucket, taking it out of the Inbox.
   ALTER TABLE run ADD COLUMN dismissed_at TEXT;`,
  `-- A Work Item's Tracker, the scope its number is unique in (an ADO organization) and that number; id is now only the
   -- board's own identity. Every existing Work Item came from ADO, with its ADO id as its id, and its organization in its URL
   -- (or, failing that, in Settings).
   ALTER TABLE work_item ADD COLUMN tracker TEXT NOT NULL DEFAULT 'ado';
   ALTER TABLE work_item ADD COLUMN scope TEXT NOT NULL DEFAULT '' COLLATE NOCASE; -- ADO organizations are case-insensitive
   ALTER TABLE work_item ADD COLUMN number INTEGER NOT NULL DEFAULT 0;
   UPDATE work_item SET number = id,
     scope = CASE WHEN url LIKE 'https://dev.azure.com/%/%'
       THEN substr(url, length('https://dev.azure.com/') + 1, instr(substr(url, length('https://dev.azure.com/') + 1), '/') - 1)
       ELSE COALESCE((SELECT json_extract(value, '$.organization') FROM setting WHERE key = 'ado'), '') END;
   CREATE UNIQUE INDEX work_item_by_identity ON work_item (tracker, scope, number);
   -- The Tracker a Repo Binding's repo is in.
   ALTER TABLE repo_binding ADD COLUMN tracker TEXT NOT NULL DEFAULT 'ado';`,
  `-- A Run belongs either to a Work Item, in a Bucket, or to a pull request, as a Review.
   CREATE TABLE run_new (
     id INTEGER PRIMARY KEY,
     work_item_id INTEGER REFERENCES work_item (id),
     pull_request_id INTEGER, -- the Azure DevOps pull request ID, unique in its organization
     bucket_id INTEGER REFERENCES bucket (id) ON DELETE SET NULL, -- NULL for a Review
     pipeline_name TEXT NOT NULL,
     bucket_name TEXT NOT NULL,
     prompt TEXT NOT NULL,
     status TEXT NOT NULL,
     started_at TEXT NOT NULL,
     ended_at TEXT,
     cost_usd REAL,
     summary TEXT,
     session_id TEXT,
     last_line TEXT,
     dirty INTEGER NOT NULL DEFAULT 0,
     comment_posted_at TEXT,
     comment_error TEXT,
     input_tokens INTEGER,
     output_tokens INTEGER,
     cache_read_tokens INTEGER,
     cache_write_tokens INTEGER,
     dismissed_at TEXT,
     CHECK ((work_item_id IS NULL) <> (pull_request_id IS NULL))
   );
   INSERT INTO run_new (id, work_item_id, bucket_id, pipeline_name, bucket_name, prompt, status, started_at, ended_at,
       cost_usd, summary, session_id, last_line, dirty, comment_posted_at, comment_error, input_tokens, output_tokens,
       cache_read_tokens, cache_write_tokens, dismissed_at)
     SELECT id, work_item_id, bucket_id, pipeline_name, bucket_name, prompt, status, started_at, ended_at, cost_usd, summary,
       session_id, last_line, dirty, comment_posted_at, comment_error, input_tokens, output_tokens, cache_read_tokens,
       cache_write_tokens, dismissed_at
     FROM run;
   DROP TABLE run;
   ALTER TABLE run_new RENAME TO run;
   CREATE INDEX run_by_work_item ON run (work_item_id, id);
   CREATE INDEX run_by_pull_request ON run (pull_request_id, id);
   CREATE INDEX run_by_status ON run (status, id);
   -- An Allowlist is a Prompt Bucket's, or, with no Bucket, the one Review Allowlist that every Review shares.
   CREATE TABLE allowlist_entry_new (
     id INTEGER PRIMARY KEY, -- the order entries were added
     bucket_id INTEGER REFERENCES bucket (id) ON DELETE CASCADE, -- NULL for the Review Allowlist
     pattern TEXT NOT NULL,
     UNIQUE (bucket_id, pattern)
   );
   INSERT INTO allowlist_entry_new (id, bucket_id, pattern) SELECT id, bucket_id, pattern FROM allowlist_entry;
   DROP TABLE allowlist_entry;
   ALTER TABLE allowlist_entry_new RENAME TO allowlist_entry;
   -- UNIQUE treats each NULL Bucket as different, so this keeps the Review Allowlist's patterns unique.
   CREATE UNIQUE INDEX review_allowlist_entry ON allowlist_entry (pattern) WHERE bucket_id IS NULL;
   -- The Review Allowlist starts with the read-only baseline (a frozen copy of allowlist.ts's BASELINE).
   INSERT INTO allowlist_entry (pattern) VALUES ('Read'), ('Grep'), ('Glob'), ('Bash(git status:*)'), ('Bash(git diff:*)');
   -- A Sticky Notification is for a Work Item's Run or a pull request's Review.
   CREATE TABLE sticky_notification_new (
     work_item_id INTEGER UNIQUE REFERENCES work_item (id) ON DELETE CASCADE,
     pull_request_id INTEGER UNIQUE,
     CHECK ((work_item_id IS NULL) <> (pull_request_id IS NULL))
   );
   INSERT INTO sticky_notification_new (work_item_id) SELECT work_item_id FROM sticky_notification;
   DROP TABLE sticky_notification;
   ALTER TABLE sticky_notification_new RENAME TO sticky_notification;`,
  `-- A pull request on the Reviews screen, as of the last reload that reached ADO. Gone once it leaves the screen.
   CREATE TABLE pull_request (
     id INTEGER PRIMARY KEY, -- ADO's, unique across the organization
     project TEXT NOT NULL,
     repository TEXT NOT NULL,
     title TEXT NOT NULL,
     author TEXT NOT NULL, -- display name
     source_branch TEXT NOT NULL,
     target_branch TEXT NOT NULL,
     source_commit TEXT NOT NULL,
     url TEXT NOT NULL
   );`,
  `-- A Review reviews one commit of its pull request, and runs only Standards when the pull request links no Work Item.
   ALTER TABLE run ADD COLUMN source_commit TEXT;
   ALTER TABLE run ADD COLUMN standards_only INTEGER NOT NULL DEFAULT 0;
   -- What a Review found: against the spec, or against the Standards. Goes with its Review.
   CREATE TABLE finding (
     id INTEGER PRIMARY KEY,
     run_id INTEGER NOT NULL REFERENCES run (id) ON DELETE CASCADE,
     kind TEXT NOT NULL CHECK (kind IN ('spec', 'standard')),
     title TEXT NOT NULL,
     body TEXT NOT NULL,
     file TEXT,
     line INTEGER,
     rule TEXT
   );
   CREATE INDEX finding_by_run ON finding (run_id);
   -- A Review reads history too (a frozen copy of allowlist.ts's REVIEW_BASELINE, past BASELINE).
   INSERT OR IGNORE INTO allowlist_entry (pattern) VALUES ('Bash(git log:*)');`,
  `-- A pull request that left the Reviews screen stays, off it, until everything made for it is deleted.
   ALTER TABLE pull_request ADD COLUMN on_screen INTEGER NOT NULL DEFAULT 1;`,
  `-- Whether a Work Item is linked to the pull request, as of the last reload, and its Missing Spec Rejection: when it was
   -- sent, whether its vote went through (the comment may not have), and why ADO last refused it.
   ALTER TABLE pull_request ADD COLUMN work_item_linked INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE pull_request ADD COLUMN rejected_at TEXT;
   ALTER TABLE pull_request ADD COLUMN rejection_voted INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE pull_request ADD COLUMN rejection_error TEXT;`,
  `-- The user ticks the Findings to Post and may edit their text first; each records whether it Posted, as which thread.
   ALTER TABLE finding ADD COLUMN ticked INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE finding ADD COLUMN edited_body TEXT;
   ALTER TABLE finding ADD COLUMN posted_at TEXT;
   ALTER TABLE finding ADD COLUMN post_error TEXT; -- why ADO refused the latest Post, cleared once it Posts
   ALTER TABLE finding ADD COLUMN thread_id INTEGER;`,
  `-- When a Work Item was created in its Tracker, as an ISO timestamp: what the Creation Cutoff reads. Null until its
   -- Tracker is next checked.
   ALTER TABLE work_item ADD COLUMN created_at TEXT;`,
  `-- Something the user told a running Work Item Run (ADR-0006). Goes with its Run.
   CREATE TABLE nudge (
     id INTEGER PRIMARY KEY, -- the order they were sent
     run_id INTEGER NOT NULL REFERENCES run (id) ON DELETE CASCADE,
     text TEXT NOT NULL,
     timing TEXT NOT NULL, -- 'next' or 'now'
     state TEXT NOT NULL, -- 'waiting' until the board writes it to Claude, then 'heard'; 'withdrawn' if the user took it back first, 'not_heard' if its Run ended first
     sent_at TEXT NOT NULL,
     after_seq INTEGER -- the seq of the Run's event it was sent after; NULL when sent before any
   );
   CREATE INDEX nudge_by_run ON nudge (run_id, id);`,
  `-- When the user Sent a Review's pull request Back, by Posting from it or by hand; NULL while it's for them to read,
   -- including once the author resolved or replied to a Posted thread since.
   ALTER TABLE run ADD COLUMN sent_back_at TEXT;
   -- When the user Ignored the Finding; NULL unless it's Ignored.
   ALTER TABLE finding ADD COLUMN ignored_at TEXT;
   -- A Posted Finding's thread as the board last read it: its ADO status, and the replies of anyone but the user (JSON).
   ALTER TABLE finding ADD COLUMN thread_status TEXT;
   ALTER TABLE finding ADD COLUMN thread_replies TEXT NOT NULL DEFAULT '[]';
   -- A Review's Check of a Finding Posted from an earlier Review of its pull request. Goes with either.
   CREATE TABLE finding_check (
     run_id INTEGER NOT NULL REFERENCES run (id) ON DELETE CASCADE,
     finding_id INTEGER NOT NULL REFERENCES finding (id) ON DELETE CASCADE,
     verdict TEXT NOT NULL CHECK (verdict IN ('fixed', 'still_there')),
     PRIMARY KEY (run_id, finding_id)
   );`,
  `-- Posting from a Review Sends its pull request Back, but Reviews Posted from before Send Back existed never were: they
   -- are Sent Back as of their latest Post, unless a newer Review has taken their place.
   UPDATE run SET sent_back_at = (SELECT MAX(posted_at) FROM finding WHERE run_id = run.id)
   WHERE pull_request_id IS NOT NULL AND status = 'finished' AND sent_back_at IS NULL
     AND id = (SELECT MAX(id) FROM run latest WHERE latest.pull_request_id = run.pull_request_id)
     AND EXISTS (SELECT 1 FROM finding WHERE run_id = run.id AND posted_at IS NOT NULL);`,
  `-- When commits were last pushed to the pull request, as an ISO timestamp: its Last Push. NULL until ADO is next asked,
   -- and asked again whenever its source commit changes.
   ALTER TABLE pull_request ADD COLUMN last_pushed_at TEXT;`,
  `-- Every Work Item the board has seen, by its identity in its Tracker. Apart from work_item, whose Backlog rows a refresh
   -- deletes once the Tracker stops returning them: one that returns must not count as new. What's here already was seen.
   CREATE TABLE seen_work_item (
     tracker TEXT NOT NULL,
     scope TEXT NOT NULL COLLATE NOCASE,
     number INTEGER NOT NULL,
     PRIMARY KEY (tracker, scope, number)
   );
   INSERT INTO seen_work_item (tracker, scope, number) SELECT tracker, scope, number FROM work_item;
   -- A Tracker that has had its first successful check since Arrivals began; that check only records what it sees.
   CREATE TABLE arrival_baseline (tracker TEXT PRIMARY KEY);
   -- A pending Arrival. Goes with its Work Item.
   CREATE TABLE arrival (work_item_id INTEGER PRIMARY KEY REFERENCES work_item (id) ON DELETE CASCADE);`,
  `-- A project or repository added to Settings that hasn't had a successful check since; that check only records what it
   -- sees. What's in Settings now is waiting only if its Tracker hasn't had its first check.
   CREATE TABLE project_awaiting_first_check (
     tracker TEXT NOT NULL,
     scope TEXT NOT NULL COLLATE NOCASE,
     project TEXT NOT NULL COLLATE NOCASE,
     PRIMARY KEY (tracker, scope, project)
   );
   INSERT OR IGNORE INTO project_awaiting_first_check (tracker, scope, project)
     SELECT 'ado', json_extract(s.value, '$.organization'), p.value FROM setting s, json_each(s.value, '$.projects') p
     WHERE s.key = 'ado' AND NOT EXISTS (SELECT 1 FROM arrival_baseline WHERE tracker = 'ado');
   INSERT OR IGNORE INTO project_awaiting_first_check (tracker, scope, project)
     SELECT 'github', r.value, r.value FROM setting s, json_each(s.value, '$.repositories') r
     WHERE s.key = 'ado' AND NOT EXISTS (SELECT 1 FROM arrival_baseline WHERE tracker = 'github');
   DROP TABLE arrival_baseline;`,
  `-- The Pipeline a project's Work Items were last Lined Up for. Goes with the Pipeline.
   CREATE TABLE last_line_up (
     tracker TEXT NOT NULL,
     project TEXT NOT NULL COLLATE NOCASE,
     pipeline_id INTEGER NOT NULL REFERENCES pipeline (id) ON DELETE CASCADE,
     PRIMARY KEY (tracker, project)
   );`,
  `-- When the user Raised a Bug from the Finding, and the Bug ADO made; NULL unless it's Raised.
   ALTER TABLE finding ADD COLUMN raised_at TEXT;
   ALTER TABLE finding ADD COLUMN bug_id INTEGER;
   ALTER TABLE finding ADD COLUMN bug_url TEXT;`,
  `-- An Allowlist is a Prompt Bucket's, or a shared one named by shared_allowlist ('review' for the one every Review
   -- shares), never both. What had no Bucket was the Review Allowlist.
   CREATE TABLE allowlist_entry_new (
     id INTEGER PRIMARY KEY, -- the order entries were added
     bucket_id INTEGER REFERENCES bucket (id) ON DELETE CASCADE,
     shared_allowlist TEXT,
     pattern TEXT NOT NULL,
     UNIQUE (bucket_id, pattern),
     UNIQUE (shared_allowlist, pattern),
     CHECK ((bucket_id IS NULL) <> (shared_allowlist IS NULL))
   );
   INSERT INTO allowlist_entry_new (id, bucket_id, shared_allowlist, pattern)
     SELECT id, bucket_id, CASE WHEN bucket_id IS NULL THEN 'review' END, pattern FROM allowlist_entry;
   DROP TABLE allowlist_entry;
   ALTER TABLE allowlist_entry_new RENAME TO allowlist_entry;`,
  `-- A Run can also belong to a Repo Binding, as an Assessment, whose source_commit is the commit it judged.
   CREATE TABLE run_new (
     id INTEGER PRIMARY KEY,
     work_item_id INTEGER REFERENCES work_item (id),
     pull_request_id INTEGER, -- the Azure DevOps pull request ID, unique in its organization
     repo_binding_id INTEGER REFERENCES repo_binding (id) ON DELETE CASCADE,
     bucket_id INTEGER REFERENCES bucket (id) ON DELETE SET NULL, -- NULL for a Review or an Assessment
     pipeline_name TEXT NOT NULL,
     bucket_name TEXT NOT NULL,
     prompt TEXT NOT NULL,
     status TEXT NOT NULL,
     started_at TEXT NOT NULL,
     ended_at TEXT,
     cost_usd REAL,
     summary TEXT,
     session_id TEXT,
     last_line TEXT,
     dirty INTEGER NOT NULL DEFAULT 0,
     comment_posted_at TEXT,
     comment_error TEXT,
     input_tokens INTEGER,
     output_tokens INTEGER,
     cache_read_tokens INTEGER,
     cache_write_tokens INTEGER,
     dismissed_at TEXT,
     source_commit TEXT,
     standards_only INTEGER NOT NULL DEFAULT 0,
     sent_back_at TEXT,
     CHECK ((work_item_id IS NOT NULL) + (pull_request_id IS NOT NULL) + (repo_binding_id IS NOT NULL) = 1)
   );
   INSERT INTO run_new (id, work_item_id, pull_request_id, bucket_id, pipeline_name, bucket_name, prompt, status, started_at,
       ended_at, cost_usd, summary, session_id, last_line, dirty, comment_posted_at, comment_error, input_tokens,
       output_tokens, cache_read_tokens, cache_write_tokens, dismissed_at, source_commit, standards_only, sent_back_at)
     SELECT id, work_item_id, pull_request_id, bucket_id, pipeline_name, bucket_name, prompt, status, started_at, ended_at,
       cost_usd, summary, session_id, last_line, dirty, comment_posted_at, comment_error, input_tokens, output_tokens,
       cache_read_tokens, cache_write_tokens, dismissed_at, source_commit, standards_only, sent_back_at
     FROM run;
   DROP TABLE run;
   ALTER TABLE run_new RENAME TO run;
   CREATE INDEX run_by_work_item ON run (work_item_id, id);
   CREATE INDEX run_by_pull_request ON run (pull_request_id, id);
   CREATE INDEX run_by_repo_binding ON run (repo_binding_id, id);
   CREATE INDEX run_by_status ON run (status, id);
   -- A Sticky Notification can also be for a Repo Binding's Assessment.
   CREATE TABLE sticky_notification_new (
     work_item_id INTEGER UNIQUE REFERENCES work_item (id) ON DELETE CASCADE,
     pull_request_id INTEGER UNIQUE,
     repo_binding_id INTEGER UNIQUE REFERENCES repo_binding (id) ON DELETE CASCADE,
     CHECK ((work_item_id IS NOT NULL) + (pull_request_id IS NOT NULL) + (repo_binding_id IS NOT NULL) = 1)
   );
   INSERT INTO sticky_notification_new (work_item_id, pull_request_id) SELECT work_item_id, pull_request_id FROM sticky_notification;
   DROP TABLE sticky_notification;
   ALTER TABLE sticky_notification_new RENAME TO sticky_notification;
   -- The Assessment Allowlist, which every Assessment shares, starts as the Review Allowlist did (a frozen copy of
   -- allowlist.ts's REVIEW_BASELINE).
   INSERT INTO allowlist_entry (shared_allowlist, pattern) VALUES ('assessment', 'Read'), ('assessment', 'Grep'), ('assessment', 'Glob'),
     ('assessment', 'Bash(git status:*)'), ('assessment', 'Bash(git diff:*)'), ('assessment', 'Bash(git log:*)');`,
  `-- What a finished Assessment returned, kept apart from Reviews' Findings: its Stack, one row per component, whose lists
   -- are JSON; each Risk, with why it was Not assessed (NULL when it was assessed); and its Findings under each Risk.
   CREATE TABLE assessment_component (
     run_id INTEGER NOT NULL REFERENCES run (id) ON DELETE CASCADE,
     position INTEGER NOT NULL,
     path TEXT NOT NULL,
     languages TEXT NOT NULL,
     frameworks TEXT NOT NULL,
     package_managers TEXT NOT NULL,
     build_tooling TEXT NOT NULL,
     infrastructure TEXT NOT NULL,
     PRIMARY KEY (run_id, position)
   );
   CREATE TABLE assessment_risk (
     run_id INTEGER NOT NULL REFERENCES run (id) ON DELETE CASCADE,
     risk TEXT NOT NULL,
     not_assessed TEXT,
     PRIMARY KEY (run_id, risk)
   );
   CREATE TABLE assessment_finding (
     id INTEGER PRIMARY KEY,
     run_id INTEGER NOT NULL REFERENCES run (id) ON DELETE CASCADE,
     risk TEXT NOT NULL,
     title TEXT NOT NULL,
     body TEXT NOT NULL,
     fix TEXT NOT NULL,
     severity TEXT NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low')),
     cwe TEXT,
     file TEXT,
     line INTEGER,
     cve TEXT,
     cvss REAL
   );
   CREATE INDEX assessment_finding_by_run ON assessment_finding (run_id);`,
  `-- An Ignored Assessment Finding belongs to its Repo Binding, not its Run: any of the binding's Assessment Findings with
   -- the same Risk, title and file is Ignored, and later Assessments are told it, with its short description.
   CREATE TABLE assessment_ignore (
     id INTEGER PRIMARY KEY,
     repo_binding_id INTEGER NOT NULL REFERENCES repo_binding (id) ON DELETE CASCADE,
     risk TEXT NOT NULL,
     title TEXT NOT NULL,
     file TEXT,
     description TEXT NOT NULL,
     ignored_at TEXT NOT NULL
   );
   CREATE UNIQUE INDEX assessment_ignore_by_finding ON assessment_ignore (repo_binding_id, risk, title, COALESCE(file, ''));`,
  `-- A Bug Raised in ADO from an Assessment Finding belongs to its Repo Binding: the Finding holds it, and so does any Finding
   -- of a later Assessment that Claude says is the same one. Its Bug stays when no Finding holds it any more.
   CREATE TABLE assessment_raise (
     id INTEGER PRIMARY KEY,
     repo_binding_id INTEGER NOT NULL REFERENCES repo_binding (id) ON DELETE CASCADE,
     risk TEXT NOT NULL,
     title TEXT NOT NULL,
     file TEXT,
     description TEXT NOT NULL,
     bug_id INTEGER NOT NULL,
     bug_url TEXT NOT NULL,
     raised_at TEXT NOT NULL
   );
   ALTER TABLE assessment_finding ADD COLUMN raise_id INTEGER REFERENCES assessment_raise (id) ON DELETE SET NULL;
   -- Where the last Bug Raised from an Assessment Finding went in each ADO project, for the next: its parent, area and
   -- sprint, null for none.
   CREATE TABLE assessment_bug_choice (
     organization TEXT NOT NULL COLLATE NOCASE,
     project TEXT NOT NULL COLLATE NOCASE,
     parent INTEGER,
     area TEXT NOT NULL,
     sprint TEXT,
     PRIMARY KEY (organization, project)
   );`,
  `-- When Sending Back Passed Over the Finding, left unticked and neither Posted, Ignored nor Raised; NULL otherwise.
   ALTER TABLE finding ADD COLUMN passed_over_at TEXT;
   -- 1 once the user Sent the Review's pull request Back, which sent_back_at forgets when the author replies: a later
   -- Review's Late Findings are those on lines unchanged since the latest Review Sent Back. A Review that a Finding was
   -- Posted from was Sent Back too, by Posting it; one Sent Back by hand that the author has since answered can't be told.
   ALTER TABLE run ADD COLUMN was_sent_back INTEGER NOT NULL DEFAULT 0;
   UPDATE run SET was_sent_back = 1
   WHERE pull_request_id IS NOT NULL
     AND (sent_back_at IS NOT NULL OR EXISTS (SELECT 1 FROM finding WHERE run_id = run.id AND posted_at IS NOT NULL));
   UPDATE finding SET passed_over_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
   WHERE ticked = 0 AND posted_at IS NULL AND ignored_at IS NULL AND raised_at IS NULL
     AND run_id IN (SELECT id FROM run WHERE was_sent_back = 1);
   -- 1 when the Standard Finding is on a line unchanged since the commit of the latest Review Sent Back.
   ALTER TABLE finding ADD COLUMN late INTEGER NOT NULL DEFAULT 0;`,
  `-- The Review or Assessment whose Claude conversation this Run Resumes; NULL for one that starts afresh.
   ALTER TABLE run ADD COLUMN resumes_run_id INTEGER REFERENCES run (id) ON DELETE SET NULL;
   -- So deleting a Run needn't scan every Run for one that Resumes it.
   CREATE INDEX run_by_resumes ON run (resumes_run_id) WHERE resumes_run_id IS NOT NULL;
   -- 1 when the board Resumed it on its own, which puts it ahead of the queue.
   ALTER TABLE run ADD COLUMN resumed_automatically INTEGER NOT NULL DEFAULT 0;`,
  `-- 1 for a Draft Standards Run of its pull request, which is never one of its Reviews.
   ALTER TABLE run ADD COLUMN drafts_standards INTEGER NOT NULL DEFAULT 0;
   -- The Standards Draft a Draft Standards Run made; a pull request's latest is the one of its newest such Run.
   CREATE TABLE standards_draft (
     run_id INTEGER PRIMARY KEY REFERENCES run (id) ON DELETE CASCADE,
     -- Where the file is in the repository, and its text on the target branch when drafted ('' when there was none).
     path TEXT NOT NULL,
     base TEXT NOT NULL,
     drafted TEXT NOT NULL,
     -- JSON: [{text, section, findings: [id]}] and [{finding, reason, why}].
     rules TEXT NOT NULL,
     left_out TEXT NOT NULL,
     -- JSON: the eligible Standard Findings it was made from, as [{id, body}], to tell when it's out of date.
     made_from TEXT NOT NULL
   );`,
];

export function openDatabase(path: string): Database {
  const db = new Database(path, { create: true, strict: true });
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  const { user_version } = db.query("PRAGMA user_version").get() as { user_version: number };
  for (let v = user_version; v < MIGRATIONS.length; v++) {
    const migration = MIGRATIONS[v]!;
    // A migration that rebuilds a table runs with foreign keys off, or dropping the old table would delete the rows that
    // reference it. They can't be turned off inside a transaction, so it checks it broke none before it commits.
    const rebuilds = /\bDROP TABLE\b/.test(migration);
    if (rebuilds) db.exec("PRAGMA foreign_keys = OFF");
    try {
      db.transaction(() => {
        const broken = rebuilds ? brokenForeignKeys(db) : 0;
        db.exec(migration);
        if (rebuilds && brokenForeignKeys(db) > broken) throw new Error(`Migration ${v + 1} broke a foreign key.`);
        db.exec(`PRAGMA user_version = ${v + 1}`);
      })();
    } finally {
      if (rebuilds) db.exec("PRAGMA foreign_keys = ON");
    }
  }
  return db;
}

/** How many rows reference a row that isn't there. */
const brokenForeignKeys = (db: Database) => db.query("PRAGMA foreign_key_check").all().length;
