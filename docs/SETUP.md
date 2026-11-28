# Setting up Central and cs

This guide takes a new Mac from nothing to running Claude Code sessions under
several accounts, with Central as the control room. It takes about half an
hour, most of it installing tools and signing in.

You end up with:

| Piece | What it is | Needed? |
| --- | --- | --- |
| **Claude Code** (`claude`) | Anthropic's CLI agent | Yes |
| **claude-sessions** (`cs`) | Runs sessions under several Claude accounts, moves them between accounts, and lets sessions in one repository see each other's work | Yes |
| **Central** | The visual control room: sessions, terminals, projects, context, MCP servers, accounts | Recommended |
| GitHub CLI (`gh`) | Pull requests in Central's project pages | Optional |
| nono | A sandbox for sessions | Optional |
| Tailscale | Lets sessions on several machines see each other (the cs hub) | Optional |

Central needs macOS. `cs` also runs on Linux.

## 1. Install the prerequisites

### Xcode Command Line Tools

These give you `git`, a compiler, and the Swift toolchain that builds the
Central app.

```bash
xcode-select --install
```

### Homebrew

If `brew --version` doesn't work, install Homebrew from <https://brew.sh>, then
follow the "Next steps" it prints to add `brew` to your shell.

### Go, Node and git

```bash
brew install go node@22 git
```

`node@22` is installed alongside any other Node, so put it first on your
`PATH`, and add Go's install folder too. In `~/.zshrc`:

```bash
export PATH="/opt/homebrew/opt/node@22/bin:$HOME/go/bin:$HOME/.local/bin:$PATH"
```

Open a new terminal and check:

```bash
go version      # 1.22 or newer
node -v         # v22.18 or newer
```

### Claude Code

```bash
curl -fsSL https://claude.ai/install.sh | bash
claude --version
```

You need a Claude subscription (Pro, Max, Team or Enterprise) for each
account you want to use. API keys and Console accounts are not supported
by `cs`.

### Optional tools

```bash
brew install gh           # pull requests in Central; then: gh auth login
brew install nono         # only if you want sessions sandboxed (step 7)
# Tailscale, only for sessions on several machines (step 8): https://tailscale.com/download
```

## 2. Get the code

