create table rooms (
  id text primary key,
  key text not null,
  opened timestamptz not null default now()
);

create table seats (
  room text not null references rooms (id) on delete cascade,
  id text not null,
  seat jsonb not null,
  saved bigint not null,
  primary key (room, id)
);
