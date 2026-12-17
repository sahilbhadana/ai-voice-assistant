"use strict";

// =====================================================================
// Helpers
// =====================================================================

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

function icon(pathData) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  for (const d of [].concat(pathData)) {
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

const ICONS = {
  plus: "M12 5v14M5 12h14",
  mic: ["M9 6a3 3 0 016 0v5a3 3 0 01-6 0z", "M5.5 11a6.5 6.5 0 0013 0M12 17.5V21"],
};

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

function addDays(days, from = new Date()) {
  const date = new Date(from);
  date.setDate(date.getDate() + days);
  return isoDate(date);
}

function shiftIso(iso, days) {
  const [y, m, d] = iso.split("-").map(Number);
  return addDays(days, new Date(y, m - 1, d));
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function prettyDate(value, withWeekday = false) {
  if (!value || !/^\d{4}-\d{2}-\d{2}/.test(value)) return value || "";
  const [y, m, d] = value.slice(0, 10).split("-").map(Number);
  const weekday = withWeekday ? `${WEEKDAYS[new Date(y, m - 1, d).getDay()]}, ` : "";
  return `${weekday}${d} ${MONTHS[m - 1]} ${y}`;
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

const capitalize = (text) => (text ? text.charAt(0).toUpperCase() + text.slice(1) : "");
const appointmentNumber = (id) => Number(String(id).replace(/^APT-/, ""));
const statusLabel = (status) => capitalize((status || "").replace("_", " "));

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

function setLoading(button, loading) {
  button.classList.toggle("loading", loading);
  button.disabled = loading;
}

function confirmAction(title, body, okLabel = "Confirm") {
  const dialog = $("#confirm-dialog");
  $("#cf-title").textContent = title;
  $("#cf-body").textContent = body;
  $("#cf-ok").textContent = okLabel;
  dialog.showModal();
  return new Promise((resolve) => {
    const finish = (value) => {
      $("#cf-ok").onclick = null;
      $("#cf-cancel").onclick = null;
      dialog.onclose = null;
      if (dialog.open) dialog.close();
      resolve(value);
    };
    $("#cf-ok").onclick = () => finish(true);
    $("#cf-cancel").onclick = () => finish(false);
    dialog.onclose = () => finish(false);
  });
}

// =====================================================================
// API client
// =====================================================================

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
    throw new ApiError("Cannot reach the server. Is the API running?", 0);
  }

  let data = null;
  const text = await response.text();
  if (text) {
    try { data = JSON.parse(text); } catch { data = { detail: text }; }
  }

  if (!response.ok) {
    if (response.status === 401 && auth) {
      endSession("Your session has expired or your access was removed. Please sign in again.");
    }
    throw new ApiError(describeDetail(data && data.detail) || `Request failed (${response.status})`, response.status);
  }
  return data;
}

// =====================================================================
// State
// =====================================================================

const state = {
  token: storage.get("aa.token"),
  user: null,
  doctors: [],
  view: null,
  chat: { sessionId: null, messages: [], busy: false, lang: "en" },
  book: { spec: null, date: addDays(3), time: null, doctorName: null },
  schedule: { date: isoDate(new Date()), status: "all", rows: [] },
  users: [],
  audit: [],
};

const ROLE_LABELS = { admin: "Admin", receptionist: "Receptionist", doctor: "Doctor", patient: "Patient", analyst: "Analyst" };
const LANDING = { patient: "chat", receptionist: "appointments", doctor: "appointments", analyst: "analytics", admin: "appointments" };

const hasRole = (...roles) => Boolean(state.user && roles.includes(state.user.role));
const isStaff = () => hasRole("admin", "receptionist", "doctor");

// =====================================================================
// Sign-in gate
// =====================================================================

async function showGate(message) {
  $("#app").hidden = true;
  $("#gate").hidden = false;
  const banner = $("#gate-banner");
  banner.hidden = !message;
  banner.textContent = message || "";

  let setup = false;
  try {
    setup = (await api("/auth/setup", { auth: false })).needs_setup;
  } catch (error) {
    banner.hidden = false;
    banner.textContent = error.message;
  }
  $("#setup-pane").hidden = !setup;
  $("#login-pane").hidden = setup;
  document.body.classList.remove("booting");
  (setup ? $("#su-name") : $("#li-email")).focus();
}

function endSession(message) {
  if (!state.token && !state.user) return;
  stopVoice();
  state.token = null;
  state.user = null;
  storage.remove("aa.token");
  showGate(message);
}

function startSession(result) {
  state.token = result.access_token;
  state.user = result.user;
  storage.set("aa.token", state.token);
  showApp(true);
}

function initGate() {
  for (const button of $$("[data-toggle-pw]")) {
    button.addEventListener("click", () => {
      const input = document.getElementById(button.dataset.togglePw);
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      button.textContent = show ? "Hide" : "Show";
      button.setAttribute("aria-label", show ? "Hide password" : "Show password");
    });
  }

  $("#login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const msg = $("#login-msg");
    const button = $("#login-submit");
    const email = $("#li-email").value.trim();
    const password = $("#li-password").value;
    if (!email || !password) {
      setMsg(msg, "Enter your email and password.", "error");
      return;
    }
    setMsg(msg, "");
    setLoading(button, true);
    try {
      const result = await api("/auth/login", { method: "POST", auth: false, body: { email, password } });
      $("#login-form").reset();
      $("#gate-banner").hidden = true;
      startSession(result);
      toast(`Welcome, ${result.user.name || result.user.email}`);
    } catch (error) {
      setMsg(msg, error.message, "error");
      const card = $(".gate-card");
      card.classList.remove("shake");
      void card.offsetWidth;
      card.classList.add("shake");
      $("#li-password").select();
    } finally {
      setLoading(button, false);
    }
  });

  $("#setup-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const msg = $("#setup-msg");
    const button = $("#setup-form button[type=submit]");
    setLoading(button, true);
    try {
      const result = await api("/auth/register", {
        method: "POST",
        auth: false,
        body: { name: $("#su-name").value.trim(), email: $("#su-email").value.trim(), password: $("#su-password").value, role: "admin" },
      });
      $("#setup-form").reset();
      startSession(result);
      toast("Admin account created. Add your team from the Users page.");
    } catch (error) {
      setMsg(msg, error.message, "error");
    } finally {
      setLoading(button, false);
    }
  });
}

