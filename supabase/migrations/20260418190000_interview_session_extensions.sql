ALTER TABLE public.interview_sessions
  ADD COLUMN IF NOT EXISTS job_title TEXT,
  ADD COLUMN IF NOT EXISTS job_description TEXT,
  ADD COLUMN IF NOT EXISTS resume_summary TEXT,
  ADD COLUMN IF NOT EXISTS target_duration_minutes INTEGER,
  ADD COLUMN IF NOT EXISTS live_score_snapshots JSONB,
  ADD COLUMN IF NOT EXISTS session_mode TEXT NOT NULL DEFAULT 'classic';
