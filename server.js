require("dotenv").config();

const path = require("path");
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { Pool } = require("pg");
const { z } = require("zod");

const app = express();
const port = process.env.PORT || 3000;
const jwtSecret = process.env.JWT_SECRET || "dev-secret-change-before-deploy";

if (!process.env.DATABASE_URL) {
  console.warn("DATABASE_URL is not set. Configure a PostgreSQL database before running the app.");
} else {
  const maskedUrl = process.env.DATABASE_URL.replace(/:\/\/([^:]+):([^@]+)@/, "://$1:****@");
  console.log(`DATABASE_URL: ${maskedUrl}`);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL && !process.env.DATABASE_URL.includes("localhost")
    ? { rejectUnauthorized: false }
    : false,
  connectionTimeoutMillis: 10000
});

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com"],
      connectSrc: ["'self'"],
      imgSrc: ["'self'", "data:", "https://images.unsplash.com"]
    }
  }
}));
app.use(cors());
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const signupSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().max(160).transform((value) => value.toLowerCase()),
  password: z.string().min(6).max(120),
  role: z.enum(["admin", "member"]).default("member")
});

const loginSchema = z.object({
  email: z.string().trim().email().transform((value) => value.toLowerCase()),
  password: z.string().min(1)
});

const projectSchema = z.object({
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(1000).optional().default(""),
  memberIds: z.array(z.number().int().positive()).optional().default([])
});

const taskSchema = z.object({
  title: z.string().trim().min(2).max(160),
  description: z.string().trim().max(1500).optional().default(""),
  projectId: z.number().int().positive(),
  assigneeId: z.number().int().positive(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  status: z.enum(["todo", "in_progress", "done"]).default("todo")
});

const statusSchema = z.object({
  status: z.enum(["todo", "in_progress", "done"])
});

function signToken(user) {
  return jwt.sign(
    { id: user.id, role: user.role, email: user.email, name: user.name },
    jwtSecret,
    { expiresIn: "7d" }
  );
}

function userDto(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    createdAt: user.created_at
  };
}

async function query(text, params = []) {
  const result = await pool.query(text, params);
  return result;
}

