const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const path = require("path");
const { URL } = require("url");

const port = Number(process.env.PORT || 3000);
const secret = process.env.JWT_SECRET || "local-dev-secret";
const dataFile = path.join(__dirname, "local-data.json");
const publicDir = path.join(__dirname, "public");

const initialData = {
  users: [],
  projects: [],
  projectMembers: [],
  tasks: [],
  counters: { users: 1, projects: 1, tasks: 1 }
};

function loadData() {
  if (!fs.existsSync(dataFile)) return structuredClone(initialData);
  return JSON.parse(fs.readFileSync(dataFile, "utf8"));
}

function saveData(data) {
  fs.writeFileSync(dataFile, JSON.stringify(data, null, 2));
}

const db = loadData();

function send(res, status, payload, headers = {}) {
  const body = typeof payload === "string" ? payload : JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": typeof payload === "string" ? "text/html; charset=utf-8" : "application/json",
    ...headers
  });
  res.end(body);
}

function bad(res, status, message) {
  send(res, status, { message });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) reject(new Error("Body too large."));
    });
    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(new Error("Invalid JSON."));
      }
    });
  });
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = stored.split(":");
  return hashPassword(password, salt) === `${salt}:${hash}`;
}

function signToken(user) {
  const payload = Buffer.from(JSON.stringify({
    id: user.id,
    role: user.role,
    email: user.email,
    name: user.name,
    exp: Date.now() + 7 * 24 * 60 * 60 * 1000
  })).toString("base64url");
  const signature = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

function verifyToken(token) {
  const [payload, signature] = String(token || "").split(".");
  const expected = crypto.createHmac("sha256", secret).update(payload || "").digest("base64url");
  if (!payload || signature !== expected) return null;
  const user = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  return user.exp > Date.now() ? user : null;
}

function dto(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    createdAt: user.created_at
  };
}

function requireUser(req, res) {
  const auth = req.headers.authorization || "";
  const user = verifyToken(auth.startsWith("Bearer ") ? auth.slice(7) : "");
  if (!user) bad(res, 401, "Authentication required.");
  return user;
}

function requireAdmin(user, res) {
  if (user.role !== "admin") {
    bad(res, 403, "Admin access required.");
    return false;
  }
  return true;
}

function hasProjectAccess(projectId, user) {
  return user.role === "admin" || db.projects.some((project) => project.id === projectId && project.owner_id === user.id)
    || db.projectMembers.some((member) => member.project_id === projectId && member.user_id === user.id);
}

function fullTasks(user) {
  return db.tasks
    .filter((task) => user.role === "admin" || task.assignee_id === user.id || hasProjectAccess(task.project_id, user))
    .map((task) => {
      const project = db.projects.find((item) => item.id === task.project_id);
      const assignee = db.users.find((item) => item.id === task.assignee_id);
      const creator = db.users.find((item) => item.id === task.created_by);
      return {
        ...task,
        project_name: project?.name || "",
        assignee_name: assignee?.name || "",
        creator_name: creator?.name || ""
      };
    })
    .sort((a, b) => a.due_date.localeCompare(b.due_date));
}

function projectList(user) {
  return db.projects
    .filter((project) => hasProjectAccess(project.id, user))
    .map((project) => {
      const tasks = db.tasks.filter((task) => task.project_id === project.id);
      const owner = db.users.find((item) => item.id === project.owner_id);
      return {
        ...project,
        owner_name: owner?.name || "",
        task_count: tasks.length,
        done_count: tasks.filter((task) => task.status === "done").length
      };
    });
}

function serveStatic(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const requested = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
  const filePath = path.normalize(path.join(publicDir, requested));

  if (!filePath.startsWith(publicDir) || !fs.existsSync(filePath)) {
    return send(res, 200, fs.readFileSync(path.join(publicDir, "index.html"), "utf8"));
  }

  const ext = path.extname(filePath);
  const types = { ".html": "text/html", ".css": "text/css", ".js": "application/javascript" };
  res.writeHead(200, { "Content-Type": `${types[ext] || "application/octet-stream"}; charset=utf-8` });
  fs.createReadStream(filePath).pipe(res);
}

