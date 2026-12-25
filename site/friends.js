// The Friends page, the compare page and the notification box.
import * as backend from "./backend.js";
import { $, describeProgress, element, formatDuration, measure, placePopover, progress, toast } from "./ui.js";

let user = null;
let titles = []; // Released titles only.
let mine = {}; // The user's own saved statuses.
let showView = () => {};
let friendships = []; // Requests in both directions, and friends.
let lists = new Map(); // Friend's uid to { statuses, finished }, or null while loading.
let stops = new Map(); // Friend's uid to the function that stops watching their list.
let stopWatching = [];
let seen = null; // When the notifications were last opened. Undefined until known.
let results = null; // People found by the last search, or null before searching.
let compared = null; // Uid of the friend on the compare page.
let filter = "all";

const friends = () => friendships.filter((friendship) => friendship.accepted);
const run = (action) => action.catch((error) => toast(backend.describeError(error)));
const button = (textContent, onclick, props = {}) => element("button", { type: "button", textContent, onclick, ...props });

export function startFriends(currentUser, releasedTitles, statuses, openView) {
  stopFriends();
  user = currentUser;
  titles = releasedTitles;
  showView = openView;
  $("verify").hidden = user.emailVerified;
  $("verify-google").hidden = $("verify-google-hint").hidden = !/@(gmail|googlemail)\.com$/i.test(user.email);
  stopWatching = [
    backend.watchFriendships(user.uid, onFriendships, console.error),
    backend.watchSeen(user.uid, (time) => {
      seen = time;
      renderNotices();
    }),
  ];
  refreshFriends(statuses);
}

export function stopFriends() {
  for (const stop of [...stopWatching, ...stops.values()]) stop();
  stopWatching = [];
  stops = new Map();
  lists = new Map();
  friendships = [];
  user = results = compared = null;
  seen = undefined;
  $("friend-search").reset();
  if ($("notices").matches(":popover-open")) $("notices").hidePopover();
}

function onFriendships(latest) {
  friendships = latest;
  const current = new Set(friends().map((friend) => friend.uid));
  for (const [uid, stop] of stops) {
    if (current.has(uid)) continue;
    stop();
    stops.delete(uid);
    lists.delete(uid);
  }
  for (const uid of current) {
    if (stops.has(uid)) continue;
    lists.set(uid, null);
    stops.set(uid, backend.watchList(uid, (list) => {
      lists.set(uid, list);
      refreshFriends();
    }, (error) => {
      console.error(error);
      stops.delete(uid); // Tried again on the next change.
    }));
  }
  if (compared && !current.has(compared)) {
    compared = null;
    if (!$("compare").hidden) showView("friends");
  }
  refreshFriends();
}

/** Call with the user's own statuses after they change. */
export function refreshFriends(statuses = mine) {
  mine = statuses;
  if (!user) return;
  renderFriends();
  renderCompare();
  renderNotices();
}

// ---------- Friends page ----------

$("friend-search").onsubmit = (event) => {
  event.preventDefault();
  const text = event.target.query.value.trim();
  if (text.length < 2) return toast("Type at least 2 letters of a name, or a full email address.");
  run(backend.searchUsers(text, user.uid).then((people) => {
    results = people;
    renderFriends();
  }));
};

// Reloads because Firebase doesn't announce a new login by the same user.
$("verify-google").onclick = () => run(backend.verifyWithGoogle().then(() => location.reload()));
$("send-verification").onclick = () => run(backend.resendVerification()
  .then(() => toast("Link sent. Open it, then refresh this page. Check your spam folder too.")));

function renderFriends() {
  const incoming = friendships.filter((friendship) => !friendship.accepted && friendship.incoming);
  const sent = friendships.filter((friendship) => !friendship.accepted && !friendship.incoming);

  $("results").hidden = results === null;
  if (results) {
    $("results").replaceChildren(...(results.length
      ? results.map((person) => row(person.name, "", ...actionsFor(person)))
      : [element("li", { textContent: "Nobody found. Try their full email address. If they have not used the site lately, ask them to open it once so they can be found." })]));
  }

  $("incoming").hidden = !incoming.length;
  $("incoming-list").replaceChildren(...incoming.map((person) => row(person.name, "wants to be friends", ...answerButtons(person))));
  $("sent").hidden = !sent.length;
  $("sent-list").replaceChildren(...sent.map((person) =>
    row(person.name, "has not answered yet", button("Cancel request", () => run(backend.removeFriend(user.uid, person.uid)), { className: "small" }))));

  const list = friends().sort((a, b) => a.name.localeCompare(b.name));
  $("no-friends").hidden = list.length > 0;
  $("friend-list").replaceChildren(...list.map((friend) => {
    const data = lists.get(friend.uid);
    const total = data && measure(titles, data.statuses);
    return row(friend.name, total ? `${total.watched} of ${total.count} watched, ${formatDuration(total.hours)}` : "Loading",
      button("Compare", () => openCompare(friend.uid), { className: "small", ariaLabel: `Compare with ${friend.name}` }),
      removeButton(friend));
  }));
}