async function initDb() {
  console.log("initDb: acquiring database connection...");
  const client = await pool.connect();
  console.log("initDb: connection acquired, running migrations...");

  try {
    console.log("initDb: creating table 'users'...");
    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        name VARCHAR(80) NOT NULL,
        email VARCHAR(160) NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role VARCHAR(20) NOT NULL CHECK (role IN ('admin', 'member')),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    console.log("initDb: table 'users' OK");

    console.log("initDb: creating table 'projects'...");
    await client.query(`
      CREATE TABLE IF NOT EXISTS projects (
        id SERIAL PRIMARY KEY,
        name VARCHAR(120) NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    console.log("initDb: table 'projects' OK");

    console.log("initDb: creating table 'project_members'...");
    await client.query(`
      CREATE TABLE IF NOT EXISTS project_members (
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        PRIMARY KEY (project_id, user_id)
      );
    `);
    console.log("initDb: table 'project_members' OK");

    console.log("initDb: creating table 'tasks'...");
    await client.query(`
      CREATE TABLE IF NOT EXISTS tasks (
        id SERIAL PRIMARY KEY,
        title VARCHAR(160) NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        assignee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
        created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        due_date DATE NOT NULL,
        status VARCHAR(20) NOT NULL CHECK (status IN ('todo', 'in_progress', 'done')) DEFAULT 'todo',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    console.log("initDb: table 'tasks' OK");

    console.log("initDb: all migrations complete");
  } finally {
    client.release();
  }
}

async function ensureProjectAccess(projectId, user) {
  const result = await query(`
    SELECT p.id
    FROM projects p
    LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = $2
    WHERE p.id = $1 AND ($3 = 'admin' OR p.owner_id = $2 OR pm.user_id IS NOT NULL)
  `, [projectId, user.id, user.role]);
  return result.rowCount > 0;
}

function authenticate(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;

  if (!token) {
    return res.status(401).json({ message: "Authentication required." });
  }

  try {
    req.user = jwt.verify(token, jwtSecret);
    return next();
  } catch {
    return res.status(401).json({ message: "Invalid or expired session." });
  }
}

function requireAdmin(req, res, next) {
  if (req.user.role !== "admin") {
    return res.status(403).json({ message: "Admin access required." });
  }
  return next();
}

app.get("/api/health", asyncHandler(async (_req, res) => {
  const start = Date.now();
  await query("SELECT 1");
  const latencyMs = Date.now() - start;
  res.json({ ok: true, database: "connected", latencyMs });
}));

app.post("/api/auth/signup", asyncHandler(async (req, res) => {
  const data = signupSchema.parse(req.body);
  const existing = await query("SELECT id FROM users WHERE email = $1", [data.email]);

  if (existing.rowCount > 0) {
    return res.status(409).json({ message: "An account with that email already exists." });
  }

  const userCount = await query("SELECT COUNT(*)::int AS count FROM users");
  const role = userCount.rows[0].count === 0 ? "admin" : data.role;
  const passwordHash = await bcrypt.hash(data.password, 12);

  const created = await query(
    "INSERT INTO users (name, email, password_hash, role) VALUES ($1, $2, $3, $4) RETURNING id, name, email, role, created_at",
    [data.name, data.email, passwordHash, role]
  );
  const user = created.rows[0];

  res.status(201).json({ user: userDto(user), token: signToken(user) });
}));

app.post("/api/auth/login", asyncHandler(async (req, res) => {
  const data = loginSchema.parse(req.body);
  const result = await query("SELECT * FROM users WHERE email = $1", [data.email]);
  const user = result.rows[0];

  if (!user || !(await bcrypt.compare(data.password, user.password_hash))) {
    return res.status(401).json({ message: "Invalid email or password." });
  }

  res.json({ user: userDto(user), token: signToken(user) });
}));

app.get("/api/users", authenticate, asyncHandler(async (_req, res) => {
  const result = await query("SELECT id, name, email, role, created_at FROM users ORDER BY name ASC");
  res.json(result.rows.map(userDto));
}));

app.get("/api/projects", authenticate, asyncHandler(async (req, res) => {
  const result = await query(`
    SELECT p.*,
      u.name AS owner_name,
      COUNT(DISTINCT t.id)::int AS task_count,
      COUNT(DISTINCT t.id) FILTER (WHERE t.status = 'done')::int AS done_count
    FROM projects p
    JOIN users u ON u.id = p.owner_id
    LEFT JOIN project_members pm ON pm.project_id = p.id
    LEFT JOIN tasks t ON t.project_id = p.id
    WHERE $2 = 'admin' OR p.owner_id = $1 OR pm.user_id = $1
    GROUP BY p.id, u.name
    ORDER BY p.created_at DESC
  `, [req.user.id, req.user.role]);
  res.json(result.rows);
}));

app.post("/api/projects", authenticate, requireAdmin, asyncHandler(async (req, res) => {
  const data = projectSchema.parse(req.body);
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const created = await client.query(
      "INSERT INTO projects (name, description, owner_id) VALUES ($1, $2, $3) RETURNING *",
      [data.name, data.description, req.user.id]
    );
    const project = created.rows[0];
    const memberIds = [...new Set([req.user.id, ...data.memberIds])];

    for (const userId of memberIds) {
      await client.query(
        "INSERT INTO project_members (project_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
        [project.id, userId]
      );
    }

    await client.query("COMMIT");
    res.status(201).json(project);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));

app.get("/api/projects/:id/members", authenticate, asyncHandler(async (req, res) => {
  const projectId = Number(req.params.id);
  if (!(await ensureProjectAccess(projectId, req.user))) {
    return res.status(404).json({ message: "Project not found." });
  }

  const result = await query(`
    SELECT u.id, u.name, u.email, u.role, u.created_at
    FROM project_members pm
    JOIN users u ON u.id = pm.user_id
    WHERE pm.project_id = $1
    ORDER BY u.name ASC
  `, [projectId]);
  res.json(result.rows.map(userDto));
}));

app.post("/api/tasks", authenticate, requireAdmin, asyncHandler(async (req, res) => {
  const data = taskSchema.parse(req.body);
  const access = await ensureProjectAccess(data.projectId, req.user);

  if (!access) {
    return res.status(404).json({ message: "Project not found." });
  }

  const member = await query(
    "SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2",
    [data.projectId, data.assigneeId]
  );

  if (member.rowCount === 0) {
    return res.status(400).json({ message: "Assignee must be a member of the selected project." });
  }

  const created = await query(`
    INSERT INTO tasks (title, description, project_id, assignee_id, created_by, due_date, status)
    VALUES ($1, $2, $3, $4, $5, $6, $7)
    RETURNING *
  `, [data.title, data.description, data.projectId, data.assigneeId, req.user.id, data.dueDate, data.status]);

  res.status(201).json(created.rows[0]);
}));

app.get("/api/tasks", authenticate, asyncHandler(async (req, res) => {
  const result = await query(`
    SELECT t.*,
      p.name AS project_name,
      assignee.name AS assignee_name,
      creator.name AS creator_name
    FROM tasks t
    JOIN projects p ON p.id = t.project_id
    JOIN users assignee ON assignee.id = t.assignee_id
    JOIN users creator ON creator.id = t.created_by
    LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = $1
    WHERE $2 = 'admin' OR t.assignee_id = $1 OR pm.user_id = $1
    ORDER BY t.due_date ASC, t.created_at DESC
  `, [req.user.id, req.user.role]);
  res.json(result.rows);
}));

app.patch("/api/tasks/:id/status", authenticate, asyncHandler(async (req, res) => {
  const taskId = Number(req.params.id);
  const data = statusSchema.parse(req.body);
  const current = await query(`
    SELECT t.*, p.owner_id
    FROM tasks t
    JOIN projects p ON p.id = t.project_id
    WHERE t.id = $1
  `, [taskId]);
  const task = current.rows[0];

  if (!task) {
    return res.status(404).json({ message: "Task not found." });
  }

  const canUpdate = req.user.role === "admin" || task.assignee_id === req.user.id;
  if (!canUpdate) {
    return res.status(403).json({ message: "You can only update tasks assigned to you." });
  }

  const updated = await query(
    "UPDATE tasks SET status = $1, updated_at = NOW() WHERE id = $2 RETURNING *",
    [data.status, taskId]
  );
  res.json(updated.rows[0]);
}));

app.get("/api/dashboard", authenticate, asyncHandler(async (req, res) => {
  const taskFilter = req.user.role === "admin" ? "" : "WHERE t.assignee_id = $1";
  const params = req.user.role === "admin" ? [] : [req.user.id];

  const [summary, projectProgress, upcoming] = await Promise.all([
    query(`
      SELECT
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE status = 'todo')::int AS todo,
        COUNT(*) FILTER (WHERE status = 'in_progress')::int AS in_progress,
        COUNT(*) FILTER (WHERE status = 'done')::int AS done,
        COUNT(*) FILTER (WHERE due_date < CURRENT_DATE AND status <> 'done')::int AS overdue
      FROM tasks t
      ${taskFilter}
    `, params),
    query(`
      SELECT p.id, p.name,
        COUNT(t.id)::int AS total,
        COUNT(t.id) FILTER (WHERE t.status = 'done')::int AS done
      FROM projects p
      LEFT JOIN tasks t ON t.project_id = p.id
      LEFT JOIN project_members pm ON pm.project_id = p.id
      WHERE $2 = 'admin' OR p.owner_id = $1 OR pm.user_id = $1
      GROUP BY p.id
      ORDER BY p.created_at DESC
      LIMIT 6
    `, [req.user.id, req.user.role]),
    query(`
      SELECT t.id, t.title, t.due_date, t.status, p.name AS project_name
      FROM tasks t
      JOIN projects p ON p.id = t.project_id
      LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = $1
      WHERE ($2 = 'admin' OR t.assignee_id = $1 OR pm.user_id = $1) AND t.status <> 'done'
      ORDER BY t.due_date ASC
      LIMIT 5
    `, [req.user.id, req.user.role])
  ]);

  res.json({
    summary: summary.rows[0],
    projectProgress: projectProgress.rows,
    upcoming: upcoming.rows
  });
}));

app.get("*", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.use((error, _req, res, _next) => {
  if (error instanceof z.ZodError) {
    return res.status(400).json({ message: "Validation failed.", issues: error.issues });
  }

  if (error.code === "23503") {
    return res.status(400).json({ message: "Related record was not found." });
  }

  console.error(error);
  return res.status(500).json({ message: "Something went wrong." });
});

console.log("Starting Team Task Manager...");
console.log(`initDb: starting database initialization...`);
initDb()
  .then(() => {
    console.log("initDb: database initialization succeeded");
    app.listen(port, () => console.log(`Team Task Manager running on port ${port}`));
  })
  .catch((error) => {
    console.error("initDb: database initialization FAILED");
    console.error(`initDb: error message: ${error.message}`);
    console.error(`initDb: error code: ${error.code ?? "N/A"}`);
    console.error("initDb: full error:", error);
    process.exit(1);
  });
