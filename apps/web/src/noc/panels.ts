// Page behaviour without data: foldable right panels, popovers of the map
// controls, and dialogs that keep the keyboard focus inside while open.
import { byId, h, icon } from "./host";

/** Turns each titled block of the right panel into a section that folds. */
export function installAccordion(root: HTMLElement) {
  root.querySelectorAll<HTMLElement>(".panel[data-fold]").forEach((panel) => {
    const title = panel.querySelector<HTMLElement>(".panel-title");
    if (!title) return;
    const content = h("div", { class: "panel-content" });
    while (title.nextSibling) content.append(title.nextSibling);
    const button = h("button", { type: "button", class: "panel-fold" });
    button.append(...Array.from(title.childNodes), icon("expand_more"));
    button.lastElementChild?.classList.add("fold-icon");
    title.append(button);
    panel.append(content);
    button.addEventListener("click", () => {
      const fold = button.getAttribute("aria-expanded") === "true";
      foldPanel(panel, fold);
      if (!fold) panel.scrollIntoView({ block: "nearest" });
    });
    foldPanel(panel, panel.dataset.fold !== "open");
  });
}

function foldPanel(panel: HTMLElement, folded: boolean) {
  panel.classList.toggle("folded", folded);
  panel.querySelector(".panel-fold")?.setAttribute("aria-expanded", String(!folded));
}

export function openPanel(id: string) {
  const panel = document.getElementById(id);
  if (panel?.querySelector(".panel-fold")) foldPanel(panel, false);
  document.getElementById("sidebar-right")?.classList.remove("collapsed");
}

const popovers = new Map<HTMLElement, HTMLElement>();

export function closePopovers(): boolean {
  let closed = false;
  popovers.forEach((popover, button) => {
    if (popover.hidden) return;
    // Focus must not stay on something that is no longer shown.
    if (popover.contains(document.activeElement)) button.focus();
    popover.hidden = true;
    button.setAttribute("aria-expanded", "false");
    closed = true;
  });
  return closed;
}

export function installPopover(buttonId: string, popoverId: string, onOpen?: () => void) {
  const button = byId(buttonId);
  const popover = byId(popoverId);
  popovers.set(button, popover);
  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-controls", popoverId);
  button.addEventListener("click", () => {
    const open = popover.hidden;
    closePopovers();
    if (!open) return;
    popover.hidden = false;
    button.setAttribute("aria-expanded", "true");
    onOpen?.();
    popover.querySelector<HTMLElement>("button, input")?.focus();
  });
}

document.addEventListener("pointerdown", (e) => {
  const at = e.target as Node;
  const inside = [...popovers].some(([button, popover]) => button.contains(at) || popover.contains(at));
  if (!inside) closePopovers();
});

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]';
const openers = new Map<HTMLElement, HTMLElement | null>();

export function dialogOpened(overlay: HTMLElement) {
  if (openers.has(overlay)) return;
  openers.set(overlay, document.activeElement as HTMLElement | null);
  const dialog = overlay.querySelector<HTMLElement>(".modal");
  const heading = dialog?.querySelector<HTMLElement>("h2");
  if (!dialog) return;
  if (heading) heading.id ||= `${overlay.id}-title`;
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  if (heading) dialog.setAttribute("aria-labelledby", heading.id);
  dialog.tabIndex = -1;
  dialog.focus();
}

export function dialogClosed(overlay: HTMLElement) {
  const opener = openers.get(overlay);
  openers.delete(overlay);
  if (opener?.isConnected) opener.focus();
}

/** Tab stays inside the open dialog. */
export function trapFocus(e: KeyboardEvent) {
  const dialog = document.querySelector<HTMLElement>(".modal-overlay:not(.hidden) .modal");
  if (e.key !== "Tab" || !dialog) return;
  const items = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
  if (!items.length) return;
  const [first, last] = [items[0], items[items.length - 1]];
  const at = document.activeElement;
  if (e.shiftKey ? at === first || at === dialog || !dialog.contains(at) : at === last || !dialog.contains(at)) {
    e.preventDefault();
    (e.shiftKey ? last : first).focus();
  }
}

/** Reads a short text out to a screen reader. The region is always on the page: one added with its text can be missed. */
export function announce(text: string) {
  const region = byId("noc-live");
  region.textContent = "";
  window.setTimeout(() => { region.textContent = text; }, 50);
}

/** One line under the map controls per owner: tool instructions, simulation shown. */
export function mapStatus(owner: string, ...content: Array<Node | string>) {
  const root = byId("map-status");
  root.querySelector(`[data-owner="${owner}"]`)?.remove();
  if (content.length) root.append(h("div", { class: "map-status-line", "data-owner": owner }, ...content));
}
