-- 029: 색인 — 2026-12-14 지난 작업의뢰서 2,376건(품목 34,524줄)을 가져온 뒤 사이트 전체가 느려짐(대시보드 11초, 생산 현황 24초,
-- 생산 현황 목록 쿼리는 8초 넘어 statement timeout). 품목 · 생산 기록을 의뢰서로 찾을 색인이 없어 매번 표 전체를 훑었다.
-- 데이터는 바꾸지 않는다. 여러 번 실행해도 같다(if not exists). 되돌리기: drop index <이름>.

create index if not exists dgflow_work_order_items_work_order
  on public.dgflow_work_order_items (work_order_id);

create index if not exists dgflow_production_logs_work_order
  on public.dgflow_production_logs (work_order_id, production_date desc);

create index if not exists dgflow_production_logs_item
  on public.dgflow_production_logs (work_order_item_id);

create index if not exists dgflow_production_logs_date
  on public.dgflow_production_logs (production_date);

create index if not exists dgflow_work_orders_status_site
  on public.dgflow_work_orders (status, production_site, created_at desc);

create index if not exists dgflow_delivery_logs_item
  on public.dgflow_delivery_logs (work_order_item_id);

analyze public.dgflow_work_order_items;
analyze public.dgflow_production_logs;
analyze public.dgflow_work_orders;
analyze public.dgflow_delivery_logs;

select '색인 완료' as result;
