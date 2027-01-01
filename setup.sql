-- Leaderboard database for the games hub.
-- Run this once in Supabase: SQL Editor -> New query -> paste -> Run.
-- It is safe to run again, for example after adding a board at the bottom.
--
-- Players never touch the tables. They can only call the three functions below,
-- so a score can be added and read, but not edited or deleted, from the web.

-- One row per leaderboard. Only rows listed here accept scores.
create table if not exists public.boards (
  game      text not null,
  board     text not null,
  label     text not null,
  unit      text not null check (unit in ('points', 'time')),  -- time is in milliseconds
  lowest_wins boolean not null,
  min_value bigint not null,   -- anything outside min..max is refused
  max_value bigint not null,
  position  int not null default 0,
  primary key (game, board)
);

create table if not exists public.players (
  id   uuid primary key references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 2 and 16)
);

create table if not exists public.scores (
  id         bigint generated always as identity primary key,
  player_id  uuid not null references public.players (id) on delete cascade,
  game       text not null,
  board      text not null,
  value      bigint not null,
  created_at timestamptz not null default now(),
  foreign key (game, board) references public.boards (game, board)
);
create index if not exists scores_by_board on public.scores (game, board, player_id, value);
create index if not exists scores_by_player on public.scores (player_id, created_at);

-- Lock the tables. The boards list is the only one the web can read directly.
alter table public.boards  enable row level security;
alter table public.players enable row level security;
alter table public.scores  enable row level security;
revoke all on public.boards, public.players, public.scores from anon, authenticated;
grant select on public.boards to anon, authenticated;
drop policy if exists "anyone can list boards" on public.boards;
create policy "anyone can list boards" on public.boards for select to anon, authenticated using (true);

