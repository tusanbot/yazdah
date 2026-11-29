insert into public.player_catalog(full_name,birth_date,nationality_code,position,player_class,special_tier,overall,potential,release_clause,weekly_wage,active)
values
 ('آرمان راد','1998-03-12','IR','ST','special','star',82,88,450000,12000,true),
 ('سامان فرهمند','1997-08-21','IR','CM','special','star',80,86,420000,11000,true),
 ('کیان نادری','1999-01-05','IR','CB','special','star',81,87,430000,11500,true),
 ('رایان مورالس','1996-06-18','ES','RW','special','star',84,89,500000,14000,true),
 ('الکس مارتین','1994-04-22','FR','GK','special','legend',91,93,1200000,30000,true),
 ('مارکو سیلوا','1993-11-02','BR','ST','special','legend',92,94,1400000,34000,true),
 ('لوکا روسی','1995-02-14','IT','CM','special','legend',90,93,1150000,28000,true),
 ('دانیل اشمیت','1994-09-30','DE','CB','special','legend',89,92,1050000,26000,true),
 ('آرمان آذرخش','1992-05-17','IR','AM','special','icon',96,98,3000000,65000,true),
 ('ژائو کوستا','1991-12-09','PT','RW','special','icon',97,99,3500000,72000,true),
 ('ماتئو بلانکو','1990-07-27','AR','ST','special','icon',98,99,4000000,80000,true),
 ('کریم نوری','1992-10-11','MA','LB','special','icon',95,97,2800000,60000,true)
on conflict(full_name,birth_date,player_class) do update set
 nationality_code=excluded.nationality_code,position=excluded.position,special_tier=excluded.special_tier,
 overall=excluded.overall,potential=excluded.potential,release_clause=excluded.release_clause,
 weekly_wage=excluded.weekly_wage,active=true;
insert into public.special_player_packs(pack_key,title,price,active,updated_at) values
 ('epic','بسته حماسی',20000,true,now()),
 ('legendary','بسته افسانه‌ای',50000,true,now()),
 ('iconic','بسته آیکونیک',100000,true,now())
on conflict(pack_key) do update set title=excluded.title,price=excluded.price,active=true,updated_at=now();