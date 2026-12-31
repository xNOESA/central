# Central

A calm control room for agentic development. Central gives one place to see
every Claude Code session across all your accounts, start and steer them in
built-in terminals, and configure what they know: context files, MCP servers
and project plans.

It is a visual layer over [claude-sessions](../claude-sessions) (`cs`): every
session action goes through `cs`, so its guards (session locks, allowed
accounts, organization checks) still apply, and the `cs` dashboard and Central
always agree.

![Central's Today view: what the agents are doing, sessions waiting for you, usage on every account, recent projects and notes](docs/images/today.jpg)

## Run it

New here? [docs/SETUP.md](docs/SETUP.md) walks through everything from a new
Mac: prerequisites, installing `cs`, signing accounts in, Central itself, and
the optional sandbox and multi-machine setups.

```bash
npm install
bin/central            # starts the server in the background and opens Central
```

Or open **Central.app** (in `~/Applications`, built with `npm run app`). The app
is a native window around the same server.

The server keeps running when you close the window, so terminals and the Claude
sessions in them carry on. `central stop` (or Settings › Stop server) ends them;
sessions can be resumed later.

| Command | What it does |
| --- | --- |
| `central` | Start if needed, then open the app (or the browser if the app isn't installed) |
| `central --browser` | Open in the default browser |
| `central start` / `stop` / `restart` / `status` | Manage the background server |
| `central url` | Print the sign-in link |
| `central logs` | Show the server log |

Requirements: macOS, Node 22.18+, and `cs` 0.5.0 or newer (`make install` in
claude-sessions). Central checks `cs version` when it starts and whenever the
binary changes, and shows a banner on every view while `cs` is missing or too
old. The GitHub CLI is optional and used for pull requests.

## What's inside

- **Today**: one sentence on what your agents are doing, who's waiting for
  you, usage on every account, recent projects, saved workflows and a notes
  scratchpad. The horizon follows the time of day.
- **Sessions**: live sessions from `cs`, with state, account, model, context,
  tasks and cost (subagents included), plus your whole Claude Code history. Read the latest of any
  conversation, see **what's in its context** (setup, tool output, Claude's
  replies and thinking, edits, messages: setup and Claude's output measured
  from usage, the rest split by size so the parts add up; the largest items;
  and when to compact or clear), resume it under any account, or move a running session to
  another account (including the cross-organization choice: compact first or
  switch as is).

  ![A session's detail: its state, account and model, and what fills its context, by kind](docs/images/session-detail.jpg)
- **Terminals**: real terminals (node-pty + xterm.js) with tabs, one, two or
  four panes, and a drawer you can pull up anywhere with ⌘J or ⌘\`. In the
  grid, any pane can fill the whole area for a while (its ⤢ button, a
  double-click on its header, or ⌘⇧↵) and go back; the other panes keep their
  size underneath, so their sessions don't redraw. They stay
  alive across reloads. Sessions started from Central run here, and the pane
  header shows the session's account usage (5 hours, week and Fable) and can move it
  to another account. Links in terminals, including the hyperlinks Claude Code
  prints, open in your default browser (http and https only). The branch
  button in a pane header opens a **Git panel** beside that terminal: the
  branch, what has changed, recent commits, and pull requests and CI runs
  from GitHub.
- **Markdown viewer**: click a `.md` path in a terminal (the plans, handoffs
  and notes Claude writes), or pick one from the 📄 button in a pane header
  (recently changed Markdown in that project, plus plan-mode plans), to read
  it rendered beside the terminals, or float it in a window you can drag and
  resize over any view. It follows the file as Claude edits it, opens
  relative links to other Markdown files as tabs, shows local images (never
  remote ones), and can show the source, copy the path, open it in its default
  app or show it in Finder. Read-only; any `.md` under your home folder.

  ![A terminal with its Git panel open, and a README rendered in the Markdown viewer beside it](docs/images/terminals-git.jpg)
- **Projects**: every repo in your project folders, with git state, plan
  progress (the same discovery `cs` uses), sessions, commits, changed files and
  pull requests. Each project has a kanban board whose cards can start an agent
  with one click (with a status file, described below, the board shows the
  project's work items in a column for each status, and moving a card starts
  an agent that changes the status in the project's items file), a toggleable plan checklist, and its `cs` settings.
  The **Overview** shows who is on what, against the plan. Each plan a session
  is working from (the files in `docs/superpowers/plans`, in the main checkout
  and every worktree) lists its tasks as done (every step ticked), looks done
  (git shows the files it makes, or a commit names it), in progress, partly
  there or not started, with the sessions on each task beneath it: their
  state, branch, the file they last changed and what they were last asked.
  Sessions that follow no plan are grouped by the ticket their branch or
  claims name, else by branch; plans nobody is on are collapsed below. A
  session that ended in the last day stays where it was, dimmed.

  None of this is asked of the agents or of a model: it is read from the plan
  files, git and the sessions' transcripts (the plan files a session opened,
  the files it changed, its branch). So a link can be a guess. A guess is
  marked *likely* and shows its reasons on hover or keyboard focus, and the
  ⋯ button on a session pins it to a plan, a task or to no plan. Which *task*
  a session is on rests on which files it changed, and is exact only when
  commits say so: one button adds a line to the project's CLAUDE.md asking
  agents to end each commit message with `Plan: <file> Task <n>`. What it
  cannot see: a task that only modifies files has nothing to show it is done
  until a commit names it, and a session's subagents are listed only once its
  turn has ended. `node scripts/workmap-print.mjs <project folder>` prints the
  same map as text.

  A spec is a plan too. A `.md` file in `specs/` with a numbered "Acceptance
  criteria" section is read as one, each criterion a task, under the id in
  its title (`ABC-001 Sign-in`) and with what its `Status:` line says. This
  is requirements traceability read from what is already written: a criterion
  *looks done* when a test on the default branch names it ("ABC-001 criterion
  4" in a comment), is *partly there* when only code, a commit message or a
  test on a session's branch does, and is *done* when written as a ticked
  task-list item. A session is on a spec when its branch (`abc-001-sign-in`),
  its commits or its newest claim name the id, and on the criterion its claim
  or its last commit names. That a test names a criterion says one was
  written, not that it passes. `planFolders` in `~/.central-cmd/settings.json`
  lists the folders read (`docs/superpowers/plans` and `specs` unless set).

  A project can say what its status is made of. With a `.central/status.json`
  in the repository, the Overview starts with the project's own percentages,
  then its work items by group with the sessions on each; an item opens onto
  the decisions waiting on it and its spec's criteria. The file names a JSON
  list of items and says which fields to read, what each status is worth,
  and which percentages to show:

  ```json
  {
    "title": "Delivery",
    "items": { "file": "plan/rows.json", "group": "phase", "weight": "size", "when": "weeks", "unit": "plan-weeks" },
    "statuses": { "Not started": 0, "In build": 0.5, "Built": 0.8, "Done": 1 },
    "metrics": [
      { "title": "Overall" },
      { "title": "Demo", "where": { "milestones": "Demo" }, "by": "count" },
      { "title": "Calendar", "start": "2026-01-05", "end": "2026-06-26" }
    ],
    "decisions": { "file": "plan/decisions.json", "open": ["Open", "Waiting"] }
  }
  ```

  An item needs an `id`, a `title` and a `status` (other field names can be
  given). The items can also be a table in a Markdown file the project
  already keeps. A metric counts the items its `where` picks, by weight or by
  count, or is the share of days gone between two dates. A decision is
  shown on the items its title or `blocks` text names. A session is on the
  item whose spec or plan it is on (the item's id, or its `ref` field), else
  on the item its branch names. Central reads the default branch's copy of
  each file, and the working tree's until it is committed there; it never
  writes them. [docs/project-status.md](docs/project-status.md) is the
  full format, and `node scripts/status-check.mjs <project folder>` checks a
  project against it. With a status file, the plan documents and criteria below
  move under one closed heading.

  A status file can also name the status an item moves to by itself once
  all its spec's criteria are done or look done (`"advance"`); the card
  moves, the percentages follow, and the project's file stays as it is until
  an agent is asked to record it.

  The Timeline tab draws the phases' weeks along one axis, each week filled
  as far as it has got and marked with the sessions on it; a week opens onto
  its tasks, specs, sessions and the decisions needed by it. When the status
  file gives the plan's calendar (`"timeline"`: the day week 1 starts, and
  the milestones), the axis has dates, today is marked, and the page says
  how far the work is ahead of the calendar or behind it.

  Where the project's plan documents lay the work out by week, the Overview
  shows that: each phase (a Markdown file with a "Week by week" table of
  week, work and "done when") with its weeks, and under a week the numbered
  tasks of its brief (`week-<n>.md` beside the plan, under a "Tasks"
  heading), the specs the week names with their criteria counts, and the
  sessions on them. These are read from the default branch. A brief's task
  *looks done* when the branch it names ("Branch `abc-001-sign-in`") is
  merged or every criterion it names looks done; a session is on the task
  whose branch it is on, else under the week that builds its spec. The week
  marked *now* is the last one with a brief. Each session also shows its last
  commit. A task that names no branch and no criterion has nothing to go on
  and reads as not started, so say it outright: a task with a ticked
  checkbox (`1. [x] …`) is *done*, and so is a week whose row says so in a
  "Status" column ("Done", "Merged", "✅").

  Files that more than one session is changing are flagged at the top, and
  Today lists those overlaps across all projects; that, the claims and the
  notes between sessions come from `cs coord overview` (see "Sessions working
  in the same repository" in the claude-sessions README).

  ![A project's overview: its sessions, recent commits, who is working there now, changed files, pull requests and branches](docs/images/project-detail.jpg)

  (The picture is from before the Overview showed plans.)
- **Context**: every file Claude loads for global or project scope:
  CLAUDE.md files and their `@imports`, rules, memory, agents, commands,
  skills and settings. An always-loaded token budget, an editor with preview,
  and a visual permissions editor. **Suggestions** reviews the global or a
  project's context without calling a model: files too large to load every
  time, broken `@imports`, rules that could be scoped with `paths:`, lines
  repeated across CLAUDE.md files, a MEMORY.md past its 200-line cut-off,
  with index lines grown into the memory itself, or out of step with the
  memory files, memories naming files that are gone (not just on another
  branch),
  skills, agents, commands and MCP servers unused in recent sessions, a
  missing CLAUDE.md or test instructions, and a CLAUDE.local.md git doesn't
  ignore. It also shows what sessions there really start with (from the usage
  on their first reply, with a sparkline of the trend) and how often they
  compact. From the same transcripts it lists **things you keep telling
  Claude** (instructions given in more than one session), each one click from
  a line in CLAUDE.md, and **prompts you keep approving**, each one click from
  an allow rule (in the project's `.claude/settings.local.json`, or your user
  settings for Global; safety checks, commands outside the project and risky
  commands such as rm or git push are never suggested). **Review with Claude**
  opens a new session with all of that, which proposes edits and asks before
  making them.

  ![The Context view for a project: the always-loaded token budget, suggestions, and CLAUDE.md in the editor](docs/images/context-project.jpg)
- **MCP servers**: user, local, project and plugin servers across all
  accounts. A presence grid shows which account has which server. Add, edit,
  copy between accounts, paste JSON, and run health checks. Writes go through
  `claude mcp add-json`, never by editing `.claude.json` directly.
- **Accounts**: every `cs` account with its 5-hour, weekly, per-model and
  extra-usage meters, cost by model, sign in again, add and remove.
- **Background work**: when a session's turn ends but work it started is
  still running (background agents, shell commands, monitors), it shows as
  *Background · 2 agents, 1 shell* instead of idle, with a hollow pulsing dot,
  and counts as active on Today, the sidebar and its project. The session's
  detail lists what is running. The list comes from Claude Code's Stop and
  SubagentStop hooks, so it updates when a turn ends or an agent finishes;
  the session goes idle after the work reports back. Moving such a session to
  another account waits for that work unless you choose not to wait, which
  stops it.
- **Usage at a glance**: the foot of the sidebar shows every account's
  5-hour and weekly usage, and its weekly Fable limit when it has one, on
  every view, amber from 75% and red from 90%.
- **⌘K** opens a command palette for sessions, projects, workflows and actions.
  ⌘1–⌘7 switch views.

## How it works

```
Central.app / browser ──HTTP + one WebSocket──▶ server (Node, 127.0.0.1:7477)
                                                   ├─ cs status --json, cs new/resume/switch, cs account …, cs coord overview
                                                   ├─ ~/.claude-sessions/state (live session state, every 2s)
                                                   ├─ ~/.claude/projects (history, transcripts)
                                                   ├─ claude mcp …, git, gh
                                                   └─ PTYs for terminals
```

- **Live state**: the server reads cs's session files every two seconds and
  runs `cs status --json` every 20 seconds for what cs computes (model costs,
  plan progress, account meters). Account usage is refreshed every five
  minutes, as the `cs` dashboard does. This is optional in Settings.
- **Notifications**: when a session starts waiting for you, Central shows a
  toast and a macOS notification, and badges the Dock icon.
- **Data** lives in `~/.central-cmd`: the access token, settings, boards,
  notes, workflows, a server log, and backups of every file Central edits (in
  `backups/<date>/`).

## Security

Central can open shells, so its server is locked down:

- it listens on 127.0.0.1 only and rejects any other `Host` (DNS rebinding);
- requests that rely on the cookie must come from Central's own origin
  (exactly `http://127.0.0.1:7477`), and changes and WebSockets must say so;
  other local ports don't count, since cookies aren't separated by port;
- everything except page loads needs the token (deny by default, any
  casing or encoding of the path);
- every API call and the WebSocket need a 256-bit token, held in an HttpOnly,
  SameSite=Strict cookie that is set by the sign-in link (`central url`); the
  token is in `~/.central-cmd/token` (mode 0600);
- file editing is limited to `~/.claude`, `~/.claude-sessions/accounts` and
  project folders under your home directory, `.md` and `.json` only, with a
  backup before every write;
- all rendered markdown (transcripts, CLAUDE.md previews) is sanitized with
  DOMPurify;
- launched processes get a clean environment, without the variables of any
  Claude session Central itself was started from; git runs with
  `core.fsmonitor` off, and names passed to CLIs can't look like options.

`node scripts/security-check.mjs` checks all of this against a running server.

## Development

```bash
npm run dev        # API server with restart-on-change + Vite on http://127.0.0.1:5199
npm run typecheck
npm run build      # web app → dist/
npm run app        # build Central.app and install it to ~/Applications
```

Open `central url` with port 5199 to sign in to the dev server; the cookie is
shared with the API server. Note that in dev mode the server restarts when a
server file changes, and that closes open terminals.

`scripts/shot.mjs` takes screenshots of views with your installed Chrome
(`node scripts/shot.mjs <dir> [--dark] [--base URL] /today /sessions …`).

The server is TypeScript run directly by Node (type stripping), so it uses only
erasable syntax and imports with `.ts` extensions. The web app is React 18 +
Vite. Styling is plain CSS with design tokens in `web/src/styles/tokens.css`.

## Known limits

- Terminals live in the server process. Restarting or stopping the server
  closes them (Claude sessions in them end and can be resumed).
- A session running in another terminal app can be watched, read and moved
  between accounts, but not typed into from Central.
- Terminals use the DOM renderer by default. GPU rendering is a switch in
  Settings.
- The transcript format and `get_usage` request are internal to Claude Code,
  as noted in the claude-sessions README.
