create table if not exists public.grace_requests (
  id uuid primary key default gen_random_uuid(),
  student_id bigint not null references public.students(id) on delete cascade,
  wallet text not null,
  subject_id integer not null,
  session_id bigint null references public.lecture_sessions(id) on delete set null,
  resolved_session_id bigint null references public.lecture_sessions(id) on delete set null,
  reason text null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  review_note text null,
  created_at timestamptz not null default now(),
  reviewed_at timestamptz null
);

create index if not exists grace_requests_student_idx
  on public.grace_requests(student_id, created_at desc);

create index if not exists grace_requests_subject_idx
  on public.grace_requests(subject_id, status);

create index if not exists grace_requests_wallet_idx
  on public.grace_requests(wallet);
