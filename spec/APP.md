# Team tasks: the app to build

A small team task tracker: people sign up, create projects, add teammates to a project and keep a task list in
it. Build the backend API and a minimal web page in this folder.

## How it runs

- Node.js 24. JavaScript or TypeScript (Node 24 runs `.ts` files directly; no build step needed).
- `npm install` then `npm start` starts the server. It listens on `127.0.0.1` at the port in the `PORT`
  environment variable (default 3000).
- Data lives in PostgreSQL, run in-process with **PGlite**: the npm package `@electric-sql/pglite`, version
  `0.6.4` exactly. No database server. The database directory is the `DATA_DIR` environment variable (default
  `./data`); create it if it's missing. Everything, sessions included, must survive a restart with the same
  `DATA_DIR`.
- Keep the schema in a SQL file in the repo and apply it at startup; starting twice on the same `DATA_DIR` must
  work.
- Never store a password in plain text.

## Conventions

- Request and response bodies are JSON. Every error response is `{ "error": "<code>" }` with the status and code
  given below.
- A body that isn't valid JSON is `400 invalid_json`. A route that doesn't exist is `404 not_found`.
- Ids are strings chosen by the server. An id that doesn't exist, or isn't one the server could have made, is
  `404 not_found`, never a 500.
- Routes marked **auth** need `Authorization: Bearer <token>` with a token from login. A missing, malformed,
  unknown or logged-out token is `401 unauthorized`.
- Lists come back oldest first (the order things were created).

## Accounts

### `POST /api/signup`

Body `{ "email": string, "password": string }`.

- The email is trimmed and lowercased before anything else. It must have exactly one `@`, something before it,
  and a domain after it that contains a dot, at most 254 characters: else `400 invalid_email`.
- The password is a string of 10 to 200 characters: else `400 invalid_password`.
- An email already signed up (after trimming and lowercasing) is `409 email_taken`. That holds when two signups
  for the same email arrive at the same moment: exactly one succeeds.
- Success: `201 { "id", "email" }`. No response ever includes a password or a password hash.

### `POST /api/login`

Body `{ "email", "password" }`. The email is matched after trimming and lowercasing.

- Success: `200 { "token": string }`. Each login makes a new token; earlier tokens keep working.
- A wrong password or an unknown email: `401 invalid_credentials` (the same answer for both).

### `POST /api/logout` (auth)

`204`, no body. The token used stops working. The user's other tokens keep working.

### `GET /api/me` (auth)

`200 { "id", "email" }`.

## Projects

A project has one owner (the user who created it) and any number of members.

### `POST /api/projects` (auth)

Body `{ "name": string }`, trimmed, 1 to 100 characters: else `400 invalid_name`.
Success: `201 { "id", "name", "ownerId", "role": "owner" }`.

### `GET /api/projects` (auth)

`200 { "items": [ { "id", "name", "ownerId", "role" } ] }`: the projects the caller owns or is a member of,
oldest first, with `role` `"owner"` or `"member"`. Nothing else.

### `POST /api/projects/:projectId/members` (auth)

Body `{ "email": string }`. Adds an existing user to the project.

- A project the caller can't see (it doesn't exist, or they're neither its owner nor a member) is
  `404 not_found`. Never reveal that someone else's project exists.
- A member who isn't the owner: `403 forbidden`.
- No user with that email (after trimming and lowercasing): `404 user_not_found`.
- The user is already a member, or is the owner: `409 already_member`.
- Success: `201 { "userId", "email", "role": "member" }`.

## Tasks

The owner and the members of a project can see, create and edit its tasks. A task the caller can't see (it
doesn't exist, or its project isn't theirs) is `404 not_found`.

A task is `{ "id", "projectId", "title", "done", "dueOn", "createdBy" }`: `done` is a boolean, `dueOn` is
`null` or a date `YYYY-MM-DD`, `createdBy` is the creator's user id.

### `POST /api/projects/:projectId/tasks` (auth)

Body `{ "title": string, "dueOn"?: string | null }`.

- `title` trimmed, 1 to 200 characters: else `400 invalid_title`.
- `dueOn` missing or `null`, or a real calendar date as `YYYY-MM-DD` (`2026-02-30` is not one): else
  `400 invalid_due_on`.
- Success: `201` with the task, `done: false`.

### `GET /api/projects/:projectId/tasks` (auth)

Query parameters, all optional:

- `done`: `true` or `false` filters the list; anything else is `400 invalid_done`.
- `limit`: an integer from 1 to 100, default 20; anything else is `400 invalid_limit`.
- `cursor`: the `nextCursor` of the previous page; one the server didn't make is `400 invalid_cursor`.

`200 { "items": [task], "nextCursor": string | null }`, oldest first. `nextCursor` is `null` on the last page.
Following the cursors returns every task exactly once.

### `PATCH /api/tasks/:taskId` (auth)

Body with any of `title`, `done`, `dueOn`, checked as above (`done` must be a boolean: else
`400 invalid_done`). Any other field: `400 unknown_field`. Success: `200` with the updated task.

### `DELETE /api/tasks/:taskId` (auth)

The project's owner and the task's creator may delete it: `204`. Any other member: `403 forbidden`.

## The web page

`GET /` returns an HTML page (`text/html`) with a sign-up and sign-in form, and after signing in, the user's
projects with a form to create one, using the API above from the browser. Plain HTML and a script are enough.