const row = (name, detail, ...actions) => element("li", {},
  element("div", {}, element("b", { textContent: name }), element("span", { textContent: detail })), ...actions);

/** What the user can do with someone they found. */
function actionsFor(person) {
  const existing = friendships.find((friendship) => friendship.uid === person.uid);
  if (!existing) return [button("Add friend", () => run(backend.sendFriendRequest(user, person)), { className: "small strong" })];
  if (existing.accepted) return [element("span", { textContent: "Already friends" })];
  return existing.incoming ? answerButtons(existing) : [element("span", { textContent: "Request sent" })];
}

const answerButtons = (person) => [
  button("Accept", () => run(backend.acceptFriend(user.uid, person.uid)), { className: "small strong", ariaLabel: `Accept ${person.name}` }),
  button("Decline", () => run(backend.removeFriend(user.uid, person.uid)), { className: "small", ariaLabel: `Decline ${person.name}` }),
];

/** Asks for a second click, because removing a friend can only be undone with a new request. */
function removeButton(friend) {
  const remove = button("Remove", () => {
    if (remove.dataset.sure) return run(backend.removeFriend(user.uid, friend.uid));
    remove.dataset.sure = "yes";
    remove.textContent = "Really remove?";
    setTimeout(() => {
      delete remove.dataset.sure;
      remove.textContent = "Remove";
    }, 4000);
  }, { className: "small" });
  return remove;
}

// ---------- Compare page ----------

export function openCompare(uid) {
  compared = uid;
  filter = "all";
  $("compare-category").value = "";
  showView("compare");
  renderCompare();
  scrollTo(0, 0);
}

$("compare-back").onclick = () => showView("friends");
$("compare-category").onchange = renderCompare;

function renderCompare() {
  const friend = friends().find((person) => person.uid === compared);
  const list = friend && lists.get(friend.uid);
  if (!friend || $("compare").hidden) return;

  $("compare-title").textContent = `You and ${friend.name}`;
  $("compare-body").hidden = !list;
  $("compare-loading").hidden = Boolean(list);
  if (!list) return;

  const names = [...new Set(titles.map((title) => title.collection))];
  const theirs = list.statuses;
  const firstName = friend.name.split(" ")[0]; // Where space is short.

  const amount = ({ watched, count, hours }) => element("td", { className: "amount" },
    `${watched}/${count}`, element("span", { textContent: formatDuration(hours) }));
  const heading = (textContent, className = "") => element("th", { scope: "col", textContent, className });
  const totals = (label, group) => element("tr", {},
    element("th", { scope: "row", textContent: label }), amount(measure(group, mine)), amount(measure(group, theirs)));
  $("compare-totals").replaceChildren(
    element("thead", {}, element("tr", {}, heading("Watched"), heading("You", "amount"), heading(firstName, "amount"))),
    element("tbody", {}, totals("Everything", titles),
      ...names.map((name) => totals(name, titles.filter((title) => title.collection === name)))));

  const select = $("compare-category");
  if (select.options.length !== names.length + 1) {
    select.replaceChildren(new Option("All categories", ""), ...names.map((name) => new Option(name)));
  }
  const group = titles.filter((title) => !select.value || title.collection === select.value);
  const saw = (statuses, title) => progress(title, statuses).status === "Watched";
  const filters = {
    all: ["All", () => true],
    both: ["Both watched", (title) => saw(mine, title) && saw(theirs, title)],
    mine: ["Only you", (title) => saw(mine, title) && !saw(theirs, title)],
    theirs: [`Only ${firstName}`, (title) => !saw(mine, title) && saw(theirs, title)],
    neither: ["Neither", (title) => !saw(mine, title) && !saw(theirs, title)],
  };
  const focused = document.activeElement?.closest("#compare-filters button")?.value;
  $("compare-filters").replaceChildren(...Object.entries(filters).map(([value, [label, matches]]) =>
    button(`${label} ${group.filter(matches).length}`, () => {
      filter = value;
      renderCompare();
    }, { value, ariaPressed: String(value === filter) })));
  if (focused) $("compare-filters").querySelector(`[value="${focused}"]`)?.focus();

  const mark = (who, title, statuses) => {
    const reached = progress(title, statuses);
    const label = `${who}: ${describeProgress(reached)}`;
    const cell = element("span", { className: "mark", role: "img", ariaLabel: label, title: label });
    cell.dataset.status = reached.status;
    cell.style.setProperty("--done", `${reached.percent}%`);
    return cell;
  };
  const visible = group.filter(filters[filter][1]);
  $("compare-empty").hidden = visible.length > 0;
  $("compare-list").replaceChildren(...names.flatMap((name) => {
    const rows = visible.filter((title) => title.collection === name);
    return rows.length ? [
      element("div", { className: "compare-head" }, element("h3", { textContent: name }),
        element("span", { textContent: "You" }), element("span", { textContent: firstName })),
      element("ul", {}, ...rows.map((title) => element("li", {},
        element("div", { className: "compare-name" }, element("b", { textContent: title.title }),
          element("span", { textContent: `${title.year}, ${formatDuration(title.runtime)}` })),
        mark("You", title, mine), mark(friend.name, title, theirs)))),
    ] : [];
  }));
}

