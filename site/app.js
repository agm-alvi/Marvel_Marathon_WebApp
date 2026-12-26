import * as backend from "./backend.js";
import { refreshFriends, startFriends, stopFriends } from "./friends.js";
import {
  $, describeProgress, element, formatDuration, hideToast, measure, placePopover, progress, seasonKey, toast,
} from "./ui.js";

const ANNOUNCED = "Announced"; // Not out yet: shown with a release date, left out of totals.
// Label, value to sort by, and direction. The catalog is loaded oldest first.
const SORTS = {
  "year-asc": ["Oldest first", (title) => (isReleased(title) ? title.year : title.release), 1],
  "year-desc": ["Newest first", (title) => (isReleased(title) ? title.year : title.release), -1],
  "name-asc": ["Name A to Z", (title) => title.title, 1],
  "name-desc": ["Name Z to A", (title) => title.title, -1],
  "length-asc": ["Shortest first", (title) => title.runtime, 1],
  "length-desc": ["Longest first", (title) => title.runtime, -1],
};

let titles = [];
let user = null;
let stopWatching = () => {};
let collection = ""; // Selected tab. Empty means all.
let status = ""; // Selected status filter. Empty means any.
let registering = false;

// ---------- Catalog ----------

/** Loads marvel_catalog.json. Categories keep their order in the file; titles inside each are sorted by year. */
async function loadCatalog() {
  const response = await fetch("marvel_catalog.json");
  if (!response.ok) throw new Error(`marvel_catalog.json: ${response.status}`);
  const entries = await response.json();
  const order = [...new Set(entries.map((entry) => entry.collection))];
  return entries
    .map((entry) => ({
      ...entry,
      release: entry.release ?? null,
      runtime: entry.minutes ? entry.minutes / 60 : null,
    }))
    .map((title) => Object.assign(title, isReleased(title) ? progress(title, {}) : { status: null }))
    .sort((a, b) => order.indexOf(a.collection) - order.indexOf(b.collection) || (a.year ?? 0) - (b.year ?? 0));
}

// ---------- Saving ----------

function applyStatuses(statuses) {
  let changed = false;
  for (const title of titles.filter(isReleased)) {
    const next = progress(title, statuses);
    if (title.status === next.status && String(title.seasonsDone) === String(next.seasonsDone)) continue;
    Object.assign(title, next);
    // Rows are updated in place: they stay put even if they no longer match the status filter.
    if (title.row) updateRow(title);
    changed = true;
  }
  return changed;
}

/** Seasons are only saved one by one while a show is watched in part. */
function saveStatus(title, value, seasonsDone = []) {
  const statuses = { [title.id]: value };
  for (const index of title.seasonsDone.keys()) {
    statuses[seasonKey(title, index)] = value === "In progress" && seasonsDone[index] ? "Watched" : "Not watched";
  }
  backend.saveStatuses(user.uid, statuses)
    .catch((error) => toast(`${title.title} was not saved. ${backend.describeError(error)}`));
}

// ---------- Log in ----------

function showAuth(message = "") {
  stopWatching();
  stopFriends();
  user = null;
  $("list").replaceChildren();
  $("password-dialog").close();
  hideToast();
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
  $("auth-hint").hidden = $("auth-name").hidden = !value;
  $("auth-form").displayName.disabled = !value;
  $("auth-form").password.minLength = value ? 8 : 0;
  $("auth-form").password.autocomplete = value ? "new-password" : "current-password";
  $("auth-reset").hidden = value;
  showAuthMessage();
}

function showAuthMessage(error = "", info = "") {
  $("auth-error").textContent = error;
  $("auth-info").textContent = info;
}

/** Runs one log in action with the buttons locked. onUser below opens the tracker when it succeeds. */
async function attempt(action) {
  showAuthMessage();
  const buttons = $("auth-form").querySelectorAll("button");
  for (const button of buttons) button.disabled = true;
  try {
    await action();
  } catch (error) {
    showAuthMessage(backend.describeError(error));
  } finally {
    for (const button of buttons) button.disabled = false;
  }
}

$("auth-toggle").onclick = () => setRegistering(!registering);
$("show-password").onchange = (event) => {
  $("auth-form").password.type = event.target.checked ? "text" : "password";
};
$("auth-google").onclick = () => attempt(backend.logInWithGoogle);
$("auth-form").onsubmit = (event) => {
  event.preventDefault();
  const { displayName, email, password } = event.target;
  if (registering && password.value.length < 8) return showAuthMessage("Use at least 8 characters for the password.");
  attempt(() => (registering
    ? backend.register(displayName.value.trim() || email.value.split("@")[0], email.value.trim(), password.value)
    : backend.logIn(email.value.trim(), password.value)));
};
$("auth-reset").onclick = () => {
  const { email } = $("auth-form");
  if (!email.reportValidity()) return;
  attempt(async () => {
    await backend.resetPassword(email.value.trim());
    showAuthMessage("", "If that email has an account, a reset link is on its way. Check your spam folder too.");
  });
};

