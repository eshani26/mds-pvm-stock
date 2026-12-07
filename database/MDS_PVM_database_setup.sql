-- =====================================================================
-- MDS PVM Stock  —  1) DATABASE TABLES  (Supabase / PostgreSQL)
-- Supabase > SQL Editor > New query > paste all of this > Run
-- Safe to run only once on a new project.
-- =====================================================================

-- ---------- lists ----------
create table categories (
  name        text primary key,
  sort_order  int  not null default 100,
  keywords    text[] not null default '{}'      -- words in item name -> this category
);

create table routes (
  name        text primary key,
  sort_order  int  not null default 100,
  active      boolean not null default true
);

-- ---------- items (Item list) ----------
create table items (
  code           text primary key,                 -- FGS1583
  description    text not null,                    -- as on invoice
  short_name     text not null unique,             -- my name
  category       text references categories(name) on update cascade,
  pack           text,                             -- Jar / Box / Display / Pouch / Hanger
  case_con       int  not null check (case_con > 0),   -- units per case
  opening_stock  int  not null default 0,          -- units before system start
  min_level      int  not null default 0,          -- LOW alert at or below this
  active         boolean not null default true,
  note           text,
  created_at     timestamptz not null default now()
);

-- ---------- company invoices (header) ----------
create table company_invoices (
  invoice_no     text primary key,                 -- 26NOV_PVML_73160
  invoice_date   date,
  delivery_date  date not null,                    -- stock is added on this date
  payment_term   text,
  sub_total      numeric(14,2) not null default 0, -- full cost (as printed)
  cash_discount  numeric(14,2) not null default 0,
  discount       numeric(14,2) not null default 0,
  cheque_no      text,
  cheque_value   numeric(14,2),
  note           text,
  created_at     timestamptz not null default now()
);

-- ---------- company invoice lines (the invoice table) ----------
create table invoice_lines (
  id           bigint generated always as identity primary key,
  invoice_no   text not null references company_invoices(invoice_no) on update cascade on delete cascade,
  item_code    text not null references items(code) on update cascade,
  mfg_date     date,
  batch_no     text,
  qty_cases    numeric(10,2) not null check (qty_cases >= 0),
  case_price   numeric(14,2) not null default 0,
  expiry_date  date,
  amount       numeric(14,2) generated always as (round(qty_cases * case_price, 2)) stored
);
create index on invoice_lines(item_code);
create index on invoice_lines(invoice_no);

-- ---------- daily store IN / OUT (one row = one item, one day, one route) ----------
create table stock_moves (
  id            uuid primary key default gen_random_uuid(),
  move_date     date not null check (move_date between '2026-11-01' and '2027-12-31'),
  route         text not null references routes(name) on update cascade,
  item_code     text not null references items(code) on update cascade,
  qty_out       int  not null default 0 check (qty_out >= 0),     -- store -> route
  qty_in        int  not null default 0 check (qty_in  >= 0),     -- unsold back to store
  damaged       int  not null default 0 check (damaged >= 0),     -- found in store (reduces stock)
  expired       int  not null default 0 check (expired >= 0),     -- found in store (reduces stock)
  shop_damaged  int  not null default 0 check (shop_damaged >= 0),-- returned by shops (does not change stock)
  shop_expired  int  not null default 0 check (shop_expired >= 0),
  adjust        int  not null default 0,                          -- +/- count correction
  ref_no        text,                                             -- bill no etc.
  note          text,
  updated_by    uuid default auth.uid(),
  updated_at    timestamptz not null default now(),
  unique (move_date, route, item_code)
);
create index on stock_moves(move_date);
create index on stock_moves(item_code);

create or replace function touch_updated() returns trigger language plpgsql as $$
begin new.updated_at := now(); new.updated_by := coalesce(auth.uid(), new.updated_by); return new; end $$;
create trigger stock_moves_touch before update on stock_moves for each row execute function touch_updated();

-- =====================================================================
-- VIEWS (automatic calculations)
-- =====================================================================

