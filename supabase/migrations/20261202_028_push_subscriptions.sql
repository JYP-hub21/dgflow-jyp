-- 폰 · PC 알림(web push) 구독 (2026-12-02).
-- 2026-11-16 사용자 "나중에 발주서 도착하면 폰으로도 알림 가게". 한 사람이 폰 · PC 여러 기기에서 받을 수 있어 기기(endpoint)마다 한 줄.
-- 쓰기 · 읽기는 서버(service role)만 한다 — 정책을 두지 않는다.
create table if not exists dgflow_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references dgflow_users(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now()
);
create index if not exists dgflow_push_subscriptions_user_idx on dgflow_push_subscriptions (user_id);
alter table dgflow_push_subscriptions enable row level security;