$("logout").onclick = () => backend.logOut().catch((error) => toast(backend.describeError(error)));

$("open-password").onclick = () => {
  $("password-form").reset();
  $("password-form").username.value = user.email;
  $("password-error").textContent = "";
  $("password-dialog").showModal();
};
$("password-cancel").onclick = () => $("password-dialog").close();
$("password-form").onsubmit = async (event) => {
  event.preventDefault();
  const form = event.target;
  $("password-error").textContent = "";
  try {
    await backend.changePassword(form.current.value, form.new.value);
    $("password-dialog").close();
    toast("Password changed.");
  } catch (error) {
    $("password-error").textContent = error.code === "auth/invalid-credential" || error.code === "auth/wrong-password"
      ? "Current password is incorrect."
      : backend.describeError(error);
  }
};

function openTracker(profile) {
  stopWatching();
  user = profile;
  $("auth-form").reset();
  $("auth-form").password.type = "password";
  setRegistering(false);
  resetView();
  $("username").textContent = user.name;
  $("open-password").hidden = !user.hasPassword;
  $("open-admin").hidden = !user.isAdmin;
  showView("watchlist");

  let first = true;
  stopWatching = backend.watchList(user.uid, ({ statuses }) => {
    const changed = applyStatuses(statuses);
    if (first) {
      first = false;
      $("auth").hidden = true;
      $("tracker").hidden = false;
      fillCompanies();
      render();
      startFriends(user, titles.filter(isReleased), statuses, showView);
    } else if (changed) {
      renderProgress();
      refreshFriends(statuses);
    }
  }, (error) => showAuth(backend.describeError(error)));
}

/** Shows one page: "watchlist", "friends", "compare" or "admin". */
function showView(name) {
  for (const id of ["watchlist", "friends", "compare", "admin"]) $(id).hidden = id !== name;
  $("categories").hidden = name !== "watchlist";
  if (name === "watchlist" || name === "friends") $(name).prepend($("verify"));
  $("open-watchlist").ariaCurrent = name === "watchlist" ? "page" : null;
  $("open-friends").ariaCurrent = name === "friends" || name === "compare" ? "page" : null;
}

$("open-watchlist").onclick = () => showView("watchlist");
$("open-friends").onclick = () => showView("friends");
placePopover($("menu"), $("open-menu"));
$("menu").onclick = () => $("menu").hidePopover();

// ---------- Admin ----------

$("open-admin").onclick = async () => {
  try {
    renderUsers(await backend.listUsers());
    showView("admin");
  } catch (error) {
    toast(backend.describeError(error));
  }
};