// =====================================================================
// App shell and routing
// =====================================================================

function showApp(fresh = false) {
  $("#gate").hidden = true;
  $("#app").hidden = false;
  document.body.classList.remove("booting");

  const user = state.user;
  $("#user-name").textContent = user.name || user.email;
  $("#user-role").textContent = ROLE_LABELS[user.role] || user.role;
  $("#user-avatar").textContent = (user.name || user.email || "?").trim().charAt(0).toUpperCase();

  for (const link of $$(".sidenav a")) link.hidden = !link.dataset.roles.split(",").includes(user.role);
  $("#nav-appts-label").textContent = user.role === "patient" ? "My appointments" : "Appointments";

  loadChatForUser();
  renderBookAccess();
  renderAppointmentsAccess();
  loadDoctors();

  state.view = null;
  if (fresh || !location.hash) location.hash = LANDING[user.role] || "chat";
  route();
}

const loaders = {
  book: () => loadSlots(),
  appointments: () => (hasRole("patient") ? loadHistory() : loadSchedule()),
  analytics: () => loadAnalytics(),
  users: () => loadUsers(),
  audit: () => loadAudit(),
};

function route() {
  if (!state.user) return;
  let view = (location.hash || "").slice(1);
  const link = $(`.sidenav a[data-view="${view}"]`);
  if (!link || link.hidden) {
    view = LANDING[state.user.role] || "chat";
    history.replaceState(null, "", `#${view}`);
  }
  if (view === state.view) return;
  state.view = view;

  for (const section of $$(".view")) section.hidden = section.dataset.view !== view;
  for (const navLink of $$(".sidenav a")) navLink.classList.toggle("active", navLink.dataset.view === view);
  if (view !== "chat") stopVoice();
  if (view === "chat") $("#composer-input").focus({ preventScroll: true });
  if (loaders[view]) loaders[view]();
}

// =====================================================================
// Doctors
// =====================================================================

async function loadDoctors() {
  try {
    state.doctors = (await api("/doctors")).doctors || [];
  } catch {
    state.doctors = [];
  }
  renderSpecOptions();
  const scheduleSpec = $("#sch-spec");
  const current = scheduleSpec.value;
  scheduleSpec.replaceChildren(el("option", { value: "", text: "All" }),
    ...specializations().map((spec) => el("option", { value: spec, text: capitalize(spec) })));
  scheduleSpec.value = current;
  renderChat();
}

const specializations = () => [...new Set(state.doctors.map((d) => d.specialization).filter(Boolean))];
const specForDoctorName = (name) => (state.doctors.find((d) => d.name === name) || {}).specialization || null;

// =====================================================================
// Chat (text + voice)
// =====================================================================

const LANGUAGE_PROMPT_MARK = "1. English";
const SPECIALIZATION_MARKS = ["specialization", "विशेषज्ञता"];
const PHONE_MARKS = ["phone number", "फोन नंबर"];

const chatKey = () => `aa.chat.${state.user.id}`;

function persistChat() {
  storage.set(chatKey(), {
    sessionId: state.chat.sessionId,
    lang: state.chat.lang,
    messages: state.chat.messages.slice(-80),
  }, sessionStorage);
}

function loadChatForUser() {
  const saved = storage.get(chatKey(), null, sessionStorage);
  if (saved && saved.sessionId && saved.messages && saved.messages.length) {
    Object.assign(state.chat, { sessionId: saved.sessionId, lang: saved.lang || "en", messages: saved.messages, busy: false });
    renderChat();
  } else {
    startNewChat();
  }
  $("#chat-sub").textContent = hasRole("patient")
    ? "Type or speak in English or Hindi. Bookings are made for your account."
    : "Type or speak in English or Hindi to book on behalf of a patient.";
}

function startNewChat() {
  stopVoice();
  const random = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2)).slice(0, 8);
  const firstName = (state.user.name || "").split(" ")[0];
  state.chat = {
    sessionId: `web-${random}`,
    lang: "en",
    busy: false,
    messages: [{
      role: "bot",
      welcome: true,
      text: hasRole("patient")
        ? `Hi ${firstName || "there"}! I can book a doctor's appointment for you. Tap Start or say hello.`
        : "Hi! I can book an appointment for a patient. Tap Start or say hello, then I'll ask for their details.",
    }],
  };
  persistChat();
  renderChat();
}

