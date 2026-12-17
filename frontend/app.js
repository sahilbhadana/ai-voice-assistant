"use strict";

// ---------- Small helpers ----------

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

const storage = {
  get(key, fallback = null, area = localStorage) {
    try {
      const raw = area.getItem(key);
      return raw === null ? fallback : JSON.parse(raw);
    } catch {
      return fallback;
    }
  },
  set(key, value, area = localStorage) {
    try { area.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ }
  },
  remove(key, area = localStorage) {
    try { area.removeItem(key); } catch { /* storage unavailable */ }
  },
};

function isoDate(date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

function addDays(days) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return isoDate(date);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function prettyDate(value) {
  if (!value || !/^\d{4}-\d{2}-\d{2}/.test(value)) return value || "";
  const [y, m, d] = value.slice(0, 10).split("-").map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

function shortDate(value) {
  const [, m, d] = value.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]}`;
}

function prettyDateTime(value) {
  if (!value) return "";
  // The API stores naive UTC timestamps; mark them as UTC so they display in local time.
  const hasZone = /(Z|[+-]\d{2}:?\d{2})$/.test(value);
  const date = new Date(hasZone ? value : `${value}Z`);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function capitalize(text) {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "";
}

function appointmentNumber(id) {
  return Number(String(id).replace(/^APT-/, ""));
}

let toastTimer;
function toast(message) {
  const node = $("#toast");
  node.textContent = message;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { node.hidden = true; }, 3200);
}

function setMsg(node, text, kind = "") {
  node.textContent = text || "";
  node.className = `form-msg ${kind}`;
}

// ---------- API client ----------

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

function describeDetail(detail) {
  if (!detail) return null;
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) {
    return detail.map((item) => {
      const field = Array.isArray(item.loc) ? item.loc.filter((part) => part !== "body").join(".") : "";
      return field ? `${field}: ${item.msg}` : item.msg;
    }).join("; ");
  }
  if (typeof detail === "object") return detail.error || detail.message || JSON.stringify(detail);
  return String(detail);
}

async function api(path, { method = "GET", body, auth = true } = {}) {
  const headers = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (auth && state.token) headers.Authorization = `Bearer ${state.token}`;

  let response;
  try {
    response = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError("Cannot reach the API server. Is uvicorn running?", 0);
  }

  let data = null;
  const text = await response.text();
  if (text) {
    try { data = JSON.parse(text); } catch { data = { detail: text }; }
  }

  if (!response.ok) {
    if (response.status === 401 && auth && state.token) signOut({ quiet: true });
    const message = describeDetail(data && data.detail) || `Request failed (${response.status})`;
    throw new ApiError(message, response.status);
  }
  return data;
}

// ---------- State ----------

const state = {
  token: storage.get("aa.token"),
  user: storage.get("aa.user"),
  doctors: [],
  view: "chat",
  chat: {
    sessionId: storage.get("aa.chat.session", null, sessionStorage),
    messages: storage.get("aa.chat.messages", [], sessionStorage),
    busy: false,
  },
  book: { spec: null, date: addDays(3), time: null, doctorName: null },
};

const ROLE_LABELS = {
  admin: "Admin",
  receptionist: "Receptionist",
  doctor: "Doctor",
  patient: "Patient",
  analyst: "Analyst",
};

function hasRole(...roles) {
  return Boolean(state.user && roles.includes(state.user.role));
}

// ---------- Auth ----------

function saveAuth(result) {
  state.token = result.access_token;
  state.user = result.user;
  storage.set("aa.token", state.token);
  storage.set("aa.user", state.user);
  renderAccount();
}

function signOut({ quiet = false } = {}) {
  state.token = null;
  state.user = null;
  storage.remove("aa.token");
  storage.remove("aa.user");
  renderAccount();
  if (!quiet) toast("Signed out");
}

function renderAccount() {
  const signedIn = Boolean(state.user);
  $("#user-chip").hidden = !signedIn;
  $("#signout-btn").hidden = !signedIn;
  $("#signin-btn").hidden = signedIn;
  if (signedIn) {
    $("#user-name").textContent = state.user.name || state.user.email;
    $("#user-role").textContent = ROLE_LABELS[state.user.role] || state.user.role;
    $("#user-avatar").textContent = (state.user.name || state.user.email || "?").trim().charAt(0).toUpperCase();
  }

  for (const link of $$(".sidenav a")) {
    const roles = link.dataset.roles;
    link.hidden = !(roles === "*" || (state.user && roles.split(",").includes(state.user.role)));
  }

  renderBookAccess();
  renderAppointmentsAccess();
  route();
}

async function refreshUser() {
  if (!state.token) return;
  try {
    const user = await api("/auth/me");
    state.user = user;
    storage.set("aa.user", user);
  } catch {
    /* api() already signs out on 401 */
  }
  renderAccount();
}

function openAuth(tab = "login") {
  switchAuthTab(tab);
  setMsg($("#login-msg"), "");
  setMsg($("#register-msg"), "");
  $("#auth-dialog").showModal();
}

function switchAuthTab(tab) {
  for (const button of $$("#auth-dialog .tab")) button.classList.toggle("active", button.dataset.tab === tab);
  $("#login-form").hidden = tab !== "login";
  $("#register-form").hidden = tab !== "register";
}

function initAuth() {
  $("#signin-btn").addEventListener("click", () => openAuth());
  $("#signout-btn").addEventListener("click", () => signOut());
  document.addEventListener("click", (event) => {
    const trigger = event.target.closest("[data-action='signin']");
    if (trigger) {
      event.preventDefault();
      openAuth();
    }
  });
  for (const button of $$("#auth-dialog .tab")) {
    button.addEventListener("click", () => switchAuthTab(button.dataset.tab));
  }

  $("#login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const msg = $("#login-msg");
    setMsg(msg, "Signing in…");
    try {
      const result = await api("/auth/login", {
        method: "POST",
        auth: false,
        body: { email: $("#li-email").value.trim(), password: $("#li-password").value },
      });
      saveAuth(result);
      $("#auth-dialog").close();
      $("#login-form").reset();
      toast(`Welcome back, ${result.user.name || result.user.email}`);
    } catch (error) {
      setMsg(msg, error.message, "error");
    }
  });

  $("#register-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const msg = $("#register-msg");
    setMsg(msg, "Creating account…");
    try {
      const result = await api("/auth/register", {
        method: "POST",
        auth: false,
        body: {
          name: $("#rg-name").value.trim(),
          email: $("#rg-email").value.trim(),
          password: $("#rg-password").value,
          role: $("#rg-role").value,
        },
      });
      saveAuth(result);
      $("#auth-dialog").close();
      $("#register-form").reset();
      toast(`Account created. Signed in as ${ROLE_LABELS[result.user.role] || result.user.role}.`);
    } catch (error) {
      setMsg(msg, error.message, "error");
    }
  });
}

// ---------- Routing ----------

const loaders = {
  book: () => loadSlots(),
  appointments: () => { if (hasRole("patient")) loadAppointments(); },
  analytics: () => loadAnalytics(),
  audit: () => loadAudit(),
};

function route() {
  let view = (location.hash || "#chat").slice(1);
  const link = $(`.sidenav a[data-view="${view}"]`);
  if (!link || link.hidden) view = "chat";
  const changed = view !== state.view;
  state.view = view;

  for (const section of $$(".view")) section.hidden = section.dataset.view !== view;
  for (const navLink of $$(".sidenav a")) navLink.classList.toggle("active", navLink.dataset.view === view);

  if (view === "chat") $("#composer-input").focus({ preventScroll: true });
  if (changed && loaders[view]) loaders[view]();
}

// ---------- Doctors ----------

async function loadDoctors() {
  try {
    const data = await api("/doctors", { auth: false });
    state.doctors = data.doctors || [];
  } catch {
    state.doctors = [];
  }
  renderSpecOptions();
}

function specializations() {
  return [...new Set(state.doctors.map((doctor) => doctor.specialization).filter(Boolean))];
}

function specForDoctorName(name) {
  const match = state.doctors.find((doctor) => doctor.name === name);
  return match ? match.specialization : null;
}

// ---------- Chat ----------

const LANGUAGE_PROMPT_MARK = "1. English";
const SPECIALIZATION_MARKS = ["specialization", "विशेषज्ञता"];
const PHONE_MARKS = ["phone number", "फोन नंबर"];

function newSessionId() {
  const random = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2)).slice(0, 8);
  return `web-${random}`;
}

function persistChat() {
  storage.set("aa.chat.session", state.chat.sessionId, sessionStorage);
  storage.set("aa.chat.messages", state.chat.messages.slice(-80), sessionStorage);
}

function startNewChat() {
  state.chat.sessionId = newSessionId();
  state.chat.messages = [{
    role: "bot",
    text: "Hi! I can book a doctor's appointment for you. Say hello to begin, then pick English or Hindi.",
    welcome: true,
  }];
  persistChat();
  renderChat();
}

function quickRepliesFor(message) {
  if (!message || message.role !== "bot") return [];
  if (message.welcome) return [{ label: "Hello", value: "Hello" }];
  const text = message.text || "";
  const data = message.data || {};

  if (text.includes(LANGUAGE_PROMPT_MARK)) {
    return [{ label: "English", value: "1" }, { label: "हिंदी", value: "2" }];
  }
  if (Array.isArray(data.suggested_slots) && data.suggested_slots.length) {
    const replies = data.suggested_slots.map((slot) => ({ label: slot, value: slot }));
    return replies;
  }
  if (Array.isArray(data.options) && data.options.length) {
    return data.options.map((option) => ({ label: capitalize(option), value: option }));
  }
  if (SPECIALIZATION_MARKS.some((mark) => text.toLowerCase().includes(mark))) {
    return specializations().map((spec) => ({ label: capitalize(spec), value: spec }));
  }
  if (PHONE_MARKS.some((mark) => text.toLowerCase().includes(mark))) {
    return [{ label: "Skip", value: "skip" }];
  }
  if (data.booking_result) {
    return [{ label: "Book another", value: "__new__" }];
  }
  return [];
}

function renderConfirmCard(result) {
  const appointment = result.appointment || {};
  return el("dl", { class: "confirm-card" },
    el("div", { class: "ok-row" },
      el("span", { text: "✓" }),
      el("span", { text: `Booked · ${result.appointment_id || ""}` })),
    el("dt", { text: "Doctor" }), el("dd", { text: appointment.doctor_name || "" }),
    el("dt", { text: "Date" }), el("dd", { text: prettyDate(appointment.appointment_date) }),
    el("dt", { text: "Time" }), el("dd", { text: appointment.appointment_time || "" }));
}

function botAvatar() {
  return el("span", { class: "bot-avatar", "aria-hidden": "true" },
    (() => {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", "M12 5v14M5 12h14");
      svg.append(path);
      return svg;
    })());
}

function renderChat() {
  $("#session-id").textContent = state.chat.sessionId;
  const list = $("#messages");
  list.replaceChildren();

  for (const message of state.chat.messages) {
    const bubble = el("div", { class: "bubble" }, message.text);
    if (message.data && message.data.booking_result) bubble.append(renderConfirmCard(message.data.booking_result));
    const row = el("div", { class: `msg ${message.role}${message.error ? " error" : ""}` },
      message.role === "bot" ? botAvatar() : null,
      bubble);
    list.append(row);
  }

  if (state.chat.busy) {
    list.append(el("div", { class: "msg bot typing" }, botAvatar(),
      el("div", { class: "bubble", "aria-label": "Assistant is typing" }, el("i"), el("i"), el("i"))));
  }

  const replies = $("#quick-replies");
  replies.replaceChildren();
  const last = state.chat.messages[state.chat.messages.length - 1];
  if (!state.chat.busy) {
    for (const reply of quickRepliesFor(last)) {
      replies.append(el("button", {
        class: "chip",
        type: "button",
        text: reply.label,
        onclick: () => (reply.value === "__new__" ? startNewChat() : sendChat(reply.value)),
      }));
    }
  }

  $("#send-btn").disabled = state.chat.busy;
  list.scrollTop = list.scrollHeight;
}

async function sendChat(text) {
  const message = text.trim();
  if (!message || state.chat.busy) return;

  state.chat.messages.push({ role: "user", text: message });
  state.chat.busy = true;
  renderChat();

  try {
    const data = await api("/chat", {
      method: "POST",
      auth: false,
      body: { session_id: state.chat.sessionId, text: message },
    });
    let reply = data.response || "";
    if (data.follow_up) reply += `\n${data.follow_up}`;
    state.chat.messages.push({ role: "bot", text: reply, data });
  } catch (error) {
    const hint = error.status >= 500
      ? "The assistant could not answer. Check that Ollama is running (ollama run llama3) and the database is reachable."
      : error.message;
    state.chat.messages.push({ role: "bot", text: hint, error: true });
  } finally {
    state.chat.busy = false;
    persistChat();
    renderChat();
    $("#composer-input").focus({ preventScroll: true });
  }
}

function initChat() {
  if (!state.chat.sessionId || !state.chat.messages.length) startNewChat();
  else renderChat();

  $("#composer").addEventListener("submit", (event) => {
    event.preventDefault();
    const input = $("#composer-input");
    const text = input.value;
    input.value = "";
    sendChat(text);
  });
  $("#new-chat-btn").addEventListener("click", startNewChat);
}

// ---------- Book ----------

function renderSpecOptions() {
  const select = $("#book-spec");
  const specs = specializations();
  select.replaceChildren(...specs.map((spec) => el("option", { value: spec, text: capitalize(spec) })));
  if (!specs.length) {
    select.append(el("option", { value: "", text: "No doctors in the database" }));
  }
  if (state.book.spec && specs.includes(state.book.spec)) select.value = state.book.spec;
  state.book.spec = select.value || null;
  if (state.view === "book") loadSlots();
}

function renderBookAccess() {
  const canBook = hasRole("admin", "receptionist", "patient");
  $("#book-signin-notice").hidden = canBook;
  if (!state.user) {
    $("#book-signin-notice").innerHTML = "";
    $("#book-signin-notice").append(
      el("a", { href: "#", "data-action": "signin", text: "Sign in" }),
      " as a patient, receptionist or admin to book.");
  } else if (!canBook) {
    $("#book-signin-notice").textContent = `Your ${ROLE_LABELS[state.user.role]} account can view availability but cannot book.`;
  }
  for (const input of $$("#book-form input")) input.disabled = !canBook;

  if (state.user && state.user.role === "patient") {
    $("#bf-name").value = $("#bf-name").value || state.user.name || "";
    $("#bf-email").value = state.user.email;
    $("#bf-email").readOnly = true;
  } else {
    $("#bf-email").readOnly = false;
  }
  updateBookSummary();
}

function updateBookSummary() {
  const { spec, date, time, doctorName } = state.book;
  const summary = $("#book-summary");
  if (!time) {
    summary.textContent = "No time selected yet.";
  } else {
    summary.replaceChildren(
      el("strong", { text: doctorName || capitalize(spec) }),
      ` · ${capitalize(spec)}`, el("br"),
      el("strong", { text: `${prettyDate(date)} at ${time}` }));
  }
  const canBook = hasRole("admin", "receptionist", "patient");
  $("#book-submit").disabled = !(canBook && time);
}

let slotRequest = 0;
async function loadSlots() {
  const grid = $("#slot-grid");
  const doctorLine = $("#book-doctor");
  const { spec, date } = state.book;
  state.book.time = null;
  updateBookSummary();

  if (!spec) {
    grid.replaceChildren(el("p", { class: "empty", text: "Add doctors and slots to the database to start booking." }));
    doctorLine.textContent = "";
    return;
  }

  const requestId = ++slotRequest;
  grid.replaceChildren(el("p", { class: "empty", text: "Loading times…" }));
  try {
    const data = await api(`/availability?specialization=${encodeURIComponent(spec)}&date=${encodeURIComponent(date)}`, { auth: false });
    if (requestId !== slotRequest) return;
    state.book.doctorName = data.doctor_name;
    doctorLine.replaceChildren("With ", el("strong", { text: data.doctor_name }), ` on ${prettyDate(data.date)}`);
    if (!data.slots.length) {
      grid.replaceChildren(el("p", { class: "empty", text: "This doctor has no slots set up." }));
      return;
    }
    grid.replaceChildren(...data.slots.map((slot) => el("button", {
      class: "slot",
      type: "button",
      text: slot.time,
      disabled: !slot.is_available,
      "aria-pressed": "false",
      title: slot.is_available ? `Choose ${slot.time}` : `${slot.time} is taken`,
      onclick: (event) => {
        state.book.time = slot.time;
        for (const button of $$(".slot", grid)) {
          button.classList.toggle("picked", button === event.currentTarget);
          button.setAttribute("aria-pressed", String(button === event.currentTarget));
        }
        updateBookSummary();
      },
    })));
  } catch (error) {
    if (requestId !== slotRequest) return;
    doctorLine.textContent = "";
    grid.replaceChildren(el("p", { class: "empty", text: error.message }));
  }
}

function initBook() {
  $("#book-date").value = state.book.date;
  $("#book-date").min = isoDate(new Date());
  $("#book-spec").addEventListener("change", (event) => {
    state.book.spec = event.target.value;
    loadSlots();
  });
  $("#book-date").addEventListener("change", (event) => {
    if (!event.target.value) return;
    state.book.date = event.target.value;
    loadSlots();
  });

  $("#book-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const msg = $("#book-msg");
    const phone = $("#bf-phone").value.replace(/[\s-]/g, "");
    setMsg(msg, "Booking…");
    $("#book-submit").disabled = true;
    try {
      const result = await api("/book", {
        method: "POST",
        body: {
          patient_name: $("#bf-name").value.trim(),
          patient_email: $("#bf-email").value.trim(),
          patient_phone: phone || null,
          doctor_specialization: state.book.spec,
          date: state.book.date,
          time: state.book.time,
          consent_granted: $("#bf-consent").checked,
          consent_notes: $("#bf-consent").checked ? "Consent captured in web UI" : null,
        },
      });
      const appointment = result.appointment;
      setMsg(msg, `Booked ${result.appointment_id} with ${appointment.doctor_name} on ${prettyDate(appointment.appointment_date)} at ${appointment.appointment_time}.`, "ok");
      toast(`Appointment ${result.appointment_id} booked`);
      await loadSlots();
    } catch (error) {
      setMsg(msg, error.message, "error");
      updateBookSummary();
    }
  });
}

// ---------- Appointments ----------

function renderAppointmentsAccess() {
  const isPatient = hasRole("patient");
  const input = $("#appts-email");
  if (isPatient) {
    input.value = state.user.email;
    input.readOnly = true;
    $("#appts-sub").textContent = "Your appointment history.";
  } else {
    input.readOnly = false;
    $("#appts-sub").textContent = "Look up a patient's appointment history by email.";
  }
}

async function loadAppointments() {
  const email = $("#appts-email").value.trim();
  const msg = $("#appts-msg");
  const table = $("#appts-table");
  if (!email) return;
  setMsg(msg, "Loading…");
  try {
    const data = await api("/history", { method: "POST", body: { patient_email: email } });
    setMsg(msg, "");
    const rows = data.appointments || [];
    $("#appts-empty").hidden = rows.length > 0;
    table.hidden = rows.length === 0;
    const canManage = hasRole("admin", "receptionist", "doctor");
    $("tbody", table).replaceChildren(...rows.map((appt) => {
      const active = appt.status === "booked" || appt.status === "rescheduled";
      return el("tr", {},
        el("td", {}, el("code", { text: appt.appointment_id })),
        el("td", { text: appt.doctor_name }),
        el("td", { text: prettyDate(appt.appointment_date) }),
        el("td", { class: "num", text: appt.appointment_time }),
        el("td", {}, el("span", { class: `badge badge-${appt.status}`, text: (appt.status || "").replace("_", " ") })),
        el("td", { text: prettyDateTime(appt.created_at) }),
        el("td", {}, canManage && active ? el("div", { class: "row-actions" },
          el("button", { class: "btn btn-ghost btn-sm", type: "button", text: "Reschedule", onclick: () => openReschedule(appt) }),
          el("button", { class: "btn btn-danger btn-sm", type: "button", text: "Cancel", onclick: () => cancelAppointment(appt) })) : null));
    }));
  } catch (error) {
    table.hidden = true;
    $("#appts-empty").hidden = true;
    setMsg(msg, error.message, "error");
  }
}

async function cancelAppointment(appt) {
  if (!confirm(`Cancel ${appt.appointment_id} with ${appt.doctor_name} on ${prettyDate(appt.appointment_date)} at ${appt.appointment_time}?`)) return;
  try {
    await api("/cancel", { method: "POST", body: { appointment_id: appointmentNumber(appt.appointment_id) } });
    toast(`${appt.appointment_id} cancelled`);
    loadAppointments();
  } catch (error) {
    setMsg($("#appts-msg"), error.message, "error");
  }
}

let rescheduleTarget = null;
async function loadRescheduleTimes() {
  const select = $("#rs-time");
  const spec = specForDoctorName(rescheduleTarget.doctor_name);
  select.replaceChildren(el("option", { value: "", text: "Loading…" }));
  if (!spec) {
    select.replaceChildren(el("option", { value: "", text: "Doctor not found" }));
    return;
  }
  try {
    const data = await api(`/availability?specialization=${encodeURIComponent(spec)}&date=${encodeURIComponent($("#rs-date").value)}`, { auth: false });
    const open = data.slots.filter((slot) => slot.is_available);
    select.replaceChildren(...(open.length
      ? open.map((slot) => el("option", { value: slot.time, text: slot.time }))
      : [el("option", { value: "", text: "No open times on this date" })]));
  } catch (error) {
    select.replaceChildren(el("option", { value: "", text: error.message }));
  }
}

function openReschedule(appt) {
  rescheduleTarget = appt;
  $("#rs-id").textContent = appt.appointment_id;
  $("#rs-date").value = appt.appointment_date;
  $("#rs-date").min = isoDate(new Date());
  setMsg($("#rs-msg"), "");
  $("#resched-dialog").showModal();
  loadRescheduleTimes();
}

function initAppointments() {
  $("#appts-form").addEventListener("submit", (event) => {
    event.preventDefault();
    loadAppointments();
  });
  $("#rs-date").addEventListener("change", loadRescheduleTimes);
  $("#resched-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const time = $("#rs-time").value;
    if (!time) return;
    try {
      await api("/reschedule", {
        method: "POST",
        body: {
          appointment_id: appointmentNumber(rescheduleTarget.appointment_id),
          new_date: $("#rs-date").value,
          new_time: time,
        },
      });
      $("#resched-dialog").close();
      toast(`${rescheduleTarget.appointment_id} moved to ${prettyDate($("#rs-date").value)} at ${time}`);
      loadAppointments();
    } catch (error) {
      setMsg($("#rs-msg"), error.message, "error");
    }
  });
}

// ---------- Analytics ----------

const tooltip = {
  show(event, lines) {
    const node = $("#tooltip");
    node.replaceChildren(el("strong", { text: lines[0] }), ...lines.slice(1).map((line) => el("div", { text: line })));
    node.hidden = false;
    this.move(event);
  },
  move(event) {
    const node = $("#tooltip");
    const x = Math.min(event.clientX + 12, window.innerWidth - node.offsetWidth - 8);
    const y = event.clientY - node.offsetHeight - 12;
    node.style.left = `${Math.max(8, x)}px`;
    node.style.top = `${y < 8 ? event.clientY + 16 : y}px`;
  },
  hide() { $("#tooltip").hidden = true; },
};

function niceMax(value) {
  if (value <= 4) return 4;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 2.5, 5, 10]) {
    if (step * magnitude >= value) return step * magnitude;
  }
  return value;
}

function renderDayChart(byDay) {
  const chart = $("#an-days");
  const entries = Object.entries(byDay);
  chart.replaceChildren();
  if (!entries.length) {
    chart.append(el("p", { class: "empty", text: "No appointments in this period." }));
    $("#an-days-table").replaceChildren();
    return;
  }
  const max = niceMax(Math.max(...entries.map(([, count]) => count)));
  const plotHeight = 200 - 24;
  for (const fraction of [0.5, 1]) {
    chart.append(el("div", { class: "gridline", style: `bottom:${24 + plotHeight * fraction}px` },
      el("span", { text: String(Math.round(max * fraction)) })));
  }
  chart.append(el("div", { class: "baseline" }));
  const labelEvery = Math.ceil(entries.length / 8);
  entries.forEach(([day, count], index) => {
    const col = el("div", {
      class: "col",
      tabindex: "0",
      "aria-label": `${prettyDate(day)}: ${count} appointments`,
      onmouseenter: (event) => tooltip.show(event, [prettyDate(day), `${count} appointment${count === 1 ? "" : "s"}`]),
      onmousemove: (event) => tooltip.move(event),
      onmouseleave: () => tooltip.hide(),
    }, el("div", { class: "bar", style: `height:${(count / max) * 100}%` }));
    if (index % labelEvery === 0) col.append(el("span", { class: "xlabel", text: shortDate(day) }));
    chart.append(col);
  });

  $("#an-days-table").replaceChildren(
    el("thead", {}, el("tr", {}, el("th", { text: "Date" }), el("th", { class: "num", text: "Appointments" }))),
    el("tbody", {}, entries.map(([day, count]) => el("tr", {},
      el("td", { text: prettyDate(day) }), el("td", { class: "num", text: String(count) })))));
}

function renderBarList(container, items, emptyText) {
  container.replaceChildren();
  if (!items.length) {
    container.append(el("p", { class: "empty", text: emptyText }));
    return;
  }
  const max = Math.max(...items.map((item) => item.value), 1);
  for (const item of items) {
    container.append(el("div", { class: "barrow" },
      el("span", { class: "name", text: item.label, title: item.label }),
      el("div", {
        class: "track",
        onmouseenter: (event) => tooltip.show(event, [item.label, ...item.tooltip]),
        onmousemove: (event) => tooltip.move(event),
        onmouseleave: () => tooltip.hide(),
      }, el("div", { class: "fill", style: `width:${(item.value / max) * 100}%` })),
      el("span", { class: "val", text: String(item.value) }),
      item.sub ? el("span", { class: "sub", text: item.sub }) : null));
  }
}

async function loadAnalytics() {
  const msg = $("#an-msg");
  setMsg(msg, "Loading…");
  try {
    const report = await api("/analytics/demand", {
      method: "POST",
      body: { start_date: $("#an-start").value || null, end_date: $("#an-end").value || null },
    });
    setMsg(msg, "");
    const status = report.appointments_by_status || {};
    const tiles = [
      ["Total appointments", report.total_appointments],
      ["Booked", status.booked || 0],
      ["Rescheduled", status.rescheduled || 0],
      ["Cancelled", status.cancelled || 0],
    ];
    $("#an-tiles").replaceChildren(...tiles.map(([label, value]) => el("div", { class: "tile" },
      el("div", { class: "tile-label", text: label }),
      el("div", { class: "tile-value", text: String(value) }))));

    renderDayChart(report.appointments_by_day || {});

    renderBarList($("#an-specs"), (report.demand_by_specialization || []).map((row) => ({
      label: capitalize(row.specialization),
      value: row.booked_appointments,
      sub: `Utilization ${row.utilization_percent}% of ${row.total_slots} slot${row.total_slots === 1 ? "" : "s"}`,
      tooltip: [`${row.booked_appointments} appointments`, `${row.total_slots} slots, ${row.available_slots} open`],
    })), "No demand in this period.");

    renderBarList($("#an-doctors"), Object.entries(report.appointments_by_doctor || {})
      .sort((a, b) => b[1] - a[1])
      .map(([name, count]) => ({ label: name, value: count, tooltip: [`${count} appointment${count === 1 ? "" : "s"}`] })),
    "No appointments in this period.");
  } catch (error) {
    setMsg(msg, error.message, "error");
  }
}

function initAnalytics() {
  $("#an-start").value = addDays(-30);
  $("#an-end").value = addDays(30);
  $("#analytics-form").addEventListener("submit", (event) => {
    event.preventDefault();
    loadAnalytics();
  });
}

// ---------- Audit ----------

async function loadAudit() {
  const msg = $("#audit-msg");
  setMsg(msg, "Loading…");
  try {
    const data = await api(`/audit/logs?limit=${$("#audit-limit").value}`);
    setMsg(msg, "");
    $("#audit-table tbody").replaceChildren(...(data.audit_logs || []).map((log) => {
      const details = log.details && Object.keys(log.details).length ? JSON.stringify(log.details) : "";
      return el("tr", {},
        el("td", { text: prettyDateTime(log.created_at) }),
        el("td", { text: log.actor_email || "" }),
        el("td", { text: capitalize(log.actor_role || "") }),
        el("td", {}, el("code", { text: log.action })),
        el("td", { text: [log.resource_type, log.resource_id].filter(Boolean).join(" · ") }),
        el("td", { class: "details-cell", text: details, title: details }));
    }));
  } catch (error) {
    setMsg(msg, error.message, "error");
  }
}

function initAudit() {
  $("#audit-limit").addEventListener("change", loadAudit);
  $("#audit-refresh").addEventListener("click", loadAudit);
}

// ---------- Boot ----------

function boot() {
  initAuth();
  initChat();
  initBook();
  initAppointments();
  initAnalytics();
  initAudit();
  window.addEventListener("hashchange", route);
  state.view = null;
  renderAccount();
  loadDoctors();
  refreshUser();
}

boot();
