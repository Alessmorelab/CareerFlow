export type TaskStage =
  | 'preflight'
  | 'collecting'
  | 'scoring'
  | 'greeting'
  | 'delivering'
  | 'monitoring'
  | 'idle'

export type MessageSender = 'hr' | 'me' | 'ai' | 'system'

export type HistoryCategory = 'all' | 'pending_reply' | 'resume_request' | 'follow_up' | 'replied'

export interface FunnelData {
  [key: string]: number
}

export interface ActivityData {
  day: string
  action: string
  cnt: number
}

export interface TopCompany {
  company: string
  avg_score: number
  job_count: number
}

export interface AiConfigDraft {
  service?: string
  provider?: string
  base_url?: string
  model?: string
  api_key?: string
  auth_token?: string
  api_key_masked?: string
  auth_token_masked?: string
  clear_credentials?: boolean
  trust_env?: boolean
  thinking?: string
  thinking_budget?: number
  timeout_seconds?: number
  scoring_concurrency?: number
  scoring_second_review?: boolean
  greeting_style_suggestions?: boolean
  [key: string]: unknown
}

export interface FetchAiModelsResponse {
  models?: unknown
  error?: string
  detail?: string
  message?: string
}

export interface Job {
  id: string
  employment_type?: string
  employment_review?: string
  source_platform?: 'boss' | 'zhilian' | '51job' | 'liepin' | 'shixiseng' | string
  source_job_id?: string | null
  source_keyword?: string | null
  source_city_code?: string | null
  title: string
  company: string
  salary: string
  salary_min_k?: number | null
  salary_max_k?: number | null
  city: string
  experience: string
  education?: string
  recruitment_type?: 'internship' | 'campus' | 'experienced' | 'unknown' | string
  jd: string
  score: number
  score_reason: string
  greeting: string
  greeting_original?: string | null
  greeting_optimized?: string | null
  greeting_style_issues?: string[]
  greeting_selection?:
    | 'legacy'
    | 'generated'
    | 'pending'
    | 'auto_optimized'
    | 'original'
    | 'optimized'
    | 'edited'
    | string
  greeting_activity?: 'generating' | 'sending' | 'editing' | null
  greeting_reviewed_at?: string | null
  status: string
  hr_name: string
  hr_title: string
  hr_active: string
  hr_active_days?: number | null
  company_size: string
  company_industry: string
  url: string
  created_at: string
  updated_at?: string
  deleted_at?: string | null
  deleted_reason?: string | null
  resume_path?: string
  last_error?: string
  outsourcing_level?: 'clean' | 'suspected' | 'confirmed'
  outsourcing_confirmed?: boolean
  outsourcing_matches?: string[] | null
  outsourcing_updated_at?: string | null
}

export interface CollectionPlatformProgress {
  error_records?: Array<{
    kind: 'parse' | 'save'
    reason: string
    title: string
    company: string
    city?: string
    keyword?: string
    page?: number
  }>
  filter_records?: Array<{
    title: string
    company: string
    source_job_id: string
    reason: string
  }>
  status: string
  new: number
  target: number | null
  percent?: number | null
  seen?: number
  duplicate?: number
  filtered?: number
  parse_failed?: number
  save_failed?: number
  keyword?: string
  city?: string
  page?: number
  max_pages?: number
  phase?: string
  reason_code?: string
  message?: string
  city_elapsed_ms?: number
  next_check_ms?: number
  last_window_new?: number | null
  city_new_total?: number
  city_results?: Record<string, { status: string; new_total: number; reason_code?: string }>
}

export interface StructuredTaskProgress {
  /** How a collection ended, one line per platform. */
  summary?: string
  current?: number
  total?: number
  label?: string
  session_id?: string
  session?: {
    id?: string
    phase: string
    round: number
    deadline_at: string
    next_wake_at?: string | null
    reason_code?: string
    manual_pending_reason?: string
    new?: number
  }
  run_id?: string
  outcome?: string
  current_platform?: string
  platform_index?: number
  platform_total?: number
  platforms?: Record<string, CollectionPlatformProgress>
  collected_job_ids?: string[]
  conflict_ids?: string[]
}

export type CollectionProgress = StructuredTaskProgress

export interface WorkbenchTask {
  id: string
  mode: 'full' | 'collect' | 'score' | 'rescore' | 'greet' | 'monitor' | 'deliver'
  label: string
  status: string
  stage?: TaskStage
  logs: string[]
  error?: string | null
  created_at?: string
  updated_at?: string
  deadline_at?: string | null
  stop_reason?: string | null
  stop_requested: boolean
  metrics?: Record<string, number | string>
  progress?: StructuredTaskProgress
}