// ---------- Notifications ----------

const GROUP_ABOVE = 3; // More titles than this finished on one day become a single notification.
const MAX_NOTICES = 30;

/** Everything is worked out from friendships and friends' finish times, so there is nothing to send or clean up. */
function findNotices() {
  const byTitle = new Map(titles.map((title) => [title.id, title]));
  const notices = [];
  for (const friendship of friendships) {
    const { uid, name, accepted, incoming, since } = friendship;
    if (!accepted) {
      if (incoming) notices.push({ name, text: "wants to be friends", time: since, request: friendship });
      continue;
    }
    if (!incoming) notices.push({ name, text: "accepted your friend request", time: since, uid });

    // Only what they finished since becoming friends.
    const days = new Map();
    for (const [id, time] of Object.entries(lists.get(uid)?.finished ?? {})) {
      if (time <= since || time > Date.now() + 60000 || !byTitle.has(id)) continue;
      const day = time.toDateString();
      days.set(day, [...(days.get(day) ?? []), { title: byTitle.get(id).title, time }]);
    }
    for (const finished of days.values()) {
      finished.sort((a, b) => b.time - a.time);
      if (finished.length > GROUP_ABOVE) {
        notices.push({ name, text: `finished ${finished.length} titles, including ${finished[0].title}`, time: finished[0].time, uid });
      } else {
        notices.push(...finished.map(({ title, time }) => ({ name, text: `finished ${title}`, time, uid })));
      }
    }
  }
  return notices.sort((a, b) => b.time - a.time).slice(0, MAX_NOTICES);
}

const isUnread = (notice, since) => Boolean(notice.request) || !since || notice.time > since;
let seenBeforeOpening = null; // Keeps new items marked while the box is open.

function renderNotices() {
  if (seen === undefined) return;
  const notices = findNotices();
  const open = $("notices").matches(":popover-open");
  const unread = notices.filter((notice) => isUnread(notice, seen)).length;
  $("notice-count").hidden = unread === 0;
  $("notice-count").textContent = unread > 9 ? "9+" : unread;
  $("open-notices").ariaLabel = unread ? `Notifications, ${unread} new` : "Notifications";

  $("no-notices").hidden = notices.length > 0;
  $("notice-list").replaceChildren(...notices.map((notice) => {
    const item = element("li", { className: isUnread(notice, open ? seenBeforeOpening : seen) ? "unread" : "" },
      element("p", {}, element("b", { textContent: notice.name }), ` ${notice.text}`),
      element("time", { dateTime: notice.time.toISOString(), textContent: ago(notice.time) }));
    item.append(...(notice.request ? answerButtons(notice.request) : [button("Compare", () => {
      $("notices").hidePopover();
      openCompare(notice.uid);
    }, { className: "small", ariaLabel: `Compare with ${notice.name}` })]));
    return item;
  }));
}

function ago(time) {
  const minutes = Math.round((Date.now() - time) / 60000);
  if (minutes < 1) return "Just now";
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  if (minutes < 60) return format.format(-minutes, "minute");
  if (minutes < 60 * 24) return format.format(-Math.round(minutes / 60), "hour");
  return format.format(-Math.round(minutes / 60 / 24), "day");
}

placePopover($("notices"), $("open-notices"));
$("notices").addEventListener("toggle", (event) => {
  if (event.newState !== "open") return renderNotices();
  seenBeforeOpening = seen;
  renderNotices();
  if (findNotices().some((notice) => !notice.request && isUnread(notice, seen))) {
    backend.markSeen(user.uid).catch(console.error);
  }
});
