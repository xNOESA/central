# Project status: the format Central reads

A project tells Central what its status is made of with three files in its
repository. Central reads them and never writes them. A project that
follows this page gets, on its Overview: its own percentages, its work
items by group with the sessions working on each, and the decisions
waiting on its owner.

Check a project against this page with

    node scripts/status-check.mjs <project folder>

which prints what the Overview would show and every problem found, and
exits 1 when there is one.

## Where the files are

| File | Required | What it is |
| --- | --- | --- |
| `.central/status.json` | yes | Says where the other two are and how to read them |
| the items file | yes | A JSON list of work items, or a Markdown file with a table of them |
| the decisions file | no | A JSON list of things waiting on the owner |

Each file is read from the repository's default branch when it is
committed there, and from the main checkout's working tree otherwise. So a
change counts once it is merged; before a file's first commit to the
default branch, edits show at once. Paths are relative to the repository
and may not leave it.

## The items file

A JSON list of objects, or an object with the list under one key (name the
key in `items.path`). The list's order is the order shown. Each item has:

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | yes, unique | What sessions, branches and decisions name: `EX-001`, `EX-004.A` |
| `title` | yes | One line |
| `status` | yes | One of the statuses the status file gives a worth |
| `group` | no | The heading it is shown under: a phase, a milestone, a team |
| a weight | no | A number: its size in whatever the project plans in |
| a "when" | no | Shown as written: `17–18`, `2026-03-02` |
| a ref | no | The id of the spec or plan it is built from, when that is not its own id |

Other fields are allowed; a metric can pick items by any of them. The
field names above are the defaults for `id`, `title`, `status` and
`group`; the weight, "when" and ref have no default name and are read only
when the status file names them.

### Items in a Markdown table

A project that already keeps its items as a table in a document can point
at that instead: give the `.md` file as `items.file` and, in `items.table`,
words from the heading the table is under (without it, the file's first
table is read). Each row is an item and each column a field, named as the
heading row writes it; case does not matter, so a column "Id" is the
`id`. A column with another name is given as usual: `"title": "Feature"`.

## The status file

```json
{
  "title": "Delivery",
  "items": {
    "file": "plan/rows.json",
    "group": "phase",
    "weight": "size",
    "when": "weeks",
    "ref": "spec",
    "unit": "plan-weeks"
  },
  "statuses": { "Not started": 0, "In build": 0.5, "Built": 0.8, "Done": 1 },
  "metrics": [
    { "title": "Overall" },
    { "title": "Phase 1", "where": { "phase": "Phase 1" } },
    { "title": "Demo", "where": { "milestones": "Demo" }, "by": "count" },
    { "title": "Calendar", "start": "2026-01-05", "end": "2026-06-26" }
  ],
  "advance": { "criteria": "Built" },
  "timeline": {
    "start": "2026-01-05",
    "milestones": [{ "title": "Demo", "week": 8 }, { "title": "Launch", "date": "2026-06-26" }]
  },
  "decisions": { "file": "plan/decisions.json", "open": ["Open", "Waiting"] }
}
```

- **`items`**: `file` is required. `id`, `title`, `group`, `status`,
  `weight`, `when` and `ref` name the fields to read (a dotted name reads
  inside an object); `unit` is what a weight counts. `groups` names the
  groups and sets their order, as a list of pairs:
  `[["1", "Phase 1"], ["2", "Phase 2"]]`; groups it leaves out follow.
  `table` is for a Markdown items file, above.
- **`statuses`**: what each status is worth, from 0 (nothing) to 1
  (finished). Case does not matter. A status that runs on after a listed
  one ("Approved 2026-01-05") is worth what that one is. A status with no
  worth counts as 0 and is reported as a problem. Without `statuses`,
  Done, Complete, Finished, Merged, Shipped, Closed and Resolved are worth
  1 and everything else 0.
- **`metrics`**: the percentages shown, in order. Each is one of:
  - *items*: the worth of the items `where` picks (all of them without
    it), as a share of their total. `where` gives a field and the value,
    or list of values, it must have; a field that holds a list matches
    when it contains the value. `by` is `"weight"` or `"count"`; without
    it, weight when `items.weight` is given.
  - *criteria*: with `"by": "criteria"` (or `"tasks"`), over the items
    `where` picks that have a spec or plan file: how many of those files'
    acceptance criteria or tasks are done or look done, as the README
    describes. This one is worked out from the repository, not declared.
  - *dates*: with `start` and `end` (ISO dates), the share of days gone.

  Without `metrics` there is one, "Overall". Each group also shows its own
  percentage.
