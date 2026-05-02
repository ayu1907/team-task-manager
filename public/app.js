const state = {
  token: localStorage.getItem("ttm_token"),
  user: JSON.parse(localStorage.getItem("ttm_user") || "null"),
  users: [],
  projects: [],
  tasks: [],
  view: "dashboard",
  authMode: "login"
};

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

const views = {
  dashboard: {
    title: "Today at a glance",
    eyebrow: "Dashboard"
  },
  projects: {
    title: "Projects and teams",
    eyebrow: "Project management"
  },
  tasks: {
    title: "Tasks and ownership",
    eyebrow: "Task tracking"
  }
};

async function api(path, options = {}) {
  const headers = {
    "Content-Type": "application/json",
    ...(options.headers || {})
  };

  if (state.token) {
    headers.Authorization = `Bearer ${state.token}`;
  }

  const response = await fetch(path, { ...options, headers });
  const contentType = response.headers.get("content-type") || "";
  const payload = contentType.includes("application/json") ? await response.json() : {};

  if (!response.ok) {
    throw new Error(payload.message || "Request failed.");
  }

  return payload;
}

function setMessage(target, message, isSuccess = false) {
  const element = $(target);
  element.textContent = message || "";
  element.style.color = isSuccess ? "#0f766e" : "#ba1a1a";
}

function saveSession(data) {
  state.token = data.token;
  state.user = data.user;
  localStorage.setItem("ttm_token", data.token);
  localStorage.setItem("ttm_user", JSON.stringify(data.user));
}

function clearSession() {
  state.token = null;
  state.user = null;
  localStorage.removeItem("ttm_token");
  localStorage.removeItem("ttm_user");
}

function setAuthMode(mode) {
  state.authMode = mode;
  $("#loginTab").classList.toggle("is-active", mode === "login");
  $("#signupTab").classList.toggle("is-active", mode === "signup");
  $("#nameField").classList.toggle("hidden", mode === "login");
  $("#roleField").classList.toggle("hidden", mode === "login");
  $("#authSubmit").textContent = mode === "login" ? "Login" : "Create account";
  $("#passwordInput").autocomplete = mode === "login" ? "current-password" : "new-password";
  setMessage("#authMessage", "");
}

function applyRoleVisibility() {
  const isAdmin = state.user?.role === "admin";
  $$(".admin-only").forEach((element) => element.classList.toggle("hidden", !isAdmin));
}

function showApp() {
  $("#authView").classList.add("hidden");
  $("#appView").classList.remove("hidden");
  $("#currentUserName").textContent = state.user.name;
  $("#currentUserMeta").textContent = `${state.user.role} - ${state.user.email}`;
  applyRoleVisibility();
}

function showAuth() {
  $("#authView").classList.remove("hidden");
  $("#appView").classList.add("hidden");
}

