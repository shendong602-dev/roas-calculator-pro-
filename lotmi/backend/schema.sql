create schema lotmi_access_private;
revoke all on schema lotmi_access_private from public;
grant usage on schema lotmi_access_private to service_role;

create table lotmi_access_private.visitors (
  browser_hash text primary key,
  used smallint not null default 0 check (used between 0 and 3),
  activated_at timestamptz
);
create table lotmi_access_private.codes (
  code_hash text primary key,
  created_at timestamptz not null default now(),
  redeemed_at timestamptz
);
create table lotmi_access_private.admin (
  singleton boolean primary key default true check (singleton),
  key_hash text not null
);
alter table lotmi_access_private.visitors enable row level security;
alter table lotmi_access_private.codes enable row level security;
alter table lotmi_access_private.admin enable row level security;
grant select, insert, update on lotmi_access_private.visitors, lotmi_access_private.codes to service_role;
grant select on lotmi_access_private.admin to service_role;

create function public.lotmi_access_v1(
  p_action text, p_browser text, p_code text default null
) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  visitor lotmi_access_private.visitors%rowtype;
begin
  if p_action not in ('status', 'trial', 'redeem') or p_browser !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'error', '请求格式无效。');
  end if;

  if p_action = 'status' then
    select * into visitor from lotmi_access_private.visitors where browser_hash = p_browser;
    return jsonb_build_object('ok', true, 'remaining', 3 - coalesce(visitor.used, 0),
      'activated', visitor.activated_at is not null);
  end if;

  insert into lotmi_access_private.visitors(browser_hash) values (p_browser)
    on conflict do nothing;
  select * into visitor from lotmi_access_private.visitors where browser_hash = p_browser for update;

  if visitor.activated_at is not null then
    return jsonb_build_object('ok', true, 'activated', true, 'remaining', 3 - visitor.used);
  end if;
  if p_action = 'trial' then
    if visitor.used >= 3 then
      return jsonb_build_object('ok', false, 'remaining', 0, 'error', '免费试用已用完，请输入激活码。');
    end if;
    update lotmi_access_private.visitors set used = used + 1 where browser_hash = p_browser;
    return jsonb_build_object('ok', true, 'activated', false, 'remaining', 2 - visitor.used);
  end if;

  update lotmi_access_private.codes set redeemed_at = now()
    where code_hash = p_code and redeemed_at is null;
  if not found then
    return jsonb_build_object('ok', false, 'error', '激活码无效或已使用。');
  end if;
  update lotmi_access_private.visitors set activated_at = now() where browser_hash = p_browser;
  return jsonb_build_object('ok', true, 'activated', true, 'remaining', 3 - visitor.used);
end;
$$;

create function public.lotmi_issue_v1(p_admin text, p_codes text[]) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  total integer;
  used integer;
begin
  if not exists (select 1 from lotmi_access_private.admin where key_hash = p_admin) then
    return jsonb_build_object('ok', false, 'error', '管理员密钥有误。');
  end if;
  if cardinality(p_codes) > 100 then
    return jsonb_build_object('ok', false, 'error', '每次最多生成 100 个激活码。');
  end if;
  insert into lotmi_access_private.codes(code_hash) select unnest(p_codes);
  select count(*), count(redeemed_at) into total, used from lotmi_access_private.codes;
  return jsonb_build_object('ok', true, 'total', total, 'used', used);
end;
$$;

revoke execute on function public.lotmi_access_v1(text,text,text) from public, anon, authenticated;
revoke execute on function public.lotmi_issue_v1(text,text[]) from public, anon, authenticated;
grant execute on function public.lotmi_access_v1(text,text,text) to service_role;
grant execute on function public.lotmi_issue_v1(text,text[]) to service_role;