function quickRepliesFor(message) {
  if (!message || message.role !== "bot") return [];
  if (message.welcome) return [{ label: "Start", value: "Hello" }];
  const text = message.text || "";
  const lower = text.toLowerCase();
  const data = message.data || {};

  if (text.includes(LANGUAGE_PROMPT_MARK)) return [{ label: "English", value: "1" }, { label: "हिंदी", value: "2" }];
  if (Array.isArray(data.suggested_slots) && data.suggested_slots.length) {
    return data.suggested_slots.map((slot) => ({ label: slot, value: slot }));
  }
  if (Array.isArray(data.options) && data.options.length) {
    return data.options.map((option) => ({ label: capitalize(option), value: option }));
  }
  if (SPECIALIZATION_MARKS.some((mark) => lower.includes(mark))) {
    return specializations().map((spec) => ({ label: capitalize(spec), value: spec }));
  }
  if (PHONE_MARKS.some((mark) => lower.includes(mark))) return [{ label: "Skip", value: "skip" }];
  if (data.booking_result) return [{ label: "Book another", value: "__new__" }, { label: "View my appointments", value: "__appts__" }];
  if (data.error === "llm_unavailable") return [{ label: "Try again", value: "__retry__" }];
  return [];
}

function renderConfirmCard(result) {
  const appointment = result.appointment || {};
  return el("dl", { class: "confirm-card" },
    el("div", { class: "ok-row" }, el("span", { text: "✓" }), el("span", { text: `Booked · ${result.appointment_id || ""}` })),
    el("dt", { text: "Doctor" }), el("dd", { text: appointment.doctor_name || "" }),
    el("dt", { text: "Date" }), el("dd", { text: prettyDate(appointment.appointment_date, true) }),
    el("dt", { text: "Time" }), el("dd", { text: appointment.appointment_time || "" }));
}

const botAvatar = () => el("span", { class: "bot-avatar", "aria-hidden": "true" }, icon(ICONS.plus));

function renderChat() {
  if (!state.user) return;
  const list = $("#messages");
  list.replaceChildren();

  for (const message of state.chat.messages) {
    const bubble = el("div", { class: "bubble" }, message.text);
    if (message.voice) bubble.append(el("div", { class: "voice-tag" }, icon(ICONS.mic), "spoken"));
    if (message.data && message.data.booking_result) bubble.append(renderConfirmCard(message.data.booking_result));
    list.append(el("div", { class: `msg ${message.role}${message.error ? " error" : ""}` },
      message.role === "bot" ? botAvatar() : null, bubble));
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
        onclick: () => {
          if (reply.value === "__new__") startNewChat();
          else if (reply.value === "__appts__") location.hash = "appointments";
          else if (reply.value === "__retry__") retryLastMessage();
          else sendChat(reply.value);
        },
      }));
    }
  }

  $("#send-btn").disabled = state.chat.busy;
  $("#mic-btn").disabled = state.chat.busy;
  list.scrollTop = list.scrollHeight;
}

function retryLastMessage() {
  const lastUser = [...state.chat.messages].reverse().find((m) => m.role === "user");
  if (lastUser) sendChat(lastUser.text);
}

function noteLanguageChoice(text) {
  const last = state.chat.messages[state.chat.messages.length - 1];
  if (last && last.role === "bot" && (last.text || "").includes(LANGUAGE_PROMPT_MARK)) {
    if (text === "1") state.chat.lang = "en";
    if (text === "2") state.chat.lang = "hi";
  }
}

async function sendChat(text, { voice = false } = {}) {
  const message = text.trim();
  if (!message || state.chat.busy) return;

  noteLanguageChoice(message);
  state.chat.messages.push({ role: "user", text: message, voice });
  state.chat.busy = true;
  renderChat();

  try {
    const data = await api("/chat", { method: "POST", body: { session_id: state.chat.sessionId, text: message } });
    let reply = data.response || "";
    if (data.follow_up) reply += `\n${data.follow_up}`;
    state.chat.messages.push({ role: "bot", text: reply, data, error: data.error === "llm_unavailable" });
    speak(reply);
  } catch (error) {
    if (error.status === 401) return;
    const hint = error.status >= 500
      ? "The assistant could not answer. Check that Ollama is running (ollama run llama3) and the database is reachable."
      : error.message;
    state.chat.messages.push({ role: "bot", text: hint, error: true, data: { error: "llm_unavailable" } });
  } finally {
    state.chat.busy = false;
    if (state.user) {
      persistChat();
      renderChat();
      $("#composer-input").focus({ preventScroll: true });
    }
  }
}

// ----- Voice input (Web Speech API) and read-aloud -----

const SpeechRecognitionImpl = window.SpeechRecognition || window.webkitSpeechRecognition;
const voice = { recognizer: null, listening: false, speakReplies: storage.get("aa.speak", false) };

const SPOKEN_LANGUAGE = { one: "1", english: "1", "एक": "1", two: "2", hindi: "2", "हिंदी": "2", "दो": "2" };

function normalizeSpoken(text) {
  const clean = text.trim().replace(/[.!?।]+$/, "");
  const last = state.chat.messages[state.chat.messages.length - 1];
  if (last && (last.text || "").includes(LANGUAGE_PROMPT_MARK)) {
    const mapped = SPOKEN_LANGUAGE[clean.toLowerCase()];
    if (mapped) return mapped;
  }
  return clean;
}