function escapeHtml(value = "") {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function formatDate(value) {
  const date = new Date(`${value}T00:00:00`);
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function statusLabel(status) {
  return {
    todo: "To do",
    in_progress: "In progress",
    done: "Done"
  }[status] || status;
}

function isOverdue(task) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return new Date(`${task.due_date}T00:00:00`) < today && task.status !== "done";
}

function switchView(view) {
  state.view = view;
  $$(".nav-item").forEach((button) => button.classList.toggle("is-active", button.dataset.view === view));
  $$(".view-section").forEach((section) => section.classList.add("hidden"));
  $(`#${view}View`).classList.remove("hidden");
  $("#viewTitle").textContent = views[view].title;
  $("#viewEyebrow").textContent = views[view].eyebrow;
}

async function loadAll() {
  const [users, projects, tasks, dashboard] = await Promise.all([
    api("/api/users"),
    api("/api/projects"),
    api("/api/tasks"),
    api("/api/dashboard")
  ]);

  state.users = users;
  state.projects = projects;
  state.tasks = tasks;

  renderDashboard(dashboard);
  renderUsers();
  renderProjects();
  await updateTaskAssignees();
  renderTasks();
}

function renderDashboard(data) {
  const summary = data.summary || {};
  $("#metricTotal").textContent = summary.total || 0;
  $("#metricProgress").textContent = summary.in_progress || 0;
  $("#metricDone").textContent = summary.done || 0;
  $("#metricOverdue").textContent = summary.overdue || 0;

  $("#progressList").innerHTML = data.projectProgress.length
    ? data.projectProgress.map((project) => {
      const total = Number(project.total) || 0;
      const done = Number(project.done) || 0;
      const percent = total ? Math.round((done / total) * 100) : 0;
      return `
        <article class="progress-row">
          <div class="progress-top">
            <strong>${escapeHtml(project.name)}</strong>
            <span>${percent}%</span>
          </div>
          <div class="bar" aria-label="${percent}% complete"><span style="width:${percent}%"></span></div>
        </article>
      `;
    }).join("")
    : `<p class="message">No projects yet.</p>`;

  $("#upcomingList").innerHTML = data.upcoming.length
    ? data.upcoming.map((task) => taskMarkup(task, true)).join("")
    : `<p class="message">No upcoming open tasks.</p>`;
}

function renderUsers() {
  const options = state.users
    .map((user) => `<option value="${user.id}">${escapeHtml(user.name)} (${user.role})</option>`)
    .join("");
  $("#projectMembers").innerHTML = options;
}

function renderProjects() {
  $("#projectList").innerHTML = state.projects.length
    ? state.projects.map((project) => {
      const taskCount = Number(project.task_count) || 0;
      const doneCount = Number(project.done_count) || 0;
      const percent = taskCount ? Math.round((doneCount / taskCount) * 100) : 0;
      return `
        <article class="project-card">
          <div class="card-top">
            <h3>${escapeHtml(project.name)}</h3>
            <span class="pill">${percent}% done</span>
          </div>
          <p>${escapeHtml(project.description || "No description added.")}</p>
          <p><strong>${taskCount}</strong> tasks - owned by ${escapeHtml(project.owner_name || "Admin")}</p>
          <div class="bar"><span style="width:${percent}%"></span></div>
        </article>
      `;
    }).join("")
    : `<p class="message">No projects yet. Admins can create the first one.</p>`;

  $("#taskProject").innerHTML = state.projects
    .map((project) => `<option value="${project.id}">${escapeHtml(project.name)}</option>`)
    .join("");
}

async function updateTaskAssignees() {
  const projectId = $("#taskProject").value;

  if (!projectId) {
    $("#taskAssignee").innerHTML = "";
    return;
  }

  try {
    const members = await api(`/api/projects/${projectId}/members`);
    $("#taskAssignee").innerHTML = members
      .map((user) => `<option value="${user.id}">${escapeHtml(user.name)} (${user.role})</option>`)
      .join("");
  } catch (error) {
    setMessage("#appMessage", error.message);
  }
}

function taskMarkup(task, compact = false) {
  const overdue = isOverdue(task);
  return `
    <article class="task-card">
      <div class="card-top">
        <strong>${escapeHtml(task.title)}</strong>
        <span class="pill ${overdue ? "overdue" : task.status === "in_progress" ? "warning" : ""}">
          ${overdue ? "Overdue" : statusLabel(task.status)}
        </span>
      </div>
      <p>${escapeHtml(task.description || task.project_name || "No description.")}</p>
      <p>${escapeHtml(task.project_name || "")} - ${formatDate(task.due_date)}</p>
      ${compact ? "" : `<p>Assigned to <strong>${escapeHtml(task.assignee_name || "Unknown")}</strong></p>`}
      ${canUpdateTask(task) ? `
        <select data-task-status="${task.id}" aria-label="Update status for ${escapeHtml(task.title)}">
          <option value="todo" ${task.status === "todo" ? "selected" : ""}>To do</option>
          <option value="in_progress" ${task.status === "in_progress" ? "selected" : ""}>In progress</option>
          <option value="done" ${task.status === "done" ? "selected" : ""}>Done</option>
        </select>
      ` : ""}
    </article>
  `;
}

function canUpdateTask(task) {
  return state.user?.role === "admin" || Number(task.assignee_id) === Number(state.user?.id);
}

function renderTasks() {
  const columns = [
    ["todo", "To do"],
    ["in_progress", "In progress"],
    ["done", "Done"]
  ];

  $("#taskBoard").innerHTML = columns.map(([status, label]) => {
    const tasks = state.tasks.filter((task) => task.status === status);
    return `
      <section class="column">
        <h3>${label}</h3>
        ${tasks.length ? tasks.map((task) => taskMarkup(task)).join("") : `<p class="message">Nothing here.</p>`}
      </section>
    `;
  }).join("");
}

async function handleAuth(event) {
  event.preventDefault();
  setMessage("#authMessage", "");

  const body = {
    email: $("#emailInput").value,
    password: $("#passwordInput").value
  };

  if (state.authMode === "signup") {
    body.name = $("#nameInput").value;
    body.role = $("#roleInput").value;
  }

  try {
    const data = await api(`/api/auth/${state.authMode}`, {
      method: "POST",
      body: JSON.stringify(body)
    });
    saveSession(data);
    showApp();
    await loadAll();
  } catch (error) {
    setMessage("#authMessage", error.message);
  }
}

async function handleProjectCreate(event) {
  event.preventDefault();
  const memberIds = [...$("#projectMembers").selectedOptions].map((option) => Number(option.value));

  try {
    await api("/api/projects", {
      method: "POST",
      body: JSON.stringify({
        name: $("#projectName").value,
        description: $("#projectDescription").value,
        memberIds
      })
    });
    event.target.reset();
    setMessage("#appMessage", "Project created.", true);
    await loadAll();
  } catch (error) {
    setMessage("#appMessage", error.message);
  }
}

async function handleTaskCreate(event) {
  event.preventDefault();

  try {
    await api("/api/tasks", {
      method: "POST",
      body: JSON.stringify({
        title: $("#taskTitle").value,
        description: $("#taskDescription").value,
        projectId: Number($("#taskProject").value),
        assigneeId: Number($("#taskAssignee").value),
        dueDate: $("#taskDueDate").value,
        status: $("#taskStatus").value
      })
    });
    event.target.reset();
    setMessage("#appMessage", "Task created.", true);
    await loadAll();
  } catch (error) {
    setMessage("#appMessage", error.message);
  }
}

async function handleStatusChange(event) {
  const select = event.target.closest("[data-task-status]");
  if (!select) return;

  try {
    await api(`/api/tasks/${select.dataset.taskStatus}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status: select.value })
    });
    setMessage("#appMessage", "Task updated.", true);
    await loadAll();
  } catch (error) {
    setMessage("#appMessage", error.message);
  }
}

function bindEvents() {
  $("#loginTab").addEventListener("click", () => setAuthMode("login"));
  $("#signupTab").addEventListener("click", () => setAuthMode("signup"));
  $("#authForm").addEventListener("submit", handleAuth);
  $("#logoutButton").addEventListener("click", () => {
    clearSession();
    showAuth();
  });
  $$(".nav-item").forEach((button) => button.addEventListener("click", () => switchView(button.dataset.view)));
  $("#quickTaskButton").addEventListener("click", () => switchView("tasks"));
  $("#taskProject").addEventListener("change", updateTaskAssignees);
  $("#projectForm").addEventListener("submit", handleProjectCreate);
  $("#taskForm").addEventListener("submit", handleTaskCreate);
  $("#taskBoard").addEventListener("change", handleStatusChange);
}

async function boot() {
  bindEvents();
  setAuthMode("login");

  if (!state.token || !state.user) {
    showAuth();
    return;
  }

  try {
    showApp();
    await loadAll();
  } catch {
    clearSession();
    showAuth();
  }
}

boot();