-- every movement per item per day (company receipts + store moves)
create view v_movements with (security_invoker = true) as
  select il.item_code, ci.delivery_date as day,
         round(il.qty_cases * i.case_con)::int as received,
         0 as qty_out, 0 as qty_in, 0 as damaged, 0 as expired, 0 as shop_bad, 0 as adjust
  from invoice_lines il
  join company_invoices ci on ci.invoice_no = il.invoice_no
  join items i on i.code = il.item_code
  union all
  select item_code, move_date, 0, qty_out, qty_in, damaged, expired, shop_damaged + shop_expired, adjust
  from stock_moves;

-- latest unit cost (case price / case con) from the most recent delivery
create view v_unit_cost with (security_invoker = true) as
  select distinct on (il.item_code) il.item_code,
         round(il.case_price / i.case_con, 2) as unit_cost
  from invoice_lines il
  join company_invoices ci on ci.invoice_no = il.invoice_no
  join items i on i.code = il.item_code
  order by il.item_code, ci.delivery_date desc, il.id desc;

-- current stock per item
create view v_stock_balance with (security_invoker = true) as
  select i.code, i.short_name, i.category, i.pack, i.case_con, i.min_level, i.active,
         i.opening_stock,
         coalesce(sum(m.received),0)  as received,
         coalesce(sum(m.qty_out),0)   as qty_out,
         coalesce(sum(m.qty_in),0)    as qty_in,
         coalesce(sum(m.damaged),0)   as damaged,
         coalesce(sum(m.expired),0)   as expired,
         coalesce(sum(m.shop_bad),0)  as shop_bad,
         coalesce(sum(m.adjust),0)    as adjust,
         i.opening_stock + coalesce(sum(m.received - m.qty_out + m.qty_in - m.damaged - m.expired + m.adjust),0) as stock,
         uc.unit_cost,
         case when i.opening_stock + coalesce(sum(m.received - m.qty_out + m.qty_in - m.damaged - m.expired + m.adjust),0) <= 0 then 'OUT OF STOCK'
              when i.opening_stock + coalesce(sum(m.received - m.qty_out + m.qty_in - m.damaged - m.expired + m.adjust),0) <= i.min_level then 'LOW'
              else 'OK' end as status
  from items i
  left join v_movements m on m.item_code = i.code
  left join v_unit_cost uc on uc.item_code = i.code
  group by i.code, uc.unit_cost;

-- invoice totals (lines total vs printed sub total)
create view v_invoice_totals with (security_invoker = true) as
  select ci.*,
         ci.sub_total - ci.cash_discount - ci.discount as net_value,
         coalesce(sum(il.amount),0)                    as lines_total,
         coalesce(sum(il.qty_cases),0)                 as total_cases,
         coalesce(sum(round(il.qty_cases * i.case_con)),0)::int as total_units,
         count(il.id)                                  as line_count,
         abs(coalesce(sum(il.amount),0) - ci.sub_total) < 1 as total_ok
  from company_invoices ci
  left join invoice_lines il on il.invoice_no = ci.invoice_no
  left join items i on i.code = il.item_code
  group by ci.invoice_no;

-- daily report for any date:  select * from stock_report('2026-12-03');
create or replace function stock_report(p_date date)
returns table (code text, short_name text, category text, opening int, received int, qty_out int, qty_in int,
               sold int, damaged int, expired int, shop_bad int, adjust int, closing int, status text)
language sql stable security invoker as $$
  with b as (
    select i.code, i.short_name, i.category, i.min_level,
      i.opening_stock + coalesce(sum(m.received - m.qty_out + m.qty_in - m.damaged - m.expired + m.adjust) filter (where m.day < p_date),0) as opening,
      coalesce(sum(m.received) filter (where m.day = p_date),0) as received,
      coalesce(sum(m.qty_out)  filter (where m.day = p_date),0) as qty_out,
      coalesce(sum(m.qty_in)   filter (where m.day = p_date),0) as qty_in,
      coalesce(sum(m.damaged)  filter (where m.day = p_date),0) as damaged,
      coalesce(sum(m.expired)  filter (where m.day = p_date),0) as expired,
      coalesce(sum(m.shop_bad) filter (where m.day = p_date),0) as shop_bad,
      coalesce(sum(m.adjust)   filter (where m.day = p_date),0) as adjust
    from items i left join v_movements m on m.item_code = i.code
    group by i.code)
  select code, short_name, category, opening::int, received::int, qty_out::int, qty_in::int, (qty_out - qty_in)::int,
         damaged::int, expired::int, shop_bad::int, adjust::int,
         (opening + received - qty_out + qty_in - damaged - expired + adjust)::int,
         case when opening + received - qty_out + qty_in - damaged - expired + adjust <= 0 then 'OUT OF STOCK'
              when opening + received - qty_out + qty_in - damaged - expired + adjust <= min_level then 'LOW' else 'OK' end
  from b order by category, short_name;