function stopVoice() {
  if (voice.recognizer && voice.listening) voice.recognizer.abort();
  voice.listening = false;
  const mic = $("#mic-btn");
  mic.setAttribute("aria-pressed", "false");
  $("#composer-input").classList.remove("listening");
  $("#composer-input").placeholder = "Type a message…";
  if (window.speechSynthesis) window.speechSynthesis.cancel();
}

function startListening() {
  const input = $("#composer-input");
  const recognizer = new SpeechRecognitionImpl();
  recognizer.lang = state.chat.lang === "hi" ? "hi-IN" : "en-IN";
  recognizer.interimResults = true;
  recognizer.continuous = false;
  recognizer.maxAlternatives = 1;
  let finalText = "";

  recognizer.onresult = (event) => {
    let interim = "";
    for (const result of event.results) {
      if (result.isFinal) finalText = result[0].transcript;
      else interim += result[0].transcript;
    }
    input.value = finalText || interim;
  };
  recognizer.onerror = (event) => {
    const messages = {
      "not-allowed": "Microphone access was blocked. Allow it in the browser's address bar.",
      "no-speech": "I didn't catch that. Tap the mic and try again.",
      "audio-capture": "No microphone was found.",
      network: "Speech recognition needs a network connection in this browser.",
    };
    if (event.error !== "aborted") toast(messages[event.error] || `Voice input error: ${event.error}`);
  };
  recognizer.onend = () => {
    voice.listening = false;
    $("#mic-btn").setAttribute("aria-pressed", "false");
    input.classList.remove("listening");
    input.placeholder = "Type a message…";
    if (finalText.trim()) {
      input.value = "";
      sendChat(normalizeSpoken(finalText), { voice: true });
    }
  };

  if (window.speechSynthesis) window.speechSynthesis.cancel();
  voice.recognizer = recognizer;
  voice.listening = true;
  $("#mic-btn").setAttribute("aria-pressed", "true");
  input.classList.add("listening");
  input.value = "";
  input.placeholder = state.chat.lang === "hi" ? "सुन रहा हूँ…" : "Listening…";
  recognizer.start();
}

function speak(text) {
  if (!voice.speakReplies || !window.speechSynthesis || !text) return;
  const utterance = new SpeechSynthesisUtterance(text.replace(/\n+/g, ". "));
  const prefix = state.chat.lang === "hi" ? "hi" : "en";
  utterance.lang = prefix === "hi" ? "hi-IN" : "en-IN";
  const match = window.speechSynthesis.getVoices().find((v) => v.lang && v.lang.toLowerCase().startsWith(prefix));
  if (match) utterance.voice = match;
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(utterance);
}

function initChat() {
  $("#composer").addEventListener("submit", (event) => {
    event.preventDefault();
    const input = $("#composer-input");
    const text = input.value;
    input.value = "";
    if (voice.listening) stopVoice();
    sendChat(text);
  });
  $("#new-chat-btn").addEventListener("click", startNewChat);

  const mic = $("#mic-btn");
  if (SpeechRecognitionImpl) {
    mic.hidden = false;
    mic.addEventListener("click", () => (voice.listening ? voice.recognizer.stop() : startListening()));
  }

  const speakToggle = $("#speak-toggle");
  if (!window.speechSynthesis) speakToggle.hidden = true;
  speakToggle.setAttribute("aria-pressed", String(voice.speakReplies));
  speakToggle.addEventListener("click", () => {
    voice.speakReplies = !voice.speakReplies;
    storage.set("aa.speak", voice.speakReplies);
    speakToggle.setAttribute("aria-pressed", String(voice.speakReplies));
    if (!voice.speakReplies) window.speechSynthesis.cancel();
    toast(voice.speakReplies ? "Replies will be read aloud" : "Read aloud is off");
  });
}

// =====================================================================
// Book
// =====================================================================

function renderSpecOptions() {
  const select = $("#book-spec");
  const specs = specializations();
  select.replaceChildren(...specs.map((spec) => el("option", { value: spec, text: capitalize(spec) })));
  if (!specs.length) select.append(el("option", { value: "", text: "No doctors in the database" }));
  if (state.book.spec && specs.includes(state.book.spec)) select.value = state.book.spec;
  state.book.spec = select.value || null;
  if (state.view === "book") loadSlots();
}

const canBook = () => hasRole("admin", "receptionist", "patient");

function renderBookAccess() {
  const notice = $("#book-notice");
  notice.hidden = canBook();
  if (!canBook()) notice.textContent = `Your ${ROLE_LABELS[state.user.role]} account can view availability but cannot book.`;
  for (const input of $$("#book-form input")) input.disabled = !canBook();

  const isPatient = hasRole("patient");
  $("#bf-name").value = isPatient ? state.user.name || "" : "";
  $("#bf-email").value = isPatient ? state.user.email : "";
  $("#bf-name").readOnly = isPatient;
  $("#bf-email").readOnly = isPatient;
  updateBookSummary();
}

function updateBookSummary() {
  const { spec, date, time, doctorName } = state.book;
  const summary = $("#book-summary");
  if (!time) {
    summary.textContent = "No time selected yet.";
  } else {
    summary.replaceChildren(
      el("strong", { text: doctorName || capitalize(spec) }), ` · ${capitalize(spec)}`, el("br"),
      el("strong", { text: `${prettyDate(date, true)} at ${time}` }));
  }
  $("#book-submit").disabled = !(canBook() && time);
}

