// Shapes returned by the Central server (see server/*.ts).

export type SessionState = 'starting' | 'working' | 'background' | 'idle' | 'needs_you' | 'ended' | 'unmanaged' | 'unknown'

/** Work a session left running when its turn ended (cs 0.4.0+). */
export interface BackgroundTask {
  type: string // shell, subagent, monitor, workflow, …
  description: string
  detail: string // the command, agent type or workflow name
}

/** Which tool a session runs and an account signs in to. */
export type Agent = 'claude' | 'codex'

/** The last message a person sent in a session. */
export interface LastPrompt {
  text: string
  at: string | null
}

export interface Session {
  id: string
  agent: Agent
  name: string
  project: string
  projectRoot: string
  cwd: string
  state: SessionState
  stateLabel: string
  profile: string
  account: string
  org: string
  model: string
  managed: boolean
  running: boolean
  wrapperPid: number
  startedAt: string | null
  updatedAt: string | null
  contextPct: number | null
  costUSD: number | null
  tasks: { done: number; total: number; current: string; known: boolean }
  background: BackgroundTask[] // only meaningful while state is 'background'
  models: string
  fiveHour: string
  week: string
  fiveHourLevel: number
  weekLevel: number
  plan: string
  notAllowed: boolean
  transcriptPath: string
  lastPrompt: LastPrompt | null
  terminalId?: string
}

export interface UsageBar {
  label: string
  pct: number
  level: number
  detail: string
}

export interface Account {
  name: string
  kind: Agent
  label: string
  email: string
  org: string
  plan: string
  seen: string
  fiveHour: string
  week: string
  resets: string
  level: number
  active: number
  note: string
  bars: UsageBar[]
  byModel: { label: string; text: string }[]
  signedIn: boolean | null
  configDir: string
  addedAt: string | null
}

/** Whether GitHub accepts the saved gh sign-in (server/github-auth.ts). */
export interface GitHubAuth {
  state: 'ok' | 'error' | 'unknown' | 'missing'
  login: string
  detail: string
  checkedAt: number | null
}

export interface Status {
  sessions: Session[]
  accounts: Account[]
  csFound: boolean
  csVersion: string
  csMin: string
  csProblem: string | null
  github?: GitHubAuth
  computedAt: number | null
  usageAt: number | null
  refreshing: boolean
  error: string | null
}

export interface TermInfo {
  id: string
  title: string
  cwd: string
  kind: 'shell' | 'session' | 'command'
  pid: number
  createdAt: number
  sessionId?: string
  command: string
  exited?: { code: number; at: number }
  cols: number
  rows: number
}

export interface HistoryItem {
  id: string
  title: string
  firstPrompt: string
  cwd: string
  gitBranch: string
  path: string
  size: number
  modifiedAt: number
}

export interface Message {
  role: 'user' | 'assistant' | 'tool'
  text: string
  at: string | null
}

export interface Workflow {
  id: string
  name: string
  command: string
  cwd: string
  icon: string
}

export interface Settings {
  desktopNotifications: boolean
  refreshUsage: boolean
  workspaceRoots: string[]
  hiddenProjects: string[]
  defaultClaudeArgs: string
  defaultAccount: string
  theme: 'system' | 'light' | 'dark'
}