- **`advance`**: `criteria` names one of the `statuses`. An item whose
  spec's acceptance criteria (or plan's tasks) are all done or look done is
  filed under that status, on the board and in the percentages, unless its
  own status is already worth as much. Central does this in what it shows
  and leaves the items file as it is: the item says what the file still
  says, and its card offers to have an agent record the new status. "Looks
  done" is what the repository shows (a criterion has a test on the default
  branch that names it), not a test run, so name a status that claims no
  more than that.
- **`timeline`**: the calendar the plan's numbered weeks run on, for the
  Timeline below. `start` is the day week 1 starts (an ISO date); `days`
  is how long a week, or sprint, is (7 without it). `milestones` are the
  dates that matter, each with a `title` and a `date`, or a `week`, which
  puts it on that week's last day.
- **`decisions`**: `file` is required when the section is there. Fields,
  with their default names: `id`, `title`, `status`, `priority`,
  `neededBy` (`needed_by`), `week` (`needed_by_week`, the number of the
  week it is needed by), `detail` (`next_step`), `kind`. `open` lists
  the statuses that still wait; without it, every status but the finished
  ones above. A decision is shown on an item when the text of its
  `mentions` fields (default: its title and `blocks`) names the item's id
  or ref as a whole word; or, when `item` names a field, on the items
  whose ids that field lists.

## How sessions land on items

Nothing is declared for this; Central works it out, in this order:

1. A session on a spec or plan (see the README for how that is told) is on
   the item whose `id` or ref is that spec's id, or whose `id` is that id
   with a suffix (`EX-004.A`). When several items share it, the first one
   not yet finished.
2. Otherwise, a session in a checkout of its own is on the item its branch
   names: `fix/ex-002-sweep` names `EX-002`.

So for sessions to land well: give each session its own worktree, name the
branch after the item, and keep the item ids the same as the spec ids.

## The timeline

A project's Timeline tab lays its phases along one axis of weeks. A phase
is a plan document with a "Week by week" table (Week, Work, Done when, and
if the project keeps one, Status); a week's brief is `week-<n>.md` beside
it. Each week is a block: filled when it is done (its Status cell says so,
or every task of its brief is ticked or merged), and otherwise filled as
far as its brief's tasks, or the criteria of the specs it names, have got.
A block shows how many sessions are on it, and opens onto its tasks, its
specs, those sessions and the decisions needed by that week.

With `timeline` in the status file the axis has dates, today is marked,
the milestones are drawn, and the page says which week the calendar is in
and which week the work has reached. Decisions waiting sit on the week
their `week` field gives, and stand out once that week has passed. Without
`timeline` the weeks are drawn by number alone; without week-by-week
documents, the calendar, milestones and decisions are.

## The board

The project's Board shows the same items as cards, in a column for each
status: the statuses in the order the status file lists them, then any
other status an item has. A card shows its item's id, title, "when", the
sessions on it and how many decisions wait on it. The hand-made cards stay
under "Your cards".

- **Start** on a card starts an agent on the item, asked to work on a
  branch named after it, so that it lands on the card.
- **Moving a card** to another column does not edit anything itself.
  Central shows what it will ask, and on your say-so starts an agent in
  the project asked to set that item's status in the items file and get the
  change to the default branch by the project's own rules. The card moves
  when the change is merged; until then it says an agent was asked.

So list the statuses in `statuses` in the order work moves through them.

## What the project keeps up

- An item's `status` is changed in the items file, in the same pull
  request as the work or when the work is accepted.
- A decision is added when it arises and its status changed when it is
  answered.
- A status added to the items file is given a worth in the status file.

A line for the project's `CLAUDE.md`, so agents do it:

> When a work item changes state, change its `status` in the items file
> named by `.central/status.json`, in the same pull request. Anything that
> needs the owner goes in the decisions file when it arises, and is marked
> done with its date when it is resolved.