async function route(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const method = req.method;

  if (!url.pathname.startsWith("/api/")) return serveStatic(req, res);

  if (method === "GET" && url.pathname === "/api/health") return send(res, 200, { ok: true });

  if (method === "POST" && url.pathname === "/api/auth/signup") {
    const body = await readBody(req);
    const email = String(body.email || "").trim().toLowerCase();
    if (!body.name || !email || String(body.password || "").length < 6) return bad(res, 400, "Name, valid email, and 6 character password are required.");
    if (db.users.some((user) => user.email === email)) return bad(res, 409, "An account with that email already exists.");
    const user = {
      id: db.counters.users++,
      name: String(body.name).trim(),
      email,
      password_hash: hashPassword(String(body.password)),
      role: db.users.length === 0 ? "admin" : body.role === "admin" ? "admin" : "member",
      created_at: new Date().toISOString()
    };
    db.users.push(user);
    saveData(db);
    return send(res, 201, { user: dto(user), token: signToken(user) });
  }

  if (method === "POST" && url.pathname === "/api/auth/login") {
    const body = await readBody(req);
    const user = db.users.find((item) => item.email === String(body.email || "").trim().toLowerCase());
    if (!user || !verifyPassword(String(body.password || ""), user.password_hash)) return bad(res, 401, "Invalid email or password.");
    return send(res, 200, { user: dto(user), token: signToken(user) });
  }

  const user = requireUser(req, res);
  if (!user) return;

  if (method === "GET" && url.pathname === "/api/users") return send(res, 200, db.users.map(dto));
  if (method === "GET" && url.pathname === "/api/projects") return send(res, 200, projectList(user));

  if (method === "POST" && url.pathname === "/api/projects") {
    if (!requireAdmin(user, res)) return;
    const body = await readBody(req);
    if (!body.name || String(body.name).trim().length < 2) return bad(res, 400, "Project name is required.");
    const project = {
      id: db.counters.projects++,
      name: String(body.name).trim(),
      description: String(body.description || "").trim(),
      owner_id: user.id,
      created_at: new Date().toISOString()
    };
    db.projects.push(project);
    const ids = [...new Set([user.id, ...(body.memberIds || []).map(Number)])];
    ids.filter((id) => db.users.some((item) => item.id === id)).forEach((id) => db.projectMembers.push({ project_id: project.id, user_id: id }));
    saveData(db);
    return send(res, 201, project);
  }

  const membersMatch = url.pathname.match(/^\/api\/projects\/(\d+)\/members$/);
  if (method === "GET" && membersMatch) {
    const projectId = Number(membersMatch[1]);
    if (!hasProjectAccess(projectId, user)) return bad(res, 404, "Project not found.");
    const members = db.projectMembers
      .filter((member) => member.project_id === projectId)
      .map((member) => db.users.find((item) => item.id === member.user_id))
      .filter(Boolean)
      .map(dto);
    return send(res, 200, members);
  }

  if (method === "GET" && url.pathname === "/api/tasks") return send(res, 200, fullTasks(user));

  if (method === "POST" && url.pathname === "/api/tasks") {
    if (!requireAdmin(user, res)) return;
    const body = await readBody(req);
    const projectId = Number(body.projectId);
    const assigneeId = Number(body.assigneeId);
    if (!body.title || !projectId || !assigneeId || !body.dueDate) return bad(res, 400, "Title, project, assignee, and due date are required.");
    if (!hasProjectAccess(projectId, user)) return bad(res, 404, "Project not found.");
    if (!db.projectMembers.some((member) => member.project_id === projectId && member.user_id === assigneeId)) return bad(res, 400, "Assignee must be a member of the selected project.");
    const task = {
      id: db.counters.tasks++,
      title: String(body.title).trim(),
      description: String(body.description || "").trim(),
      project_id: projectId,
      assignee_id: assigneeId,
      created_by: user.id,
      due_date: String(body.dueDate),
      status: ["todo", "in_progress", "done"].includes(body.status) ? body.status : "todo",
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };
    db.tasks.push(task);
    saveData(db);
    return send(res, 201, task);
  }

  const statusMatch = url.pathname.match(/^\/api\/tasks\/(\d+)\/status$/);
  if (method === "PATCH" && statusMatch) {
    const task = db.tasks.find((item) => item.id === Number(statusMatch[1]));
    if (!task) return bad(res, 404, "Task not found.");
    if (user.role !== "admin" && task.assignee_id !== user.id) return bad(res, 403, "You can only update tasks assigned to you.");
    const body = await readBody(req);
    if (!["todo", "in_progress", "done"].includes(body.status)) return bad(res, 400, "Invalid status.");
    task.status = body.status;
    task.updated_at = new Date().toISOString();
    saveData(db);
    return send(res, 200, task);
  }

  if (method === "GET" && url.pathname === "/api/dashboard") {
    const tasks = fullTasks(user);
    const today = new Date().toISOString().slice(0, 10);
    return send(res, 200, {
      summary: {
        total: tasks.length,
        todo: tasks.filter((task) => task.status === "todo").length,
        in_progress: tasks.filter((task) => task.status === "in_progress").length,
        done: tasks.filter((task) => task.status === "done").length,
        overdue: tasks.filter((task) => task.due_date < today && task.status !== "done").length
      },
      projectProgress: projectList(user).slice(0, 6).map((project) => ({
        id: project.id,
        name: project.name,
        total: project.task_count,
        done: project.done_count
      })),
      upcoming: tasks.filter((task) => task.status !== "done").slice(0, 5)
    });
  }

  return bad(res, 404, "Not found.");
}

http.createServer((req, res) => {
  route(req, res).catch((error) => {
    console.error(error);
    bad(res, 500, error.message || "Something went wrong.");
  });
}).listen(port, () => {
  console.log(`Team Task Manager local server running at http://localhost:${port}`);
});