$$;

-- =====================================================================
-- SECURITY: only logged-in users (you + family) can read / write
-- =====================================================================
alter table categories        enable row level security;
alter table routes            enable row level security;
alter table items             enable row level security;
alter table company_invoices  enable row level security;
alter table invoice_lines     enable row level security;
alter table stock_moves       enable row level security;

create policy "staff all" on categories       for all to authenticated using (true) with check (true);
create policy "staff all" on routes           for all to authenticated using (true) with check (true);
create policy "staff all" on items            for all to authenticated using (true) with check (true);
create policy "staff all" on company_invoices for all to authenticated using (true) with check (true);
create policy "staff all" on invoice_lines    for all to authenticated using (true) with check (true);
create policy "staff all" on stock_moves      for all to authenticated using (true) with check (true);

revoke all on all tables in schema public from anon;
grant select, insert, update, delete on categories, routes, items, company_invoices, invoice_lines, stock_moves to authenticated;
grant select on v_movements, v_unit_cost, v_stock_balance, v_invoice_totals to authenticated;
grant usage on all sequences in schema public to authenticated;
revoke execute on function stock_report(date) from public, anon;
grant execute on function stock_report(date) to authenticated;
-- ============ 2) DATA FROM YOUR EXCEL (run once, after 1_schema.sql) ============

insert into categories(name,sort_order) values ('Alpenliebe',1),('Big Babol',2),('Center Fresh',3),('Center Fruit',4),('Center Shock',5),('Chupa Chups',6),('Happydent',7),('Marbles',8),('Mentos',9),('Other',10) on conflict do nothing;

insert into routes(name,sort_order) values ('Passara',1),('Southlane Badulla',2),('Rilpola',3),('Badulupitiya',4),('Namunukula',5),('Kahataruppa',6),('Madulsima',7),('Lunugala',8),('Passara Wholesale',9),('Badulla Wholesale',10),('Store',11) on conflict do nothing;

