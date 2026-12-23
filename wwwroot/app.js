const ANNOUNCED = "Announced"; // Not out yet: shown with a release date, left out of totals.
// Label, value to sort by, and direction. Titles arrive from the server oldest first.
const SORTS = {
  "year-asc": ["Oldest first", (title) => (isReleased(title) ? title.year : title.release), 1],
  "year-desc": ["Newest first", (title) => (isReleased(title) ? title.year : title.release), -1],
  "name-asc": ["Name A to Z", (title) => title.title, 1],
  "name-desc": ["Name Z to A", (title) => title.title, -1],
  "length-asc": ["Shortest first", (title) => title.runtime, 1],
  "length-desc": ["Longest first", (title) => title.runtime, -1],
};
const $ = (id) => document.getElementById(id);

let titles = [];
let collection = ""; // Selected tab. Empty means all.
let status = ""; // Selected status filter. Empty means any.
let registering = false;
let session = 0; // Bumped on login/logout so late responses for a previous user are ignored.

// ---------- Server ----------

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function api(method, path, body) {
  let response;
  try {
    response = await fetch(`/api/${path}`, {
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "Can't reach the server. Check your connection and try again.");
  }
  if (response.ok) return response.status === 204 ? null : response.json();
  const data = await response.json().catch(() => null);
  const fallback = response.status === 429
    ? "Too many attempts. Wait a minute and try again."
    : "Something went wrong on the server. Try again.";
  throw new ApiError(response.status, data?.error ?? fallback);
}

// Saves run one at a time in click order, so the last choice always wins.
let queue = Promise.resolve();
let pending = 0;
let edits = 0;

function saveStatus(title, status) {
  const startedIn = session;
  title.status = status;
  const ticket = (title.latestEdit = ++edits);
  pending++;
  refreshTitle(title);
  queue = queue.then(async () => {
    try {
      if (startedIn !== session) return;
      await api("PUT", `titles/${title.id}/status`, { status });
      title.savedStatus = status;
    } catch (error) {
      if (startedIn !== session) return;
      if (error.status === 401) return showAuth("Your session ended. Log in again.");
      // Undo only if the user hasn't changed this title again since.
      if (title.latestEdit === ticket) {
        title.status = title.savedStatus;
        refreshTitle(title);
      }
      toast(`${title.title} was not saved. ${error.message}`);
    } finally {
      pending--;
    }
  });
}

// ---------- Log in ----------

function showAuth(message = "") {
  session++;
  titles = [];
  $("list").replaceChildren();
  $("password-dialog").close();
  $("tracker").hidden = true;
  $("auth").hidden = false;
  $("auth-error").textContent = message;
}

function setRegistering(value) {
  registering = value;
  const action = value ? "Create account" : "Log in";
  $("auth-title").textContent = action;
  $("auth-submit").textContent = action;
  $("auth-toggle").textContent = value ? "Already have an account? Log in" : "New here? Create an account";
  $("auth-hint").hidden = !value;
  $("auth-form").password.autocomplete = value ? "new-password" : "current-password";
  $("auth-error").textContent = "";
}

$("auth-toggle").onclick = () => setRegistering(!registering);
$("show-password").onchange = (event) => {
  $("auth-form").password.type = event.target.checked ? "text" : "password";
};

$("auth-form").onsubmit = async (event) => {
  event.preventDefault();
  const form = event.target;
  $("auth-error").textContent = "";
  $("auth-submit").disabled = true;
  try {
    await api("POST", registering ? "register" : "login", {
      username: form.username.value,
      password: form.password.value,
    });
    form.reset();
    setRegistering(false);
    form.password.type = "password";
    session++;
    resetView();
    await load();
  } catch (error) {
    $("auth-error").textContent = error.message;
  } finally {
    $("auth-submit").disabled = false;
  }
};

$("logout").onclick = async () => {
  await queue;
  try {
    await api("POST", "logout");
    showAuth();
  } catch (error) {
    toast(error.message);
  }
};

$("open-password").onclick = () => {
  $("password-form").reset();
  $("password-form").username.value = $("username").textContent;
  $("password-error").textContent = "";
  $("password-dialog").showModal();
};
$("password-cancel").onclick = () => $("password-dialog").close();
$("password-form").onsubmit = async (event) => {
  event.preventDefault();
  const form = event.target;
  $("password-error").textContent = "";
  try {
    await api("POST", "password", { current: form.current.value, new: form.new.value });
    $("password-dialog").close();
    toast("Password changed.");
    await load();
  } catch (error) {
    if (error.status === 401) showAuth("Your session ended. Log in again.");
    else $("password-error").textContent = error.message;
  }
};

// ---------- Tracker ----------

async function load() {
  const startedIn = session;
  const editsBefore = edits;
  const data = await api("GET", "watchlist");
  // Skip stale data: the user switched accounts or changed something while this was loading.
  if (startedIn !== session || editsBefore !== edits) return;
  if (data.isAdmin) return loadAdmin(data.username);
  showTracker(data.username, false);
  titles = data.titles;
  for (const title of titles) title.savedStatus = title.status;

  fillCompanies();
  render();
}

function showTracker(username, isAdmin) {
  $("username").textContent = username;
  $("auth").hidden = true;
  $("tracker").hidden = false;
  $("categories").hidden = $("watchlist").hidden = isAdmin;
  $("admin").hidden = !isAdmin;
}

// ---------- Admin ----------

async function loadAdmin(username) {
  const startedIn = session;
  const { users, usesDefaultPassword } = await api("GET", "admin/users");
  if (startedIn !== session) return;
  showTracker(username, true);
  $("admin-warning").hidden = !usesDefaultPassword;

  const sum = (items, key) => items.reduce((total, item) => total + item[key], 0);
  const rows = users
    .map((user) => ({
      ...user,
      watched: sum(user.categories, "watched"),
      count: sum(user.categories, "count"),
      hours: sum(user.categories, "hours"),
    }))
    .sort((a, b) => b.hours - a.hours || a.username.localeCompare(b.username));
  $("admin-summary").textContent = `${rows.length} ${rows.length === 1 ? "user" : "users"}`;
  $("users").hidden = rows.length === 0;
  if (!rows.length) return;

  const date = (value) => (value ? new Date(value).toLocaleDateString(undefined, { dateStyle: "medium" }) : "Never");
  const amount = ({ hours, watched, count }) => element("td", { className: "amount" },
    formatDuration(hours), element("span", { textContent: `${watched}/${count}` }));
  const heading = (text, className = "") => element("th", { scope: "col", textContent: text, className });
  const names = rows[0].categories.map((category) => category.name);

  $("users").replaceChildren(
    element("thead", {}, element("tr", {}, heading("User"), heading("Total", "amount"),
      ...names.map((name) => heading(name, "amount")), heading("Joined"), heading("Last update"))),
    element("tbody", {}, ...rows.map((user) => element("tr", {},
      element("th", { scope: "row", textContent: user.username }),
      amount(user),
      ...user.categories.map(amount),
      element("td", { textContent: date(user.joined) }),
      element("td", { textContent: date(user.lastActive) })))));
}

// ---------- Watchlist ----------

/** Company options, most titles first, e.g. "Marvel Studios (66)". */
function fillCompanies() {
  const counts = new Map();
  for (const name of titles.flatMap((title) => title.companies)) counts.set(name, (counts.get(name) ?? 0) + 1);
  const select = $("filter-company");
  const chosen = select.value;
  select.replaceChildren(new Option("All companies", ""), ...[...counts]
    .sort(([a, countA], [b, countB]) => countB - countA || a.localeCompare(b))
    .map(([name, count]) => new Option(`${name} (${count})`, name)));
  select.value = chosen;
}

const collections = () => [...new Set(titles.map((title) => title.collection))];
const isReleased = (title) => title.collection !== ANNOUNCED;
const inTab = (title) => !collection || title.collection === collection;

function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

/** 2.1 becomes "2h 6m". */
function formatDuration(hours) {
  const minutes = Math.round(hours * 60);
  const parts = [];
  if (minutes >= 60) parts.push(`${Math.floor(minutes / 60)}h`);
  if (minutes % 60 || !minutes) parts.push(`${minutes % 60}m`);
  return parts.join(" ");
}

function totals(group) {
  const sum = (items) => items.reduce((hours, title) => hours + (title.runtime ?? 0), 0);
  const watched = group.filter((title) => title.status === "Watched");
  return {
    count: group.length,
    watched: watched.length,
    percent: group.length ? Math.round((watched.length / group.length) * 100) : 0,
    watchedHours: sum(watched),
    remainingHours: sum(group) - sum(watched),
  };
}

function render() {
  renderTabs();
  renderProgress();
  renderList();
}

/** Everything that changes when a title is marked, apart from the title's own row. */
function renderProgress() {
  updateTabs();
  renderHeadline();
  renderNext();
  renderStatuses();
}

function renderTabs() {
  $("tabs").replaceChildren(...["", ...collections()].map((name) => element("button", {
    type: "button",
    value: name,
    onclick: (event) => {
      collection = name;
      if (name === ANNOUNCED) status = "";
      renderProgress();
      renderList();
      event.currentTarget.scrollIntoView({ block: "nearest", inline: "center" });
    },
  }, element("b", { textContent: name || "All" }), element("span"))));
}

function updateTabs() {
  for (const tab of $("tabs").children) {
    const group = titles.filter((title) => (tab.value ? title.collection === tab.value : isReleased(title)));
    const total = totals(group);
    tab.ariaPressed = String(tab.value === collection);
    tab.lastChild.textContent = tab.value === ANNOUNCED ? `${total.count} coming` : `${total.watched} of ${total.count}`;
  }
}

function renderHeadline() {
  const announced = collection === ANNOUNCED;
  const group = titles.filter((title) => inTab(title) && (announced || isReleased(title)));
  const total = totals(group);
  $("time").hidden = $("strip").hidden = announced;
  if (announced) {
    $("total-watched").textContent = total.count;
    $("total-detail").textContent = "titles on the way. You can mark them once they are out.";
    $("running-total").textContent = `${total.count} titles on the way`;
    return;
  }

  $("total-watched").textContent = `${total.watched} of ${total.count}`;
  $("total-detail").textContent = `watched (${total.percent}%)`;
  $("total-time").textContent = formatDuration(total.watchedHours);
  $("time-detail").textContent = `watched, ${formatDuration(total.remainingHours)} to go`;
  $("running-total").textContent =
    `${collection || "All titles"}: ${total.watched} of ${total.count} watched, ${formatDuration(total.watchedHours)}`;
  $("strip").replaceChildren(...group.map((title) => {
    const cell = element("i", { title: `${title.title} (${title.year}): ${title.status}` });
    cell.dataset.status = title.status;
    return cell;
  }));
}

/** Titles already started come first, then the next ones not watched yet. */
function renderNext() {
  const hadFocus = $("next-list").contains(document.activeElement);
  const group = titles.filter((title) => inTab(title) && isReleased(title));
  const next = ["In progress", "Not watched"]
    .flatMap((value) => group.filter((title) => title.status === value))
    .slice(0, 3);
  $("next").hidden = next.length === 0;
  $("next-list").replaceChildren(...next.map((title) => element("li", {},
    element("b", { textContent: title.title }),
    element("span", { textContent: [title.status === "In progress" && "In progress", title.year, describeLength(title)].filter(Boolean).join(", ") }),
    element("button", {
      type: "button",
      className: "primary",
      textContent: "Mark watched",
      ariaLabel: `Mark ${title.title} watched`,
      onclick: () => mark(title, "Watched"),
    }))));
  if (hadFocus) $("next-list").querySelector("button")?.focus();
}

function renderStatuses() {
  const group = titles.filter((title) => inTab(title) && isReleased(title));
  const focused = document.activeElement?.closest("#statuses button")?.value;
  $("statuses").hidden = collection === ANNOUNCED;
  $("statuses").replaceChildren(...["", "Not watched", "In progress", "Watched"].map((value) => element("button", {
    type: "button",
    value,
    ariaPressed: String(value === status),
    textContent: value ? `${value} ${group.filter((title) => title.status === value).length}` : "Any",
    onclick: () => {
      status = value;
      renderStatuses();
      renderList();
    },
  })));
  if (focused !== undefined) [...$("statuses").children].find((button) => button.value === focused).focus();
}

/** Sorts one category. Titles without a value, such as no release date, go last in either direction. */
function sortTitles(group) {
  const [, valueOf, direction] = SORTS[$("sort").value];
  if (group.every((title) => valueOf(title) === null)) return group; // Announced titles have no length.
  const ordered = direction < 0 ? group.toReversed() : [...group]; // Ties follow the direction too.
  return ordered.sort((a, b) => {
    const [x, y] = [valueOf(a), valueOf(b)];
    if (x === null || y === null) return (x === null) - (y === null);
    return direction * (typeof x === "string" ? x.localeCompare(y, undefined, { numeric: true }) : x - y);
  });
}

function renderList() {
  const search = $("search").value.trim().toLowerCase();
  const company = $("filter-company").value;
  const visible = titles.filter((title) =>
    inTab(title)
    && (!company || title.companies.includes(company))
    && (!status || title.status === status)
    && `${title.title} ${isReleased(title) ? title.year : title.release ?? ""} ${title.companies.join(" ")}`.toLowerCase().includes(search));

  $("list").replaceChildren(...collections().flatMap((name) => {
    const group = sortTitles(visible.filter((title) => title.collection === name));
    return group.length
      ? [element("h3", { textContent: name, className: collection ? "sr-only" : "" }), element("ul", {}, ...group.map(renderTitle))]
      : [];
  }));
  $("empty").hidden = visible.length > 0;
  $("empty-text").textContent = `Nothing matches${collection ? ` in ${collection}` : ""}.`;
}

/** Turns "2027-12-17", "2027-10", "2027" or null into words. */
function describeRelease(release) {
  if (!release) return "No date yet";
  const [year, month, day] = release.split("-").map(Number);
  if (!month) return String(year);
  const date = new Date(year, month - 1, day ?? 1);
  return date.toLocaleDateString(undefined, { year: "numeric", month: "long", day: day && "numeric" });
}

const describeLength = (title) => (title.runtime === null ? "" : formatDuration(title.runtime));

function describeCompanies(companies) {
  const line = element("span", { textContent: companies.slice(0, 2).join(", ") });
  if (companies.length > 2) {
    line.append(" ", element("button", {
      type: "button",
      className: "link",
      textContent: `and ${companies.length - 2} more`,
      onclick: () => (line.textContent = companies.join(", ")),
    }));
  }
  return line;
}

function describeTitle(title) {
  const facts = [title.format];
  if (isReleased(title)) facts.unshift(title.year);
  if (title.seasons) facts.push(`${title.seasons} ${title.seasons === 1 ? "season" : "seasons"}`);
  return element("div", { className: "name" },
    element("b", { textContent: title.title }),
    element("span", { textContent: facts.join(", ") }),
    describeCompanies(title.companies));
}

function renderTitle(title) {
  if (!isReleased(title)) {
    return element("li", { className: "title announced" }, describeTitle(title),
      element("span", { className: "release", textContent: describeRelease(title.release) }));
  }

  title.row = element("li", { className: "title" },
    element("button", {
      type: "button",
      className: "tick",
      ariaLabel: `Watched: ${title.title}`,
      onclick: () => mark(title, title.status === "Watched" ? "Not watched" : "Watched"),
    }),
    describeTitle(title),
    element("span", { className: "duration", textContent: describeLength(title) }),
    element("button", {
      type: "button",
      className: "progress",
      onclick: () => mark(title, title.status === "In progress" ? "Not watched" : "In progress"),
    }));
  updateRow(title);
  return title.row;
}

function updateRow(title) {
  title.row.dataset.status = title.status;
  title.row.querySelector(".tick").ariaPressed = String(title.status === "Watched");
  const started = title.status === "In progress";
  const progress = title.row.querySelector(".progress");
  progress.textContent = started ? "In progress" : "Start";
  progress.ariaLabel = started ? `In progress: ${title.title}. Set back to not watched` : `Start ${title.title}`;
}

/** Saves a new status and offers to undo it. */
function mark(title, value) {
  const previous = title.status;
  saveStatus(title, value);
  const messages = {
    "Watched": `${title.title}: watched, ${describeLength(title)} added`,
    "In progress": `${title.title}: in progress`,
    "Not watched": `${title.title}: back to not watched`,
  };
  toast(messages[value], () => saveStatus(title, previous));
}

// Updates in place: a row stays put after a change even if it no longer matches the status filter.
function refreshTitle(title) {
  if (title.row) updateRow(title);
  renderProgress();
}

function resetView() {
  collection = status = $("search").value = $("filter-company").value = "";
}

$("search").oninput = renderList;
$("filter-company").onchange = renderList;
$("sort").append(...Object.entries(SORTS).map(([value, [label]]) => new Option(label, value)));
$("sort").value = localStorage.getItem("sort") in SORTS ? localStorage.getItem("sort") : "year-asc";
$("sort").onchange = () => {
  localStorage.setItem("sort", $("sort").value);
  renderList();
};
$("clear-filters").onclick = () => {
  resetView();
  render();
  $("search").focus();
};

let toastTimer;
function toast(message, undo) {
  $("toast-text").textContent = message;
  $("toast-undo").hidden = !undo;
  $("toast-undo").onclick = () => {
    undo();
    hideToast();
  };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, 6000);
}

function hideToast() {
  $("toast-text").textContent = "";
  $("toast-undo").hidden = true;
}

// Keep the total in view while the headline is scrolled away.
new IntersectionObserver(([entry]) => {
  $("running-total").hidden = entry.isIntersecting;
}).observe($("headline"));

// Pick up changes made on other devices when the user comes back to this tab.
document.addEventListener("visibilitychange", async () => {
  if (document.hidden || $("tracker").hidden || pending) return;
  try {
    await load();
  } catch (error) {
    if (error.status === 401) showAuth("Your session ended. Log in again.");
  }
});

load().catch((error) => showAuth(error.status === 401 ? "" : error.message));
