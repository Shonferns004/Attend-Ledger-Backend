create table if not exists public.subject_catalog (
  id integer primary key,
  name text not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);