insert into items(code,description,short_name,category,pack,case_con,opening_stock,min_level,note) values
('FGS1511','Alpenliebe Tamarind 3.6g 200 Pcs Jar','Alpenliebe Tamarind Jar','Alpenliebe','Jar',15,0,15,'Notebook eke ''Termanic Jar'' kiyala liyala thibbe'),
('FGS1512','Alpenliebe Milk Tea 3.6g 200 Pcs Jar','Alpenliebe Milk Tea Jar','Alpenliebe','Jar',15,0,15,null),
('FGS1513','Alpenliebe Juzt Jelly Strawberry 3.6g 200Pcs Jar','Juzt Jelly Jar','Alpenliebe','Jar',15,0,15,'Notebook eke ''Just Jelly toffee Jar''. 73293 invoice eke code eka FGS1543 wage penawa - check karanna'),
('FGS1516','Alpenliebe Creamfills Assorted Caramel & Coffee 3.5g 200 Pcs Jar','Alpenliebe Caramel & Coffee Jar','Alpenliebe','Jar',15,0,15,null),
('FGS1533','Alpenliebe Creamfills Cream Strawberry 3.5g 200 Pcs Jar','Creamfill Strawberry Jar','Alpenliebe','Jar',15,0,15,null),
('FGS1577','Alpenliebe Creamfill Chocomint 3.5g 200 Pcs Jar','Creamfill Chocomint Jar','Alpenliebe','Jar',15,0,15,null),
('FGS1457','Alpenliebe Sanded Jelly Shapes 3.2g 11 Pcs 12 Sachet Display Box','Jelly Shapes Box','Alpenliebe','Box',16,0,16,'Notebook eke ''Just Jelly Bear shapes box'''),
('FGS1585','Chupa Chups Big Babol Tutti Frutti 3.4g 230 Pcs Jars','Big Babol Jar','Big Babol','Jar',15,0,15,null),
('FGS1562','Chupa Chups Big Babol Tutti Frutti 3.4g 5 Pcs 21 Sticks Display','Big Babol Stick Display','Big Babol','Display',16,0,16,null),
('FGS1583','Center Fresh Striped Gum 3.4g 230 Pcs Jar','Center Fresh Gum Jar','Center Fresh','Jar',15,0,15,null),
('FGS1556','Center Fresh Striped Gum 3.4g 110 Pcs Box','Center Fresh Gum Box','Center Fresh','Box',24,0,24,null),
('FGS1525','Center Fresh Striped Gum 3.4g 5 Pcs 21 Sticks Display','Center Fresh Gum Stick Display','Center Fresh','Display',16,0,16,null),
('FGS1471','Center Fresh Crunch 28g 8 Bottles Display','Center Fresh Crunch','Center Fresh','Display',12,0,12,null),
('FGS1573','Center Fresh Crunch Strawberry 28g 8 Bottles Display Box','Center Fresh Crunch Strawberry','Center Fresh','Box',12,0,12,'Notebook eke ''Center fruit Strawberry Crunch'' - invoice eke Center FRESH Crunch Strawberry'),
('FGS1587','Center Fruit Grape 3.4g 230 Pcs Jar','Center Fruit Grape Jar','Center Fruit','Jar',15,0,15,null),
('FGS1584','Center Fruit Strawberry 3.4g 230 Pcs Jar','Center Fruit Strawberry Jar','Center Fruit','Jar',15,0,15,null),
('FGS1558','Center Fruit Strawberry 3.4g 110 Pcs Box','Center Fruit Strawberry Box','Center Fruit','Box',24,0,24,null),
('FGS1528','Center Fruit Strawberry 3.4g 5 Pcs 21 Sticks Display','Center Fruit Strawberry Stick Display','Center Fruit','Display',16,0,16,null),
('FGS1586','Center Shock Assorted Peach and Apple 3.2g 230 Pcs Jar','Center Shock Jar','Center Shock','Jar',15,0,15,null),
('FGS1560','Center Shock Assorted Peach and Apple 3.2g 110 Pcs Box','Center Shock Box','Center Shock','Box',24,0,24,null),
('FGS1508','Marbles 1.1g 7 Pcs 48 Sachets Display','Marbles 48 Sachet Display','Marbles','Display',12,0,12,'Notebook ''marble hanger (Purple)'' meka da 1589 da? - confirm'),
('FGS1509','Sour Marbles 1.1g 7 Pcs 48 Sachets Display','Sour Marbles 48 Sachet Display','Marbles','Display',12,0,12,'Notebook ''sour marble hanger'' meka da 1590 da? - confirm'),
('FGS1589','Marbles Singles 1.1g 35 Pcs 18 Sachets Display','Marbles Singles Display','Marbles','Display',15,0,15,null),
('FGS1590','Sour Marbles Singles 1.1g 35 Pcs 18 Sachets Display','Sour Marbles Singles Display','Marbles','Display',15,0,15,null),
('FGS1442','Mentos Fruit 2.7g 13 Pcs 20 Sticks Display','Mentos Fruit Stick Display','Mentos','Display',10,0,10,null),
('FGS1443','Mentos Mint 2.7g 13 Pcs 20 Sticks Display','Mentos Mint Stick Display','Mentos','Display',10,0,10,null),
('FGS1578','Air Action Mentos 2.7g 13 Pcs 20 Sticks Display','Mentos Air Action Stick Display','Mentos','Display',10,0,10,'Notebook eke nehe'),
('FGS1567','Mentos Fruit 2.7g 200 Pcs Pouches','Mentos Fruit Pouch','Mentos','Pouch',12,0,12,null),
('FGS1568','Mentos Mint 2.7g 200 Pcs Pouches','Mentos Mint Pouch','Mentos','Pouch',12,0,12,null),
('FGS1579','Air Action Mentos 2.7g 200 Pcs Pouch','Mentos Air Action Pouch','Mentos','Pouch',12,0,12,null),
('FGS1484','Mentos Pure Fresh 2.0g 6 Pcs 24 Blisters Display','Mentos Pure Fresh Display','Mentos','Display',18,0,18,'Notebook eke nehe'),
('FGS1593','Chupa Chups Classic Lollipop 11g 50 Pcs Pouch -5flavour','Chupa Chups Classic Lollipop','Chupa Chups','Pouch',12,0,12,null),
('FGS1576','Chupa Chups Gum Filled Lollipop 14g 3 Flavours 40pcs Box','Chupa Gum Lollipop Box 3 Flavour','Chupa Chups','Box',12,0,12,'Notebook ''Chupa Chup box (Gum lollipop box)'' meka da Blueberry da? - confirm'),
('FGS1582','Chupa Chups Gum Filled Lollipop 14g Blueberry TP 40pcs Box','Chupa Gum Lollipop Box Blueberry','Chupa Chups','Box',12,0,12,null),
('FGS1575','Chupa Chups Gum Filled Lollipop 14g 3 Flavours 48pcs Hanger','Chupa Gum Lollipop Hanger','Chupa Chups','Hanger',12,0,12,null),
('FGS1464','Happydent Sugarbase Mint 1.7g 6 Pcs 24 Blisters Display','Happydent Display','Happydent','Display',18,0,18,null)
on conflict do nothing;

