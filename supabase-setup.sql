-- 在 Supabase Dashboard -> SQL Editor 中新建查询，完整粘贴并点击 Run
-- 这个表只保存一个 JSONB 状态快照；网站后端会用 Anon key 读写它。

create table if not exists public.vocab_cloud_state (
  id text primary key,
  payload jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.vocab_cloud_state enable row level security;

revoke all on table public.vocab_cloud_state from anon, authenticated;
grant usage on schema public to anon;
grant select, insert, update on table public.vocab_cloud_state to anon;

drop policy if exists "vocab_cloud_state_select" on public.vocab_cloud_state;
create policy "vocab_cloud_state_select"
on public.vocab_cloud_state
for select
to anon
using (id = 'vocab_review_book_v1');

drop policy if exists "vocab_cloud_state_insert" on public.vocab_cloud_state;
create policy "vocab_cloud_state_insert"
on public.vocab_cloud_state
for insert
to anon
with check (id = 'vocab_review_book_v1');

drop policy if exists "vocab_cloud_state_update" on public.vocab_cloud_state;
create policy "vocab_cloud_state_update"
on public.vocab_cloud_state
for update
to anon
using (id = 'vocab_review_book_v1')
with check (id = 'vocab_review_book_v1');