let slotRequest = 0;
async function loadSlots(keepTime = false) {
  const grid = $("#slot-grid");
  const doctorLine = $("#book-doctor");
  const { spec, date } = state.book;
  if (!keepTime) state.book.time = null;
  updateBookSummary();

  if (!spec) {
    grid.replaceChildren(el("p", { class: "empty", text: "Add doctors and slots to the database to start booking." }));
    doctorLine.textContent = "";
    return;
  }

  const requestId = ++slotRequest;
  try {
    const data = await api(`/availability?specialization=${encodeURIComponent(spec)}&date=${encodeURIComponent(date)}`);
    if (requestId !== slotRequest) return;
    state.book.doctorName = data.doctor_name;
    const open = data.slots.filter((s) => s.is_available).length;
    doctorLine.replaceChildren("With ", el("strong", { text: data.doctor_name }),
      ` on ${prettyDate(data.date, true)} · ${open} of ${data.slots.length} times open`);
    if (!data.slots.length) {
      grid.replaceChildren(el("p", { class: "empty", text: "This doctor has no slots set up." }));
      return;
    }
    grid.replaceChildren(...data.slots.map((slot) => el("button", {
      class: `slot${slot.time === state.book.time ? " picked" : ""}`,
      type: "button",
      text: slot.time,
      disabled: !slot.is_available,
      "aria-pressed": String(slot.time === state.book.time),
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
    const button = $("#book-submit");
    const phone = $("#bf-phone").value.replace(/[\s-]/g, "");
    setMsg(msg, "");
    setLoading(button, true);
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
      setMsg(msg, `Booked ${result.appointment_id} with ${appointment.doctor_name} on ${prettyDate(appointment.appointment_date, true)} at ${appointment.appointment_time}.`, "ok");
      toast(`Appointment ${result.appointment_id} booked`);
      setLoading(button, false);
      await loadSlots();
    } catch (error) {
      setMsg(msg, error.message, "error");
      setLoading(button, false);
      updateBookSummary();
      loadSlots(true);
    }
  });
}

// =====================================================================
// Appointments: daily schedule + patient history
// =====================================================================

const STATUS_FILTERS = ["all", "booked", "rescheduled", "cancelled", "completed", "no_show"];
const isActive = (status) => status === "booked" || status === "rescheduled";

function renderAppointmentsAccess() {
  const patient = hasRole("patient");
  $("#appts-tabs").hidden = patient;
  $("#appts-title").textContent = patient ? "My appointments" : "Appointments";
  $("#appts-sub").textContent = patient ? "Everything you have booked, newest first." : "Today's schedule across all doctors, or one patient's full history.";
  const email = $("#appts-email");
  email.readOnly = patient;
  email.value = patient ? state.user.email : "";
  $("#appts-form").hidden = patient;
  switchApptsTab(patient ? "history" : "schedule", false);
}

function switchApptsTab(tab, load = true) {
  for (const button of $$("#appts-tabs .tab")) button.classList.toggle("active", button.dataset.tab === tab);
  $("#schedule-pane").hidden = tab !== "schedule";
  $("#history-pane").hidden = tab !== "history";
  if (load && tab === "schedule") loadSchedule();
}

function actionButtons(appt, reload) {
  if (!isStaff() || !isActive(appt.status)) return null;
  return el("div", { class: "row-actions" },
    el("button", { class: "btn btn-ghost btn-sm", type: "button", text: "Reschedule", onclick: () => openReschedule(appt, reload) }),
    el("button", { class: "btn btn-danger btn-sm", type: "button", text: "Cancel", onclick: () => cancelAppointment(appt, reload) }));
}

let flashId = null;
const rowClass = (appt) => [flashId === appt.appointment_id ? "flash" : "", isActive(appt.status) ? "" : "muted-row"].join(" ").trim() || null;

async function loadSchedule() {
  const msg = $("#sch-msg");
  $("#sch-date").value = state.schedule.date;
  try {
    const spec = $("#sch-spec").value;
    const data = await api(`/appointments?date=${state.schedule.date}${spec ? `&specialization=${encodeURIComponent(spec)}` : ""}`);
    setMsg(msg, "");
    state.schedule.rows = data.appointments || [];
    renderSchedule();
  } catch (error) {
    setMsg(msg, error.message, "error");
  }
}

function renderSchedule() {
  const rows = state.schedule.rows;
  const counts = { all: rows.length };
  for (const row of rows) counts[row.status] = (counts[row.status] || 0) + 1;

  $("#sch-status").replaceChildren(...STATUS_FILTERS
    .filter((status) => status === "all" || counts[status])
    .map((status) => el("button", {
      class: `chip${state.schedule.status === status ? " active" : ""}`,
      type: "button",
      onclick: () => { state.schedule.status = status; renderSchedule(); },
    }, status === "all" ? "All" : statusLabel(status), el("span", { class: "count", text: String(counts[status] || 0) }))));

  if (state.schedule.status !== "all" && !counts[state.schedule.status]) state.schedule.status = "all";
  const visible = rows.filter((row) => state.schedule.status === "all" || row.status === state.schedule.status);
  $("#sch-empty").hidden = visible.length > 0;
  $("#sch-empty").textContent = rows.length ? "No appointments match this filter." : `No appointments on ${prettyDate(state.schedule.date, true)}.`;
  $("#sch-table").hidden = visible.length === 0;
  $("#sch-table tbody").replaceChildren(...visible.map((appt) => el("tr", { class: rowClass(appt) },
    el("td", { class: "num", text: appt.appointment_time }),
    el("td", {}, el("div", { class: "patient-cell" },
      el("span", { text: appt.patient_name }),
      el("a", { href: "#", text: appt.patient_email, title: "Show this patient's history", onclick: (event) => { event.preventDefault(); showHistoryFor(appt.patient_email); } }))),
    el("td", {}, el("div", { class: "patient-cell" }, el("span", { text: appt.doctor_name }),
      el("span", { class: "muted", text: capitalize(appt.specialization || "") }))),
    el("td", {}, el("code", { text: appt.appointment_id })),
    el("td", {}, el("span", { class: `badge badge-${appt.status}`, text: statusLabel(appt.status) })),
    el("td", {}, actionButtons(appt, loadSchedule)))));
  flashId = null;
}

function showHistoryFor(email) {
  $("#appts-email").value = email;
  switchApptsTab("history", false);
  loadHistory();
}

async function loadHistory() {
  const email = $("#appts-email").value.trim();
  const msg = $("#appts-msg");
  const table = $("#appts-table");
  if (!email) return;
  setMsg(msg, "");
  try {
    const data = await api("/history", { method: "POST", body: { patient_email: email } });
    const rows = data.appointments || [];
    $("#appts-empty").hidden = rows.length > 0;
    table.hidden = rows.length === 0;
    $("tbody", table).replaceChildren(...rows.map((appt) => el("tr", { class: rowClass(appt) },
      el("td", {}, el("code", { text: appt.appointment_id })),
      el("td", { text: appt.doctor_name }),
      el("td", { text: prettyDate(appt.appointment_date, true) }),
      el("td", { class: "num", text: appt.appointment_time }),
      el("td", {}, el("span", { class: `badge badge-${appt.status}`, text: statusLabel(appt.status) })),
      el("td", { text: prettyDateTime(appt.created_at) }),
      el("td", {}, actionButtons(appt, loadHistory)))));
    flashId = null;
  } catch (error) {
    table.hidden = true;
    $("#appts-empty").hidden = true;
    setMsg(msg, error.message, "error");
  }
}

async function cancelAppointment(appt, reload) {
  const who = appt.patient_name ? `${appt.patient_name}'s` : "the";
  const ok = await confirmAction(`Cancel ${appt.appointment_id}?`,
    `This cancels ${who} visit with ${appt.doctor_name} on ${prettyDate(appt.appointment_date, true)} at ${appt.appointment_time}. The time becomes free for others.`,
    "Cancel appointment");
  if (!ok) return;
  try {
    await api("/cancel", { method: "POST", body: { appointment_id: appointmentNumber(appt.appointment_id) } });
    toast(`${appt.appointment_id} cancelled`);
    flashId = appt.appointment_id;
    reload();
  } catch (error) {
    toast(error.message);
  }
}

let rescheduleTarget = null;
let rescheduleReload = null;

async function loadRescheduleTimes() {
  const select = $("#rs-time");
  const spec = rescheduleTarget.specialization || specForDoctorName(rescheduleTarget.doctor_name);
  select.replaceChildren(el("option", { value: "", text: "Loading…" }));
  if (!spec) {
    select.replaceChildren(el("option", { value: "", text: "Doctor not found" }));
    return;
  }
  try {
    const data = await api(`/availability?specialization=${encodeURIComponent(spec)}&date=${encodeURIComponent($("#rs-date").value)}`);
    const open = data.slots.filter((slot) => slot.is_available);
    select.replaceChildren(...(open.length
      ? open.map((slot) => el("option", { value: slot.time, text: slot.time }))
      : [el("option", { value: "", text: "No open times on this date" })]));
  } catch (error) {
    select.replaceChildren(el("option", { value: "", text: error.message }));
  }
}

function openReschedule(appt, reload) {
  rescheduleTarget = appt;
  rescheduleReload = reload;
  $("#rs-id").textContent = appt.appointment_id;
  $("#rs-who").textContent = `${appt.patient_name ? `${appt.patient_name} · ` : ""}${appt.doctor_name}, now ${prettyDate(appt.appointment_date, true)} at ${appt.appointment_time}`;
  $("#rs-date").value = appt.appointment_date;
  $("#rs-date").min = isoDate(new Date());
  setMsg($("#rs-msg"), "");
  $("#resched-dialog").showModal();
  loadRescheduleTimes();
}

function initAppointments() {
  for (const button of $$("#appts-tabs .tab")) button.addEventListener("click", () => switchApptsTab(button.dataset.tab));
  $("#appts-form").addEventListener("submit", (event) => { event.preventDefault(); loadHistory(); });
  $("#sch-date").addEventListener("change", (event) => {
    if (!event.target.value) return;
    state.schedule.date = event.target.value;
    loadSchedule();
  });
  $("#sch-prev").addEventListener("click", () => { state.schedule.date = shiftIso(state.schedule.date, -1); loadSchedule(); });
  $("#sch-next").addEventListener("click", () => { state.schedule.date = shiftIso(state.schedule.date, 1); loadSchedule(); });
  $("#sch-today").addEventListener("click", () => { state.schedule.date = isoDate(new Date()); loadSchedule(); });
  $("#sch-spec").addEventListener("change", loadSchedule);

  $("#rs-date").addEventListener("change", loadRescheduleTimes);
  $("#resched-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const time = $("#rs-time").value;
    if (!time) return;
    const button = $("#resched-form button[type=submit]");
    setLoading(button, true);
    try {
      await api("/reschedule", {
        method: "POST",
        body: { appointment_id: appointmentNumber(rescheduleTarget.appointment_id), new_date: $("#rs-date").value, new_time: time },
      });
      $("#resched-dialog").close();
      toast(`${rescheduleTarget.appointment_id} moved to ${prettyDate($("#rs-date").value, true)} at ${time}`);
      flashId = rescheduleTarget.appointment_id;
      rescheduleReload();
    } catch (error) {
      setMsg($("#rs-msg"), error.message, "error");
    } finally {
      setLoading(button, false);
    }
  });
}

// =====================================================================
// Analytics
// =====================================================================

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
  for (const step of [1, 2, 2.5, 5, 10]) if (step * magnitude >= value) return step * magnitude;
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
  const today = isoDate(new Date());
  entries.forEach(([day, count], index) => {
    const col = el("div", {
      class: "col",
      tabindex: "0",
      role: "button",
      title: "",
      "aria-label": `${prettyDate(day, true)}: ${count} appointments. Open schedule.`,
      onmouseenter: (event) => tooltip.show(event, [prettyDate(day, true), `${count} appointment${count === 1 ? "" : "s"}`, isStaff() ? "Click to open the schedule" : ""].filter(Boolean)),
      onmousemove: (event) => tooltip.move(event),
      onmouseleave: () => tooltip.hide(),
      onclick: () => {
        if (!isStaff()) return;
        tooltip.hide();
        state.schedule.date = day;
        location.hash = "appointments";
        switchApptsTab("schedule");
      },
    }, el("div", { class: `bar${day === today ? " today" : ""}`, style: `height:${(count / max) * 100}%` }));
    if (index % labelEvery === 0) col.append(el("span", { class: "xlabel", text: shortDate(day) }));
    chart.append(col);
  });

  $("#an-days-table").replaceChildren(
    el("thead", {}, el("tr", {}, el("th", { text: "Date" }), el("th", { class: "num", text: "Appointments" }))),
    el("tbody", {}, entries.map(([day, count]) => el("tr", {},
      el("td", { text: prettyDate(day, true) }), el("td", { class: "num", text: String(count) })))));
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
  try {
    const report = await api("/analytics/demand", {
      method: "POST",
      body: { start_date: $("#an-start").value || null, end_date: $("#an-end").value || null },
    });
    setMsg(msg, "");
    const status = report.appointments_by_status || {};
    const tiles = [
      ["Total appointments", report.total_appointments],
      ["Upcoming (booked)", (status.booked || 0) + (status.rescheduled || 0)],
      ["Completed", status.completed || 0],
      ["Cancelled or no-show", (status.cancelled || 0) + (status.no_show || 0)],
    ];
    $("#an-tiles").replaceChildren(...tiles.map(([label, value]) => el("div", { class: "tile" },
      el("div", { class: "tile-label", text: label }),
      el("div", { class: "tile-value", text: String(value) }))));

    renderDayChart(report.appointments_by_day || {});
    renderBarList($("#an-specs"), (report.demand_by_specialization || []).map((row) => ({
      label: capitalize(row.specialization),
      value: row.booked_appointments,
      sub: `${row.utilization_percent}% of capacity used (${row.occupied_slots} of ${row.capacity} slots)`,
      tooltip: [`${row.booked_appointments} appointments, ${row.booked_appointments - row.occupied_slots} cancelled`,
        `${row.total_slots} slots a day × ${report.period.days} days = ${row.capacity}`],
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
  $("#an-start").value = addDays(-14);
  $("#an-end").value = addDays(14);
  $("#analytics-form").addEventListener("submit", (event) => { event.preventDefault(); loadAnalytics(); });
  for (const chip of $$("[data-range]")) {
    chip.addEventListener("click", () => {
      const range = Number(chip.dataset.range);
      if (range === 30) { $("#an-start").value = addDays(-30); $("#an-end").value = addDays(30); }
      else if (range > 0) { $("#an-start").value = addDays(0); $("#an-end").value = addDays(range); }
      else { $("#an-start").value = addDays(range); $("#an-end").value = addDays(0); }
      loadAnalytics();
    });
  }
}

// =====================================================================
// Users (admin)
// =====================================================================

let flashUserId = null;

async function loadUsers() {
  try {
    state.users = (await api("/auth/users")).users || [];
    setMsg($("#users-msg"), "");
    renderUsers();
  } catch (error) {
    setMsg($("#users-msg"), error.message, "error");
  }
}

function renderUsers() {
  const query = $("#users-search").value.trim().toLowerCase();
  const role = $("#users-role-filter").value;
  const rows = state.users.filter((user) =>
    (!role || user.role === role) &&
    (!query || `${user.name} ${user.email}`.toLowerCase().includes(query)));

  $("#users-table tbody").replaceChildren(...rows.map((user) => {
    const self = user.id === state.user.id;
    const roleSelect = el("select", { class: "cell-select", "aria-label": `Role for ${user.email}`, disabled: self },
      ...Object.entries(ROLE_LABELS).map(([value, label]) => el("option", { value, text: label })));
    roleSelect.value = user.role;
    roleSelect.addEventListener("change", () => updateUser(user, { role: roleSelect.value }, () => { roleSelect.value = user.role; }));

    const checkbox = el("input", { type: "checkbox", disabled: self, "aria-label": `Allow ${user.email} to sign in` });
    checkbox.checked = user.is_active;
    const label = el("span", { text: user.is_active ? "Can sign in" : "Disabled" });
    checkbox.addEventListener("change", () => updateUser(user, { is_active: checkbox.checked }, () => { checkbox.checked = user.is_active; }));

    return el("tr", { class: [flashUserId === user.id ? "flash" : "", user.is_active ? "" : "muted-row"].join(" ").trim() || null },
      el("td", {}, user.name || "", self ? el("span", { class: "you-tag", text: "(you)" }) : null),
      el("td", { text: user.email }),
      el("td", {}, roleSelect),
      el("td", {}, el("label", { class: "switch" }, checkbox, el("span", { class: "track" }), label)),
      el("td", { text: prettyDateTime(user.created_at) }));
  }));
  flashUserId = null;
}

async function updateUser(user, changes, revert) {
  try {
    const updated = (await api(`/auth/users/${user.id}`, { method: "PATCH", body: changes })).user;
    Object.assign(user, updated);
    flashUserId = user.id;
    renderUsers();
    if ("is_active" in changes) toast(changes.is_active ? `${user.email} can sign in again` : `${user.email} can no longer sign in`);
    else toast(`${user.email} is now ${ROLE_LABELS[user.role]}`);
  } catch (error) {
    revert();
    toast(error.message);
  }
}

function generatePassword() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(14));
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

function initUsers() {
  $("#users-search").addEventListener("input", renderUsers);
  $("#users-role-filter").addEventListener("change", renderUsers);
  $("#add-user-btn").addEventListener("click", () => {
    $("#user-form").reset();
    $("#uf-password").value = generatePassword();
    setMsg($("#uf-msg"), "");
    $("#user-dialog").showModal();
    $("#uf-name").focus();
  });
  $("#uf-generate").addEventListener("click", () => { $("#uf-password").value = generatePassword(); });
  $("#user-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = $("#user-form button[type=submit]");
    setLoading(button, true);
    try {
      const created = (await api("/auth/users", {
        method: "POST",
        body: { name: $("#uf-name").value.trim(), email: $("#uf-email").value.trim(), role: $("#uf-role").value, password: $("#uf-password").value },
      })).user;
      $("#user-dialog").close();
      flashUserId = created.id;
      toast(`Account created for ${created.email}`);
      loadUsers();
    } catch (error) {
      setMsg($("#uf-msg"), error.message, "error");
    } finally {
      setLoading(button, false);
    }
  });
}

// =====================================================================
// Audit (admin)
// =====================================================================

async function loadAudit() {
  try {
    state.audit = (await api(`/audit/logs?limit=${$("#audit-limit").value}`)).audit_logs || [];
    setMsg($("#audit-msg"), "");
    renderAudit();
  } catch (error) {
    setMsg($("#audit-msg"), error.message, "error");
  }
}

function renderAudit() {
  const query = $("#audit-search").value.trim().toLowerCase();
  const rows = state.audit.filter((log) => !query ||
    [log.action, log.actor_email, log.resource_type, log.resource_id, JSON.stringify(log.details || {})].join(" ").toLowerCase().includes(query));
  $("#audit-table tbody").replaceChildren(...rows.map((log) => {
    const details = log.details && Object.keys(log.details).length ? JSON.stringify(log.details) : "";
    const failed = log.action === "login_failed";
    return el("tr", {},
      el("td", { text: prettyDateTime(log.created_at) }),
      el("td", { text: log.actor_email || (log.details && log.details.email) || "anonymous" }),
      el("td", { text: capitalize(log.actor_role || "") }),
      el("td", {}, el("span", { class: failed ? "badge badge-no_show" : "", text: failed ? "login failed" : "" }), failed ? null : el("code", { text: log.action })),
      el("td", { text: [log.resource_type, log.resource_id].filter(Boolean).join(" · ") }),
      el("td", { class: "details-cell", text: details, title: details }));
  }));
}

function initAudit() {
  $("#audit-limit").addEventListener("change", loadAudit);
  $("#audit-refresh").addEventListener("click", loadAudit);
  $("#audit-search").addEventListener("input", renderAudit);
}

// =====================================================================
// Boot
// =====================================================================

async function boot() {
  initGate();
  initChat();
  initBook();
  initAppointments();
  initAnalytics();
  initUsers();
  initAudit();
  window.addEventListener("hashchange", route);
  $("#signout-btn").addEventListener("click", () => {
    if (state.user) storage.remove(chatKey(), sessionStorage);
    endSession();
    toast("Signed out");
  });

  if (!state.token) {
    showGate();
    return;
  }
  try {
    state.user = await api("/auth/me");
    showApp();
  } catch (error) {
    if (error.status !== 401) showGate(error.message);
  }
}

boot();
