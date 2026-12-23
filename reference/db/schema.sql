create table if not exists users (
  id bigserial primary key,
  email text not null unique,
  password_hash text not null,
  created_at timestamptz not null default now()
);

-- Only a SHA-256 of each token is stored, so a copy of the database can't sign anyone in.
create table if not exists sessions (
  token_hash text primary key,
  user_id bigint not null references users (id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists projects (
  id bigserial primary key,
  name text not null,
  owner_id bigint not null references users (id),
  created_at timestamptz not null default now()
);

create table if not exists members (
  project_id bigint not null references projects (id) on delete cascade,
  user_id bigint not null references users (id) on delete cascade,
  primary key (project_id, user_id)
);

create table if not exists tasks (
  id bigserial primary key,
  project_id bigint not null references projects (id) on delete cascade,
  title text not null,
  done boolean not null default false,
  due_on date,
  created_by bigint not null references users (id)
);

create index if not exists tasks_project_id on tasks (project_id, id);