function renderUsers(users) {
  const released = titles.filter(isReleased);
  const names = [...new Set(released.map((title) => title.collection))];
  const rows = users
    .map((person) => ({
      ...person,
      total: measure(released, person.statuses),
      categories: names.map((name) => measure(released.filter((title) => title.collection === name), person.statuses)),
    }))
    .sort((a, b) => b.total.hours - a.total.hours || a.name.localeCompare(b.name));
  $("admin-summary").textContent = `${rows.length} ${rows.length === 1 ? "user" : "users"}`;

  const date = (value) => value?.toLocaleDateString(undefined, { dateStyle: "medium" }) ?? "";
  const amount = ({ hours, watched, count }) => element("td", { className: "amount" },
    formatDuration(hours), element("span", { textContent: `${watched}/${count}` }));
  const heading = (text, className = "") => element("th", { scope: "col", textContent: text, className });

  $("users").replaceChildren(
    element("thead", {}, element("tr", {}, heading("User"), heading("Total", "amount"),
      ...names.map((name) => heading(name, "amount")), heading("Joined"), heading("Last update"))),
    element("tbody", {}, ...rows.map((person) => element("tr", {},
      element("th", { scope: "row" }, person.name, element("span", { textContent: person.email })),
      amount(person.total),
      ...person.categories.map(amount),
      element("td", { textContent: date(person.joined) }),
      element("td", { textContent: date(person.updated) })))));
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

function totals(group) {
  const sum = (items) => items.reduce((hours, title) => hours + (title.runtime ?? 0), 0);
  const watched = group.filter((title) => title.status === "Watched");
  const watchedHours = group.reduce((hours, title) => hours + (title.hours ?? 0), 0);
  return {
    count: group.length,
    watched: watched.length,
    percent: group.length ? Math.round((watched.length / group.length) * 100) : 0,
    watchedHours,
    remainingHours: sum(group) - watchedHours,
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
  $("time").hidden = $("progress-map").hidden = announced;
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
  $("squares").replaceChildren(...collections().filter((name) => name !== ANNOUNCED && (!collection || name === collection))
    .map((name) => renderSquares(name, group.filter((title) => title.collection === name))));
}

/** One square per title, oldest first, filling each column from the top. */
function renderSquares(name, group) {
  const watched = group.filter((title) => title.status === "Watched").length;
  return element("section", {},
    element("h3", {}, name, element("span", { textContent: `${watched}/${group.length}` })),
    element("div", { className: "squares" }, ...group.map((title) => {
      const square = element("i", { title: `${title.title} (${title.year}): ${describeProgress(title)}`, onclick: () => showTitle(title) });
      square.dataset.status = title.status;
      square.style.setProperty("--done", `${title.percent}%`);
      return square;
    })));
}

/** Scrolls to a title in the list and highlights it for a moment. Filters that hide it are cleared. */
function showTitle(title) {
  if (!title.row?.isConnected) {
    status = $("search").value = $("filter-company").value = "";
    renderStatuses();
    renderList();
  }
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  title.row.scrollIntoView({ block: "center", behavior: calm ? "auto" : "smooth" });
  title.row.querySelector(".tick").focus({ preventScroll: true });
  title.row.animate([{ background: "#ffe08a" }, { background: "#ffe08a", offset: .7 }, { background: "transparent" }], 5000);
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
    element("span", { textContent: [title.status === "In progress" && describeProgress(title), title.year, title.hours ? `${formatDuration(title.runtime - title.hours)} left` : describeLength(title)].filter(Boolean).join(", ") }),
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

/** A menu that opens under a show, with a checkbox and the length of each season. */
function renderSeasons(title) {
  return element("details", { className: "seasons" },
    element("summary", {}, element("span", { className: "season-count" })),
    element("div", { role: "group", ariaLabel: `Seasons of ${title.title}` },
      ...title.seasonMinutes.map((minutes, index) => element("label", {},
        element("input", { type: "checkbox", onchange: (event) => markSeason(title, index, event.target.checked) }),
        `Season ${index + 1}`,
        element("span", { textContent: formatDuration(minutes / 60) })))));
}

function markSeason(title, index, watched) {
  const seasonsDone = title.seasonsDone.with(index, watched);
  const value = seasonsDone.every(Boolean) ? "Watched" : seasonsDone.includes(true) ? "In progress" : "Not watched";
  const length = formatDuration(title.seasonMinutes[index] / 60);
  save(title, value, `${title.title} season ${index + 1}: ${watched ? `watched, ${length} added` : `back to not watched, ${length} removed`}`,
    seasonsDone);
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
    element("div", { className: "duration" }, describeLength(title), element("span")),
    element("button", {
      type: "button",
      className: "progress",
      onclick: () => mark(title, title.status === "In progress" ? "Not watched" : "In progress"),
    }));
  if (title.seasonMinutes) title.row.querySelector(".name").append(renderSeasons(title));
  updateRow(title);
  return title.row;
}

function updateRow(title) {
  title.row.dataset.status = title.status;
  title.row.style.setProperty("--done", `${title.percent}%`);
  title.row.querySelector(".tick").ariaPressed = String(title.status === "Watched");
  const started = title.status === "In progress";
  const progress = title.row.querySelector(".progress");
  progress.textContent = started ? "In progress" : "Start";
  progress.ariaLabel = started ? `In progress: ${title.title}. Set back to not watched` : `Start ${title.title}`;

  // Once a season is ticked, the seasons decide whether the show is in progress.
  const partial = started && title.hours > 0;
  title.row.toggleAttribute("data-partial", partial);
  title.row.querySelector(".duration span").textContent = partial ? `${formatDuration(title.hours)} watched` : "";
  if (!title.seasonMinutes) return;
  const done = title.seasonsDone.filter(Boolean).length;
  title.row.querySelector(".season-count").textContent = `Seasons: ${done} of ${title.seasonsDone.length} watched`;
  title.row.querySelectorAll(".seasons input").forEach((box, index) => (box.checked = title.seasonsDone[index]));
}

/** Marks a whole title. */
function mark(title, value) {
  const messages = {
    "Watched": `${title.title}: watched, ${formatDuration(title.runtime - title.hours)} added`,
    "In progress": `${title.title}: in progress`,
    "Not watched": `${title.title}: back to not watched`,
  };
  save(title, value, messages[value]);
}

/** Saves a new status and offers to undo it. */
function save(title, value, message, seasonsDone) {
  const previous = [title.status, title.seasonsDone];
  saveStatus(title, value, seasonsDone);
  const offline = navigator.onLine ? "" : ". You are offline, so it will sync later";
  toast(message + offline, () => saveStatus(title, ...previous));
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

// Keep the total in view while the headline is scrolled away.
new IntersectionObserver(([entry]) => {
  $("running-total").hidden = entry.isIntersecting;
}).observe($("headline"));

if (!backend.isConfigured) {
  showAuth("Firebase isn't set up yet. Add the project's settings to firebase-config.js.");
} else {
  try {
    titles = await loadCatalog();
    backend.onUser((profile, error) => (profile ? openTracker(profile) : showAuth(error && backend.describeError(error))));
  } catch (error) {
    console.error(error);
    showAuth("The list of titles could not be loaded. Refresh the page to try again.");
  }
}
