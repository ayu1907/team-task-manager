# Team Task Manager

A full-stack project and task management app for the assignment brief. It includes authentication, role-based access control, team projects, task assignment, status tracking, and a dashboard for totals, progress, and overdue work.

## Features

- Signup and login with JWT sessions
- Password hashing with bcrypt
- Admin and Member roles
- Admin-only project creation and task creation
- Project membership relationships
- Task assignment to project members
- Member task status updates
- Dashboard cards for total, in-progress, complete, and overdue tasks
- PostgreSQL schema created automatically on startup
- Single Railway deployable Node app

## Tech Stack

- Node.js
- Express REST APIs
- PostgreSQL
- Vanilla HTML, CSS, and JavaScript frontend
- JWT, bcrypt, Zod validation

## Local Setup

1. Install dependencies:

```bash
npm install
```

2. Create `.env` from `.env.example` and set:

```bash
DATABASE_URL=postgresql://USER:PASSWORD@HOST:PORT/DATABASE
JWT_SECRET=replace-with-a-long-random-secret
PORT=3000
```

3. Run the app:

```bash
npm start
```

4. Open `http://localhost:3000`.

The first account created is always promoted to `admin`, so create that account first. Later signup can create either `member` or `admin` accounts for demo purposes.

## API Overview

- `POST /api/auth/signup`
- `POST /api/auth/login`
- `GET /api/users`
- `GET /api/projects`
- `POST /api/projects`
- `GET /api/projects/:id/members`
- `GET /api/tasks`
- `POST /api/tasks`
- `PATCH /api/tasks/:id/status`
- `GET /api/dashboard`

## Railway Deployment

1. Push this folder to a GitHub repository.
2. Create a new Railway project from that GitHub repo.
3. Add a Railway PostgreSQL database plugin.
4. In the web service variables, set:

```bash
DATABASE_URL=${{Postgres.DATABASE_URL}}
JWT_SECRET=<a long random secret>
NODE_ENV=production
```

5. Deploy. Railway will run `npm install` and `npm start`.

## Submission Checklist

- Live URL: add your Railway public URL here
- GitHub repo: add your repository URL here
- README: included
- Demo video: record a 2-5 minute walkthrough covering signup, login, admin project creation, team assignment, task creation, member status update, and dashboard progress