Keep both repositories side by side in `~/src`. Central treats every git
repository under `~/src` as a project (you can add other folders in
Central's Settings).

```bash
mkdir -p ~/src && cd ~/src
git clone https://github.com/xNOESA/claude-sessions.git
git clone https://github.com/xNOESA/central.git central-cmd
```

## 3. Install cs

```bash
cd ~/src/claude-sessions
make install          # go install ./cmd/cs, into ~/go/bin
make test             # optional: needs no login or network
cs version
```

If `cs` is not found, `~/go/bin` is missing from your `PATH` (step 1).

## 4. Sign in and add accounts

Your existing `~/.claude` becomes cs's `default` account, so plain `claude`
keeps working and every account shares one history.

1. Sign the default account in, if you haven't used Claude Code yet:

   ```bash
   claude auth login
   ```

2. Add each extra account with a short name of your choice. Each opens a
   browser sign-in; use a different Claude login each time.

   ```bash
   cs account add work
   cs account add personal
   cs account list       # each account, who it is signed in as, and whether the login is current
   ```

3. Check the Claude Code behaviours cs relies on. Do this once now and again
   after upgrading Claude Code. Each script asks you to sign two accounts in
   to scratch folders and spends a few tokens:

   ```bash
   cd ~/src/claude-sessions
   sh proofs/r1-resume.sh
   sh proofs/r2-settings.sh
   sh proofs/r3-identity.sh
   ```

   `docs/acceptance.md` in claude-sessions says what to do if one fails.

## 5. Run a first session with cs

In any project folder:

```bash
cd ~/src/some-project
cs new -a work -n "first task"
```

In another terminal, `cs` shows the live dashboard: every session, its
account, usage and progress. Useful next commands:

```bash
cs resume                    # pick one of this project's sessions to continue
cs switch "first task" personal   # move a running session to another account
cs project set default_account work   # the account this project uses when none is given
```

The claude-sessions README covers everything else, including switching between
organizations and per-project settings.

## 6. Install Central

```bash
cd ~/src/central-cmd
npm install
mkdir -p ~/.local/bin
ln -sf ~/src/central-cmd/bin/central ~/.local/bin/central
central
```

`central` builds the web app the first time, starts the server in the
background on 127.0.0.1:7477, and opens it. If the browser asks you to sign
in, run `central url` and open the link it prints. The link sets a cookie, so
you only need to do this once per browser.

To get a native app in `~/Applications` instead of a browser tab:

```bash
npm run app
```

Things to know:

- The server keeps running when you close the window, so sessions in Central's
  terminals carry on.
- `central stop` and `central restart` end every session running in Central's
  terminals. They can be resumed afterwards, but don't restart while an agent
  is mid-turn.
- After pulling new Central code, run `npm run build && central restart`
  when no session needs the terminals.

## 7. Optional: sandbox sessions with nono

To run Claude inside a sandbox for one project, tell cs how to wrap it. cs
stays outside the sandbox; Claude needs its config folder and the reporter
needs cs's state folder:

```bash
cd ~/src/some-project
cs project set launch "nono run --allow-cwd --profile claude --allow {config_dir} --allow {state_dir} -- {claude}"
```

The profile and flags are an illustration; check nono's own documentation. A
project may ship its own profile, in which case follow that project's
instructions.

## 8. Optional: sessions on several machines

Sessions in the same repository already see each other's work on one machine.
Nothing to set up: they are told about each other when they start, and warned
before editing a file another session is changing. Central shows this on each
project's page under **Working here now**.

To extend that across machines:

1. Install Tailscale on every machine and sign each in to the same tailnet.
2. Install cs on every machine (step 3) and clone the repositories you share.
   Machines recognise a repository by its `origin` remote, whatever its path.
3. On one machine, start the hub and leave it running:

   ```bash
   cs hub serve
   ```

   To start it automatically at login, follow "Sessions on several machines"
   in the claude-sessions README.
4. On each other machine, run the join command the hub printed (also in
   `~/.claude-sessions/state/hub/server.log` on the hub machine):

   ```bash
   cs hub join http://100.x.y.z:7478 <token>
   ```

5. Check with `cs hub status` on any machine. Sessions started or resumed
   from then on share their work.

## Check that everything works

- [ ] `cs account list` shows every account with the right email and a current login.
- [ ] `cs new -a <account> -n test` starts a session, and `cs` shows it with that account.
- [ ] `central` opens Central, and **Today** shows the session and every account's usage.
- [ ] In Central, **Projects** lists your repositories under `~/src`.
- [ ] If you use `gh`: a project's page lists its pull requests.
- [ ] If you joined a hub: `cs hub status` lists every machine.

## Updating

```bash
cd ~/src/claude-sessions && git pull && make install
cd ~/src/central-cmd && git pull && npm install && npm run build   # then central restart when convenient
```

If this machine runs the hub, restart it after updating cs:
`launchctl kickstart -k gui/$(id -u)/com.claude-sessions.hub`.

After upgrading Claude Code, run the proofs in step 4 again.

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| `cs: command not found`, or Central says it can't find `cs` | `~/go/bin` isn't on `PATH`. Add it (step 1), or set `CENTRAL_CS_BIN` to the full path of `cs`. |
| Central's terminals fail with `posix_spawnp failed` | node-pty's helper lost its execute bit. Run `npm install` again in central-cmd. |
| Central says it is locked | The browser has no sign-in cookie. Run `central`, or open the link from `central url`. |
| The server log says port 7477 is in use | Another Central (or another program) has the port. Check `central status`; to run a second copy, set `CENTRAL_PORT`. |
| A session asks you to log in again | Run `cs account login <name>`. If it keeps happening, check `~/.claude-sessions/cs.log` and report it. |
| `cs` refuses to launch: "sets apiKeyHelper" | Remove `apiKeyHelper` from `~/.claude/settings.json`. It overrides every account's login. |
| A project asks you to trust its folder again | Expected once per account. |
| Another machine's sessions don't appear | `cs hub status` on both machines. Sync runs only while a session started by a current `cs` is running, so resume older sessions. |