insert into company_invoices(invoice_no,invoice_date,delivery_date,payment_term,sub_total,cash_discount,discount,cheque_value) values
('26NOV_PVML_73160','2026-11-25','2026-11-26','30 Days',1805879.45,0,81264.57,1724614.88),
('26NOV_PVML_73293','2026-11-30','2026-12-02','30 Days',805248.0,0,36236.16,769011.83)
on conflict do nothing;

insert into invoice_lines(invoice_no,item_code,mfg_date,batch_no,qty_cases,case_price) values
('26NOV_PVML_73160','FGS1511','2026-09-10','100926',1,24225),
('26NOV_PVML_73160','FGS1516','2026-11-23','231126',2,24225),
('26NOV_PVML_73160','FGS1533','2026-10-06','061026',1,24225),
('26NOV_PVML_73160','FGS1577','2026-08-14','140826',1,24225),
('26NOV_PVML_73160','FGS1512','2026-11-12','121126',2,24225),
('26NOV_PVML_73160','FGS1513','2026-10-29','291026',1,24225),
('26NOV_PVML_73160','FGS1457','2026-11-02','021126',2,15504),
('26NOV_PVML_73160','FGS1585','2026-10-20','201026',3,27858.75),
('26NOV_PVML_73160','FGS1562','2026-10-20','201026',1,20352),
('26NOV_PVML_73160','FGS1583','2026-10-23','231026',6,27858.75),
('26NOV_PVML_73160','FGS1556','2026-10-23','231026',5,21336),
('26NOV_PVML_73160','FGS1525','2026-11-05','051126',1,20352),
('26NOV_PVML_73160','FGS1587','2026-09-10','100926',1,27858.75),
('26NOV_PVML_73160','FGS1584','2026-10-02','021026',8,27858.75),
('26NOV_PVML_73160','FGS1558','2026-10-20','201026',5,21336),
('26NOV_PVML_73160','FGS1528','2026-11-02','021126',1,20352),
('26NOV_PVML_73160','FGS1586','2026-10-26','261026',5,27858.75),
('26NOV_PVML_73160','FGS1560','2026-10-26','261026',4,21336),
('26NOV_PVML_73160','FGS1508','2026-11-14','141126',4,9302.4),
('26NOV_PVML_73160','FGS1509','2026-11-21','211126',4,9302.4),
('26NOV_PVML_73160','FGS1589','2026-11-11','111126',0.27,21802.5),
('26NOV_PVML_73160','FGS1589','2026-11-10','101126',0.73,21802.5),
('26NOV_PVML_73160','FGS1590','2026-11-05','051126',1,21802.5),
('26NOV_PVML_73160','FGS1442','2026-11-05','051126',4,16150),
('26NOV_PVML_73160','FGS1443','2026-10-30','301026',4,16150),
('26NOV_PVML_73160','FGS1578','2026-10-14','141026',1,19380),
('26NOV_PVML_73160','FGS1567','2026-11-23','231126',3,9690),
('26NOV_PVML_73160','FGS1568','2026-11-03','031126',3,9690),
('26NOV_PVML_73160','FGS1579','2026-11-19','191126',2,9690),
('26NOV_PVML_73160','FGS1593','2026-10-21','211026',1,19380),
('26NOV_PVML_73160','FGS1593','2026-10-27','271026',3,19380),
('26NOV_PVML_73160','FGS1576','2026-08-20','200826',1,19380),
('26NOV_PVML_73160','FGS1575','2026-11-12','121126',6,23256),
('26NOV_PVML_73293','FGS1516','2026-11-23','231126',2,24225),
('26NOV_PVML_73293','FGS1533','2026-10-06','061026',2,24225),
('26NOV_PVML_73293','FGS1513','2026-11-13','131126',2,24225),
('26NOV_PVML_73293','FGS1583','2026-11-05','051126',7,27858.75),
('26NOV_PVML_73293','FGS1471','2026-10-13','131026',1,19380),
('26NOV_PVML_73293','FGS1573','2026-10-01','011026',1,19380),
('26NOV_PVML_73293','FGS1584','2026-10-15','151026',1,27858.75),
('26NOV_PVML_73293','FGS1464','2026-10-30','301026',1,26172),
('26NOV_PVML_73293','FGS1442','2026-11-09','091126',5,16150),
('26NOV_PVML_73293','FGS1443','2026-11-17','171126',4,16150),
('26NOV_PVML_73293','FGS1567','2026-11-27','271126',1,9690),
('26NOV_PVML_73293','FGS1593','2026-10-27','271026',1,19380),
('26NOV_PVML_73293','FGS1582','2026-09-07','070926',1,19380),
('26NOV_PVML_73293','FGS1484','2026-11-03','031126',1,52326),
('26NOV_PVML_73293','FGS1575','2026-11-25','251126',5,23256),
('26NOV_PVML_73293','FGS1568','2026-11-03','031126',1,9690);

