const STATUSES = ["Not watched", "In progress", "Watched"];
const ANNOUNCED = "Announced"; // Not out yet: shown with a release date, left out of totals.
const $ = (id) => document.getElementById(id);

let titles = [];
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

function save(title, field, value, path, body) {
  const startedIn = session;
  title[field] = value;
  const ticket = (title.latest[field] = ++edits);
  pending++;
  refreshTitle(title);
  queue = queue.then(async () => {
    try {
      if (startedIn !== session) return;
      await api("PUT", path, body);
      title.saved[field] = value;
    } catch (error) {
      if (startedIn !== session) return;
      if (error.status === 401) return showAuth("Your session ended. Log in again.");
      // Undo only if the user hasn't changed the same field again since.
      if (title.latest[field] === ticket) {
        title[field] = title.saved[field];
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
    session++;
    clearFilters();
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
  titles = data.titles;
  for (const title of titles) {
    title.saved = { status: title.status, runtime: title.runtime };
    title.latest = {};
  }
  $("username").textContent = data.username;
  $("auth").hidden = true;
  $("tracker").hidden = false;

  const select = $("filter-collection");
  const chosen = select.value;
  select.replaceChildren(new Option("All collections", ""), ...collections().map((name) => new Option(name)));
  select.value = chosen;
  fillCompanies();
  renderSummary();
  renderList();
}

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

function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

const formatHours = (hours) => hours.toLocaleString(undefined, { maximumFractionDigits: 1 });

function totals(group) {
  const sum = (items) => items.reduce((hours, title) => hours + (title.runtime ?? 0), 0);
  const watched = group.filter((title) => title.status === "Watched");
  return {
    count: group.length,
    watched: watched.length,
    percent: group.length ? Math.round((watched.length / group.length) * 100) : 0,
    watchedHours: sum(watched),
    remainingHours: sum(group) - sum(watched),
    missing: group.filter((title) => title.runtime === null).length,
  };
}

// Missing runtimes make the hours an undercount, so say so instead of implying nothing is left.
function describeHours(total) {
  if (total.missing === total.count) return "No runtimes added yet";
  const hours = `${formatHours(total.watchedHours)} h watched, ${formatHours(total.remainingHours)} h left`;
  return total.missing ? `${hours} (${total.missing} without a runtime)` : hours;
}

function renderSummary() {
  const released = titles.filter((title) => title.collection !== ANNOUNCED);
  const all = totals(released);
  $("total-watched").textContent = `${all.watched} of ${all.count}`;
  $("total-detail").textContent =
    `watched (${all.percent}%). ${describeHours(all)}.`;

  $("summary").replaceChildren(...collections().filter((name) => name !== ANNOUNCED).map((name) => {
    const group = released.filter((title) => title.collection === name);
    const total = totals(group);
    const cells = element("div", { className: "cells", ariaHidden: "true" }, ...group.map((title) => {
      const cell = element("i", { title: `${title.title} (${title.year}): ${title.status}` });
      cell.dataset.status = title.status;
      return cell;
    }));
    return element("div", { className: "strip-row" },
      element("h3", { textContent: name }),
      cells,
      element("p", { className: "figures" },
        `${total.watched} of ${total.count} watched (${total.percent}%)`,
        element("span", { textContent: describeHours(total) })));
  }));

  $("runtime-note").textContent = all.missing
    ? "Runtimes are shared: add one and it fills in for everyone."
    : "";
}

function renderList() {
  const search = $("search").value.trim().toLowerCase();
  const collection = $("filter-collection").value;
  const company = $("filter-company").value;
  const status = $("filter-status").value;
  const visible = titles.filter((title) =>
    (!collection || title.collection === collection)
    && (!company || title.companies.includes(company))
    && (!status || title.status === status)
    && `${title.title} ${title.collection === ANNOUNCED ? title.release ?? "" : title.year} ${title.companies.join(" ")}`.toLowerCase().includes(search));

  $("list").replaceChildren(...collections().flatMap((name) => {
    const group = visible.filter((title) => title.collection === name);
    return group.length
      ? [element("h3", { textContent: name }), element("ul", {}, ...group.map(renderTitle))]
      : [];
  }));
  $("empty").hidden = visible.length > 0;
}

/** Turns "2027-12-17", "2027-10", "2027" or null into words. */
function describeRelease(release) {
  if (!release) return "No release date yet";
  const [year, month, day] = release.split("-").map(Number);
  if (!month) return `Due ${year}`;
  const date = new Date(year, month - 1, day ?? 1);
  return `Due ${date.toLocaleDateString(undefined, { year: "numeric", month: "long", day: day && "numeric" })}`;
}

function describeTitle(title) {
  const facts = title.collection === ANNOUNCED ? [title.format] : [title.year, title.format];
  if (title.seasons) facts.push(`${title.seasons} ${title.seasons === 1 ? "season" : "seasons"}`);
  return element("div", { className: "name" },
    element("b", { textContent: title.title }),
    element("span", { textContent: facts.join(", ") }),
    element("span", { textContent: title.companies.join(", ") }));
}

function renderTitle(title) {
  if (title.collection === ANNOUNCED) {
    return element("li", { className: "title" }, describeTitle(title),
      element("span", { className: "release", textContent: describeRelease(title.release) }));
  }

  const status = element("div", { className: "status", role: "group", ariaLabel: `Status of ${title.title}` },
    ...STATUSES.map((value) => element("button", {
      type: "button",
      value,
      textContent: value,
      onclick: () => {
        if (title.status !== value) save(title, "status", value, `titles/${title.id}/status`, { status: value });
      },
    })));

  const input = element("input", {
    type: "text",
    ariaLabel: `Runtime of ${title.title} in hours`,
    placeholder: "Add",
    onchange: () => {
      const hours = parseRuntime(input.value);
      if (hours === undefined) {
        toast("Enter a runtime like 2.1, 2h 6m or 126m, up to 2000 hours.");
        refreshTitle(title);
      } else {
        save(title, "runtime", hours, `titles/${title.id}/runtime`, { hours });
      }
    },
  });

  title.row = element("li", { className: "title" },
    describeTitle(title),
    element("label", { className: "runtime" }, input, "hrs"),
    status);
  updateRow(title);
  return title.row;
}

function updateRow(title) {
  for (const button of title.row.querySelectorAll(".status button")) {
    button.ariaPressed = String(button.value === title.status);
  }
  title.row.querySelector("input").value = title.runtime === null ? "" : Number(title.runtime.toFixed(2));
}

// Updates in place: a row stays put after a change even if it no longer matches the status filter.
function refreshTitle(title) {
  if (title.row) updateRow(title);
  renderSummary();
}

/** Returns hours, null for blank (clears the runtime), or undefined when the text isn't a valid runtime. */
function parseRuntime(text) {
  const value = text.trim().toLowerCase().replace(",", ".");
  if (!value) return null;
  const inHours = value.match(/^(\d*\.?\d+)\s*(?:h|hrs?|hours?)?$/);
  const withMinutes = value.match(/^(?:(\d+)\s*(?:h|hrs?|hours?)\s*)?(\d+)\s*(?:m|mins?|minutes?)$/);
  if (!inHours && !withMinutes) return undefined;
  const hours = inHours ? Number(inHours[1]) : Number(withMinutes[1] ?? 0) + Number(withMinutes[2]) / 60;
  return hours > 0 && hours <= 2000 ? hours : undefined;
}

function clearFilters() {
  $("search").value = $("filter-collection").value = $("filter-company").value = $("filter-status").value = "";
}

$("search").oninput = renderList;
$("filter-collection").onchange = renderList;
$("filter-company").onchange = renderList;
$("filter-status").onchange = renderList;
$("clear-filters").onclick = () => {
  clearFilters();
  renderList();
  $("search").focus();
};

let toastTimer;
function toast(message) {
  $("toast").textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").textContent = ""), 6000);
}

// Pick up changes made on other devices when the user comes back to this tab.
document.addEventListener("visibilitychange", async () => {
  if (document.hidden || $("tracker").hidden || pending || document.activeElement?.closest(".runtime")) return;
  try {
    await load();
  } catch (error) {
    if (error.status === 401) showAuth("Your session ended. Log in again.");
  }
});

load().catch((error) => showAuth(error.status === 401 ? "" : error.message));