/** A filtered job whose own score passed before a hard-requirement cap lowered it. */
export interface HeldBackJob extends Job {
  raw_score: number
  score_caps: string[]
  hard_gaps: string[]
}

/** 现在不能发送的原因；`setting` 是能解除它的设置按钮文字，没有则只能等。 */
export interface SendBlock {
  reason: string
  message: string
  opens_at: string | null
  setting: string | null
}

export interface WorkbenchData {
  funnel: FunnelData
  funnel_today: FunnelData
  pending_confirmation: Job[]
  held_back: HeldBackJob[]
  pending_greetings: Job[]
  send_errors: Job[]
  needs_resume: Job[]
  send_quota: {
    daily_limit: number
    sent: number
    remaining: number
    exhausted: boolean
  }
  send_block?: SendBlock | null
  task: WorkbenchTask | null
  active_task?: WorkbenchTask | null
  last_task: WorkbenchTask | null
}

export type ApplicationStatus = 'delivered' | 'checked' | 'undeter' | 'written' | 'notify' | 'reject' | 'employed'

export interface ApplicationProgressItem {
  source_job_id: string
  job_id: string | null
  title: string
  company: string
  city: string
  status: ApplicationStatus
  status_label: string
  detail: string
  applied_at: string | null
  updated_at: string
  unseen: boolean
}

export interface ApplicationProgress {
  platform: string
  items: ApplicationProgressItem[]
  unseen_count: number
  new_messages: number
  unread_messages: number | null
  checked_at: string | null
  error: string | null
}

export interface HealthResponse {
  ok: boolean
  status: string
  app?: string
  version?: string
  active_task?: {
    id: string
    mode: string
    status: string
    stage: TaskStage
  } | null
  safety_lock?: {
    locked: boolean
    reason: string | null
    locked_until: string | null
  } | null
}

export interface HistoryMessage {
  sender: MessageSender
  text: string
  timestamp?: string
  time?: string
  kind?: string
}

export interface HistoryDetailPayload {
  schema: string
  hr_question?: string
  ai_reply?: string
  pending_hr_question?: string
  pending_history_id?: number
  manual_reply?: string
  system_reason?: string
  conversation_tail?: Array<{
    sender: string
    text: string
    time?: string
    kind?: string
  }>
}

export interface HistoryItem {
  id: number
  job_id: string
  platform?: string
  source_platform?: string
  job_title?: string
  title: string
  company: string
  hr_name?: string
  action: string
  category?: HistoryCategory
  sender?: MessageSender
  detail: string
  detail_payload?: HistoryDetailPayload
  messages?: HistoryMessage[]
  created_at: string
  url?: string
  resume_path?: string
  resolved?: boolean
}

export interface PaginatedHistoryResponse {
  items: HistoryItem[]
  total: number
  limit: number
  offset: number
}

export interface JobScoreTraceResponse {
  job_id: string
  state: 'available' | 'unavailable' | string
  trace?: Record<string, unknown> | null
}

export interface JobOutreachResumeResponse {
  status: string
  source?: string | null
  failure_reason?: string | null
  reviewed_at?: string | null
  markdown?: string
  has_resume?: boolean
  pdf_ready?: boolean
  image_url?: string | null
}

export interface BlockedCompaniesResponse {
  ok?: boolean
  companies: string[]
}

export interface PreflightCheck {
  id: string
  title: string
  status: 'pass' | 'warning' | 'error'
  message: string
  detail: string
  action?: 'config' | 'browser' | ''
  tab?: string
}

export interface SetupStep {
  id: 'resume' | 'search' | 'ai' | 'browser' | 'login'
  title: string
  done: boolean
  detail: string
  action: 'settings' | 'browser' | 'none'
  tab?: string | null
}

export interface SetupStatus {
  ready: boolean
  steps: SetupStep[]
}

export interface AboutInfo {
  version: string
  data_dir: string
  log_path: string
}

export interface TaskLogEntry {
  task_id: string
  line: string
  timestamp: string
}

export interface ResumeTuningLine {
  id: string
  text: string
  original: string
  kind: 'heading' | 'title' | 'bullet' | 'text' | 'contact'
  hidden: boolean
  /** The sentence sits in a Word table that the Word export cannot change. */
  word_locked: boolean
}

export interface ResumeSuggestion {
  id: string
  line: string
  text: string
  reason: string
  requirement: string
  notes: string[]
  status: 'pending' | 'accepted' | 'rejected'
}

export interface ResumeTuning {
  lines: ResumeTuningLine[]
  /** Bullets that may trade places with each other. */
  groups: string[][]
  suggestions: ResumeSuggestion[]
  gaps: string[]
  round: number
  has_word: boolean
  resume_replaced: boolean
  added?: number
  dropped?: number
}