insert into stock_moves(move_date,route,item_code,qty_out,note) values
('2026-12-03','Namunukula','FGS1443',5,'notebook photo eken'),
('2026-12-03','Namunukula','FGS1442',5,'notebook photo eken'),
('2026-12-03','Namunukula','FGS1579',1,'notebook photo eken'),
('2026-12-03','Namunukula','FGS1568',5,'notebook photo eken'),
('2026-12-03','Namunukula','FGS1567',5,'notebook photo eken'),
('2026-12-03','Namunukula','FGS1525',2,'notebook photo eken'),
('2026-12-03','Namunukula','FGS1528',2,'notebook photo eken'),
('2026-12-03','Namunukula','FGS1562',2,'notebook photo eken'),
('2026-12-03','Namunukula','FGS1556',10,'notebook photo eken'),
('2026-12-03','Namunukula','FGS1558',10,'notebook photo eken'),
('2026-12-03','Namunukula','FGS1560',5,'notebook photo eken'),
('2026-12-03','Namunukula','FGS1583',10,'notebook photo eken'),
('2026-12-03','Namunukula','FGS1584',7,'notebook photo eken'),
('2026-12-03','Namunukula','FGS1586',6,'notebook photo eken'),
('2026-12-03','Namunukula','FGS1585',2,'notebook photo eken'),
('2026-12-03','Namunukula','FGS1513',4,'notebook photo eken'),
('2026-12-03','Namunukula','FGS1457',5,'notebook photo eken'),
('2026-12-03','Namunukula','FGS1575',12,'notebook photo eken'),
('2026-12-03','Namunukula','FGS1516',3,'notebook photo eken'),
('2026-12-03','Namunukula','FGS1533',3,'notebook photo eken'),
('2026-12-03','Namunukula','FGS1577',1,'notebook photo eken'),
('2026-12-03','Namunukula','FGS1512',3,'notebook photo eken'),
('2026-12-03','Namunukula','FGS1511',1,'notebook photo eken'),
('2026-12-03','Namunukula','FGS1593',8,'notebook photo eken'),
('2026-12-03','Namunukula','FGS1573',2,'notebook photo eken'),
('2026-12-03','Namunukula','FGS1464',2,'notebook photo eken'),
('2026-12-03','Namunukula','FGS1471',2,'notebook photo eken')
on conflict do nothing;
