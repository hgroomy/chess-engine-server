-- =====================================================================================
--  Chess Studio · online play (chess-online Edge Function)
--  Tables + RPC functions. Only the Edge Function (service role / secret key) may use
--  them: RLS is on with no policies, and anon/authenticated have no grants, so the
--  publishable key cannot read or write anything here.
--  Safe to run more than once.
-- =====================================================================================

create table if not exists public.chess_players (
  id uuid primary key,
  secret_hash text not null check (secret_hash ~ '^[0-9a-f]{64}$'),
  name text not null check (char_length(name) between 1 and 16),
  rating integer not null default 1200,
  games integer not null default 0,
  wins integer not null default 0,
  draws integer not null default 0,
  losses integer not null default 0,
  created_at timestamptz not null default now(),
  seen_at timestamptz not null default now()
);

create table if not exists public.chess_rooms (
  code text primary key check (code ~ '^[A-Z0-9]{6}$'),
  kind text not null check (kind in ('friend', 'match')),
  status text not null check (status in ('waiting', 'active', 'over')),
  version integer not null default 1,
  host uuid references public.chess_players(id) on delete set null,
  white uuid references public.chess_players(id) on delete set null,
  black uuid references public.chess_players(id) on delete set null,
  state jsonb not null,
  white_seen timestamptz,
  black_seen timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists chess_rooms_white_idx on public.chess_rooms (white) where status <> 'over';
create index if not exists chess_rooms_black_idx on public.chess_rooms (black) where status <> 'over';
create index if not exists chess_rooms_host_idx on public.chess_rooms (host) where status = 'waiting';
create index if not exists chess_rooms_updated_idx on public.chess_rooms (updated_at);

create table if not exists public.chess_queue (
  player uuid primary key references public.chess_players(id) on delete cascade,
  tc text not null,
  rating integer not null,
  joined_at timestamptz not null default now(),
  seen_at timestamptz not null default now(),
  room text references public.chess_rooms(code) on delete set null
);
create index if not exists chess_queue_tc_idx on public.chess_queue (tc, seen_at);

alter table public.chess_players enable row level security;
alter table public.chess_rooms enable row level security;
alter table public.chess_queue enable row level security;
revoke all on table public.chess_players, public.chess_rooms, public.chess_queue from anon, authenticated;
grant select, insert, update, delete on table public.chess_players, public.chess_rooms, public.chess_queue to service_role;

-- ------------------------------------------------------------------ helpers
create or replace function public.chess_ms(ts timestamptz)
returns bigint language sql stable set search_path = ''
as $$ select case when ts is null then null else (extract(epoch from ts) * 1000)::bigint end $$;

create or replace function public.chess_player_json(p public.chess_players)
returns jsonb language sql stable set search_path = ''
as $$
  select jsonb_build_object('id', p.id, 'name', p.name, 'rating', p.rating, 'games', p.games,
    'wins', p.wins, 'draws', p.draws, 'losses', p.losses)
$$;

create or replace function public.chess_room_json(r public.chess_rooms)
returns jsonb language sql stable set search_path = ''
as $$
  select jsonb_build_object('code', r.code, 'kind', r.kind, 'status', r.status, 'version', r.version,
    'host', r.host, 'white', r.white, 'black', r.black, 'state', r.state,
    'whiteSeen', public.chess_ms(r.white_seen), 'blackSeen', public.chess_ms(r.black_seen),
    'createdAt', public.chess_ms(r.created_at), 'updatedAt', public.chess_ms(r.updated_at))
$$;

-- ------------------------------------------------------------------ players
-- Register or refresh a guest player. A player id is bound to the hash of its secret.
create or replace function public.chess_hello(p_id uuid, p_hash text, p_name text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  me public.chess_players;
begin
  insert into public.chess_players (id, secret_hash, name)
  values (p_id, p_hash, coalesce(nullif(p_name, ''), 'guest'))
  on conflict (id) do nothing;
  select * into me from public.chess_players where id = p_id for update;
  if me.secret_hash <> p_hash then
    return jsonb_build_object('error', 'auth');
  end if;
  update public.chess_players set name = coalesce(nullif(p_name, ''), name), seen_at = now()
  where id = p_id returning * into me;
  return jsonb_build_object('player', public.chess_player_json(me), 'now', public.chess_ms(now()));
end;
$$;

-- ------------------------------------------------------------------ rooms
-- Read a room. With a player id + hash the caller is authenticated and, when seated,
-- their presence is refreshed (at most every 4 s).
create or replace function public.chess_room_get(p_code text, p_id uuid, p_hash text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  r public.chess_rooms;
  me public.chess_players;
begin
  if p_id is not null then
    select * into me from public.chess_players where id = p_id and secret_hash = p_hash;
    if not found then
      return jsonb_build_object('error', 'auth');
    end if;
  end if;
  select * into r from public.chess_rooms where code = p_code;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_id is not null and r.status <> 'over' then
    if r.white = p_id and (r.white_seen is null or r.white_seen < now() - interval '4 seconds') then
      update public.chess_rooms set white_seen = now() where code = p_code returning * into r;
    elsif r.black = p_id and (r.black_seen is null or r.black_seen < now() - interval '4 seconds') then
      update public.chess_rooms set black_seen = now() where code = p_code returning * into r;
    end if;
  end if;
  return jsonb_build_object('room', public.chess_room_json(r),
    'me', case when p_id is null then null else public.chess_player_json(me) end,
    'now', public.chess_ms(now()));
end;
$$;

-- Cheap version probe for long-polling.
create or replace function public.chess_room_peek(p_code text)
returns jsonb language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object('version', r.version, 'status', r.status)
  from public.chess_rooms r where r.code = p_code
$$;

-- Create a room. A host keeps at most one waiting room; stale rooms are cleaned up here.
create or replace function public.chess_room_create(p_code text, p_kind text, p_host uuid, p_hash text,
  p_white uuid, p_black uuid, p_status text, p_state jsonb)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  r public.chess_rooms;
begin
  perform 1 from public.chess_players where id = p_host and secret_hash = p_hash;
  if not found then
    return jsonb_build_object('error', 'auth');
  end if;
  delete from public.chess_rooms where status = 'waiting'
    and (host = p_host or updated_at < now() - interval '1 day');
  delete from public.chess_rooms where status = 'over' and updated_at < now() - interval '30 days';
  begin
    insert into public.chess_rooms (code, kind, status, host, white, black, state, white_seen, black_seen)
    values (p_code, p_kind, p_status, p_host, p_white, p_black, p_state,
      case when p_white is not null then now() end, case when p_black is not null then now() end)
    returning * into r;
  exception when unique_violation then
    return jsonb_build_object('error', 'dup');
  end;
  return jsonb_build_object('room', public.chess_room_json(r), 'now', public.chess_ms(now()));
end;
$$;

-- Optimistic write: succeeds only if the room is still at p_version.
-- p_score (1 / 0.5 / 0 from White's side) settles ratings for a finished rated game.
create or replace function public.chess_room_put(p_code text, p_version integer, p_status text, p_state jsonb,
  p_white uuid, p_black uuid, p_score numeric)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  r public.chess_rooms;
  pw public.chess_players;
  pb public.chess_players;
  ew numeric;
  dw integer;
  db integer;
begin
  update public.chess_rooms set status = p_status, state = p_state,
    white = coalesce(p_white, white), black = coalesce(p_black, black),
    white_seen = case when p_white is not null and white is null then now() else white_seen end,
    black_seen = case when p_black is not null and black is null then now() else black_seen end,
    version = version + 1, updated_at = now()
  where code = p_code and version = p_version
  returning * into r;
  if not found then
    return jsonb_build_object('error', 'conflict');
  end if;
  if p_score is not null and r.white is not null and r.black is not null and r.white <> r.black then
    -- lock both players in a fixed order to avoid deadlocks
    perform 1 from public.chess_players where id in (r.white, r.black) order by id for update;
    select * into pw from public.chess_players where id = r.white;
    select * into pb from public.chess_players where id = r.black;
    ew := 1 / (1 + power(10::numeric, (pb.rating - pw.rating) / 400.0));
    dw := round((case when pw.games < 20 then 40 else 20 end) * (p_score - ew));
    db := round((case when pb.games < 20 then 40 else 20 end) * ((1 - p_score) - (1 - ew)));
    update public.chess_players set rating = greatest(100, rating + dw), games = games + 1,
      wins = wins + (p_score = 1)::int, draws = draws + (p_score = 0.5)::int, losses = losses + (p_score = 0)::int
    where id = r.white;
    update public.chess_players set rating = greatest(100, rating + db), games = games + 1,
      wins = wins + (p_score = 0)::int, draws = draws + (p_score = 0.5)::int, losses = losses + (p_score = 1)::int
    where id = r.black;
    update public.chess_rooms set state = state || jsonb_build_object(
        'delta', jsonb_build_object('w', dw, 'b', db),
        'newRatings', jsonb_build_object('w', greatest(100, pw.rating + dw), 'b', greatest(100, pb.rating + db)))
    where code = p_code returning * into r;
  end if;
  return jsonb_build_object('room', public.chess_room_json(r), 'now', public.chess_ms(now()));
end;
$$;

-- Rooms a player is in (not finished), newest first.
create or replace function public.chess_my_rooms(p_id uuid, p_hash text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  out jsonb;
  h text;
begin
  select secret_hash into h from public.chess_players where id = p_id;
  if not found then -- a brand-new device (its first hello may still be running) has no rooms yet
    return jsonb_build_object('rooms', '[]'::jsonb, 'now', public.chess_ms(now()));
  end if;
  if h is distinct from p_hash then
    return jsonb_build_object('error', 'auth');
  end if;
  select coalesce(jsonb_agg(s.j order by s.u desc), '[]'::jsonb) into out
  from (select public.chess_room_json(r) as j, r.updated_at as u from public.chess_rooms r
        where r.status <> 'over' and (r.white = p_id or r.black = p_id or (r.host = p_id and r.status = 'waiting'))
        order by r.updated_at desc limit 20) s;
  return jsonb_build_object('rooms', out, 'now', public.chess_ms(now()));
end;
$$;

-- ------------------------------------------------------------------ matchmaking
-- One matchmaking step: returns the room if this player has been matched, pairs them
-- with the closest-rated waiting player (window widens while waiting), or (re)queues them.
-- p_join = false only refreshes an existing queue entry (returns 'gone' if the player
-- left the queue meanwhile), so a request still running after a cancel cannot re-queue.
drop function if exists public.chess_match(uuid, text, text, text, jsonb);
create or replace function public.chess_match(p_id uuid, p_hash text, p_tc text, p_code text, p_state jsonb, p_join boolean)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  me public.chess_players;
  q public.chess_queue;
  have_q boolean;
  c record;
  r public.chess_rooms;
  w uuid;
  b uuid;
  my_wait numeric := 0;
  n integer;
begin
  select * into me from public.chess_players where id = p_id and secret_hash = p_hash;
  if not found then
    return jsonb_build_object('error', 'auth');
  end if;
  perform pg_advisory_xact_lock(7263540101);
  delete from public.chess_queue where seen_at < now() - interval '2 minutes';
  select * into q from public.chess_queue where player = p_id;
  have_q := found;
  if have_q and q.room is not null then
    delete from public.chess_queue where player = p_id;
    select * into r from public.chess_rooms where code = q.room;
    if found then
      return jsonb_build_object('status', 'matched', 'room', public.chess_room_json(r), 'now', public.chess_ms(now()));
    end if;
    have_q := false;
  end if;
  if not have_q and not p_join then
    return jsonb_build_object('status', 'gone', 'now', public.chess_ms(now()));
  end if;
  if have_q and q.tc = p_tc then
    my_wait := extract(epoch from now() - q.joined_at);
  end if;

  select qq.player, qq.rating, p.name into c
  from public.chess_queue qq join public.chess_players p on p.id = qq.player
  where qq.tc = p_tc and qq.player <> p_id and qq.room is null and qq.seen_at > now() - interval '12 seconds'
    and abs(qq.rating - me.rating) <= 150 + 8 * greatest(extract(epoch from now() - qq.joined_at), my_wait)
  order by abs(qq.rating - me.rating), qq.joined_at
  limit 1;

  if found then
    if random() < 0.5 then w := p_id; b := c.player; else w := c.player; b := p_id; end if;
    insert into public.chess_rooms (code, kind, status, host, white, black, state, white_seen, black_seen)
    values (p_code, 'match', 'active', null, w, b,
      p_state || jsonb_build_object(
        'names', jsonb_build_object('w', case when w = p_id then me.name else c.name end,
                                    'b', case when b = p_id then me.name else c.name end),
        'ratings', jsonb_build_object('w', case when w = p_id then me.rating else c.rating end,
                                      'b', case when b = p_id then me.rating else c.rating end)),
      now(), now())
    returning * into r;
    update public.chess_queue set room = p_code where player = c.player;
    delete from public.chess_queue where player = p_id;
    return jsonb_build_object('status', 'matched', 'room', public.chess_room_json(r), 'now', public.chess_ms(now()));
  end if;

  insert into public.chess_queue as cq (player, tc, rating) values (p_id, p_tc, me.rating)
  on conflict (player) do update set seen_at = now(), rating = excluded.rating, room = null,
    joined_at = case when cq.tc = excluded.tc then cq.joined_at else now() end,
    tc = excluded.tc
  returning * into q;
  select count(*) into n from public.chess_queue
  where tc = p_tc and player <> p_id and room is null and seen_at > now() - interval '12 seconds';
  return jsonb_build_object('status', 'waiting', 'waiting', n, 'since', public.chess_ms(q.joined_at), 'now', public.chess_ms(now()));
end;
$$;

-- Leave the queue. If a match was made in the meantime the room is returned.
create or replace function public.chess_queue_leave(p_id uuid, p_hash text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  q public.chess_queue;
  r public.chess_rooms;
begin
  perform 1 from public.chess_players where id = p_id and secret_hash = p_hash;
  if not found then
    return jsonb_build_object('error', 'auth');
  end if;
  perform pg_advisory_xact_lock(7263540101);
  select * into q from public.chess_queue where player = p_id;
  delete from public.chess_queue where player = p_id;
  if found and q.room is not null then
    select * into r from public.chess_rooms where code = q.room;
    if found then
      return jsonb_build_object('status', 'matched', 'room', public.chess_room_json(r), 'now', public.chess_ms(now()));
    end if;
  end if;
  return jsonb_build_object('status', 'left', 'now', public.chess_ms(now()));
end;
$$;

-- ------------------------------------------------------------------ privileges
do $$
declare
  f text;
begin
  foreach f in array array[
    'public.chess_ms(timestamptz)',
    'public.chess_player_json(public.chess_players)',
    'public.chess_room_json(public.chess_rooms)',
    'public.chess_hello(uuid, text, text)',
    'public.chess_room_get(text, uuid, text)',
    'public.chess_room_peek(text)',
    'public.chess_room_create(text, text, uuid, text, uuid, uuid, text, jsonb)',
    'public.chess_room_put(text, integer, text, jsonb, uuid, uuid, numeric)',
    'public.chess_my_rooms(uuid, text)',
    'public.chess_match(uuid, text, text, text, jsonb, boolean)',
    'public.chess_queue_leave(uuid, text)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end;
$$;

notify pgrst, 'reload schema';
