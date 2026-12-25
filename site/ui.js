// Small helpers shared by the pages.

export const $ = (id) => document.getElementById(id);

export function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

/** 2.1 becomes "2h 6m". */
export function formatDuration(hours) {
  const minutes = Math.round(hours * 60);
  const parts = [];
  if (minutes >= 60) parts.push(`${Math.floor(minutes / 60)}h`);
  if (minutes % 60 || !minutes) parts.push(`${minutes % 60}m`);
  return parts.join(" ");
}

/** Counts the titles in a group that a person has watched, and their hours. */
export function measure(group, statuses) {
  const watched = group.filter((title) => statuses[title.id] === "Watched");
  return { count: group.length, watched: watched.length, hours: watched.reduce((sum, title) => sum + title.runtime, 0) };
}

let toastTimer;
export function toast(message, undo) {
  $("toast-text").textContent = message;
  $("toast-undo").hidden = !undo;
  $("toast-undo").onclick = () => {
    undo();
    hideToast();
  };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, 6000);
}

export function hideToast() {
  $("toast-text").textContent = "";
  $("toast-undo").hidden = true;
}

/** Opens a popover just under its button, inside the right edge of the page. */
export function placePopover(popover, button) {
  popover.addEventListener("beforetoggle", (event) => {
    if (event.newState !== "open") return;
    const box = button.getBoundingClientRect();
    const page = document.documentElement.clientWidth;
    popover.style.top = `${box.bottom + window.scrollY + 8}px`;
    popover.style.right = `${Math.max(16, Math.min(page - box.right, page - 16 - Math.min(380, page - 32)))}px`;
  });
}