-- Set the caller's display name.
create or replace function public.set_name(p_name text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  clean text := btrim(regexp_replace(p_name, '\s+', ' ', 'g'));
begin
  if me is null then raise exception 'not signed in'; end if;
  -- Any language is fine; control, invisible and text-direction characters are not.
  if clean is null or char_length(clean) not between 2 and 16
     or clean ~ '[\u0001-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2060-\u206F\uFEFF]' then
    raise exception 'name must be 2 to 16 characters';
  end if;
  insert into public.players (id, name) values (me, clean)
    on conflict (id) do update set name = excluded.name;
  return clean;
end $$;

-- Add one score for the caller. Returns their best value and rank on that board.
create or replace function public.submit_score(p_game text, p_board text, p_value bigint) returns json
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  b public.boards;
  my_best bigint;
  my_rank bigint;
begin
  if me is null then raise exception 'not signed in'; end if;
  select * into b from public.boards where game = p_game and board = p_board;
  if not found then raise exception 'unknown board'; end if;
  if p_value is null or p_value < b.min_value or p_value > b.max_value then
    raise exception 'score out of range';
  end if;

  -- One submission at a time per player, and at most 10 a minute.
  perform pg_advisory_xact_lock(hashtextextended(me::text, 0));
  if (select count(*) from public.scores
      where player_id = me and created_at > now() - interval '1 minute') >= 10 then
    raise exception 'too many scores, wait a minute' using errcode = 'PT429';  -- sent as HTTP 429, so scores.js retries
  end if;

  insert into public.players (id, name) values (me, 'Player ' || upper(left(me::text, 4)))
    on conflict (id) do nothing;
  insert into public.scores (player_id, game, board, value) values (me, p_game, p_board, p_value);

  select case when b.lowest_wins then min(value) else max(value) end into my_best
    from public.scores where player_id = me and game = p_game and board = p_board;
  select 1 + count(distinct player_id) into my_rank
    from public.scores
    where game = p_game and board = p_board
      and case when b.lowest_wins then value < my_best else value > my_best end;
  return json_build_object('best', my_best, 'rank', my_rank);
end $$;

-- Each player's best on a board, best first. Player ids are not exposed.
create or replace function public.top_scores(p_game text, p_board text, p_limit int default 10)
returns table (rank bigint, name text, value bigint, is_me boolean)
language sql stable security definer set search_path = '' as $$
  with best as (
    select s.player_id, b.lowest_wins,
           case when b.lowest_wins then min(s.value) else max(s.value) end as value
    from public.scores s join public.boards b using (game, board)
    where s.game = p_game and s.board = p_board
    group by s.player_id, b.lowest_wins
  )
  select rank() over (order by case when best.lowest_wins then best.value else -best.value end),
         p.name, best.value, coalesce(best.player_id = auth.uid(), false)
  from best join public.players p on p.id = best.player_id
  order by 1, p.name
  limit least(greatest(coalesce(p_limit, 10), 1), 100)
$$;

revoke all on function public.set_name(text) from public, anon;
revoke all on function public.submit_score(text, text, bigint) from public, anon;
revoke all on function public.top_scores(text, text, int) from public;
grant execute on function public.set_name(text) to authenticated;
grant execute on function public.submit_score(text, text, bigint) to authenticated;
grant execute on function public.top_scores(text, text, int) to anon, authenticated;

-- The boards. Add a row here (and run the file again) to open a new one.
insert into public.boards (game, board, label, unit, lowest_wins, min_value, max_value, position) values
  ('roadway', 'meadow',    'Meadow',    'points', false, 1, 100000, 1),
  ('roadway', 'riverbend', 'Riverbend', 'points', false, 1, 100000, 2),
  ('roadway', 'ridgeline', 'Ridgeline', 'points', false, 1, 100000, 3),
  ('roadway', 'delta',     'Delta',     'points', false, 1, 100000, 4),
  -- Rook Rally: the fastest time allowed is an average of 180 km/h over the stage.
  ('rook-rally', 'forest-1', 'Fernhollow', 'time', true, 42000, 1800000, 1),
  ('rook-rally', 'forest-2', 'Timberline', 'time', true, 92000, 1800000, 2),
  ('rook-rally', 'forest-3', 'Stag Moor', 'time', true, 108000, 1800000, 3),
  ('rook-rally', 'desert-1', 'Dry Fork', 'time', true, 46000, 1800000, 4),
  ('rook-rally', 'desert-2', 'Redmesa', 'time', true, 100000, 1800000, 5),
  ('rook-rally', 'desert-3', 'Scorpion Wash', 'time', true, 100000, 1800000, 6),
  ('rook-rally', 'snow-1', 'Whitebarrow', 'time', true, 44000, 1800000, 7),
  ('rook-rally', 'snow-2', 'Frostgate', 'time', true, 90000, 1800000, 8),
  ('rook-rally', 'snow-3', 'Long Night', 'time', true, 94000, 1800000, 9),
  ('rook-rally', 'coast-1', 'Gull Point', 'time', true, 44000, 1800000, 10),
  ('rook-rally', 'coast-2', 'Saltmarsh', 'time', true, 106000, 1800000, 11),
  ('rook-rally', 'coast-3', 'Lantern Cliffs', 'time', true, 106000, 1800000, 12),
  ('rook-rally', 'peaks-1', 'Cinder Pass', 'time', true, 30000, 1800000, 13),
  ('rook-rally', 'peaks-2', 'Obsidian Steps', 'time', true, 84000, 1800000, 14),
  ('rook-rally', 'peaks-3', 'The Caldera', 'time', true, 98000, 1800000, 15),
  -- Its drift scores: at most 50 points for every metre of the stage.
  ('rook-rally', 'forest-1-drift', 'Fernhollow drift', 'points', false, 1, 105000, 16),
  ('rook-rally', 'forest-2-drift', 'Timberline drift', 'points', false, 1, 230000, 17),
  ('rook-rally', 'forest-3-drift', 'Stag Moor drift', 'points', false, 1, 270000, 18),
  ('rook-rally', 'desert-1-drift', 'Dry Fork drift', 'points', false, 1, 115000, 19),
  ('rook-rally', 'desert-2-drift', 'Redmesa drift', 'points', false, 1, 250000, 20),
  ('rook-rally', 'desert-3-drift', 'Scorpion Wash drift', 'points', false, 1, 250000, 21),
  ('rook-rally', 'snow-1-drift', 'Whitebarrow drift', 'points', false, 1, 110000, 22),
  ('rook-rally', 'snow-2-drift', 'Frostgate drift', 'points', false, 1, 225000, 23),
  ('rook-rally', 'snow-3-drift', 'Long Night drift', 'points', false, 1, 235000, 24),
  ('rook-rally', 'coast-1-drift', 'Gull Point drift', 'points', false, 1, 110000, 25),
  ('rook-rally', 'coast-2-drift', 'Saltmarsh drift', 'points', false, 1, 265000, 26),
  ('rook-rally', 'coast-3-drift', 'Lantern Cliffs drift', 'points', false, 1, 265000, 27),
  ('rook-rally', 'peaks-1-drift', 'Cinder Pass drift', 'points', false, 1, 75000, 28),
  ('rook-rally', 'peaks-2-drift', 'Obsidian Steps drift', 'points', false, 1, 210000, 29),
  ('rook-rally', 'peaks-3-drift', 'The Caldera drift', 'points', false, 1, 245000, 30),
  -- Its rallies, all three stages of a region on one clock: no faster than the three stages above.
  ('rook-rally', 'forest-rally', 'Forest rally', 'time', true, 242000, 5400000, 31),
  ('rook-rally', 'desert-rally', 'Desert rally', 'time', true, 246000, 5400000, 32),
  ('rook-rally', 'snow-rally', 'Snow rally', 'time', true, 228000, 5400000, 33),
  ('rook-rally', 'coast-rally', 'Coast rally', 'time', true, 256000, 5400000, 34),
  ('rook-rally', 'peaks-rally', 'Peaks rally', 'time', true, 212000, 5400000, 35)
on conflict (game, board) do update set
  label = excluded.label, unit = excluded.unit, lowest_wins = excluded.lowest_wins,
  min_value = excluded.min_value, max_value = excluded.max_value, position = excluded.position;
