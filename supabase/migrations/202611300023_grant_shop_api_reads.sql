-- The shop API reads these tables through the service-role client.
grant select on public.shop_catalog,public.club_facilities,public.club_inventory to service_role;
