import {storage} from "./storage.mjs";

const matches = query => globalThis.window?.matchMedia?.(query)?.matches;
export const touchMode = () => matches("(pointer: coarse)") || matches("(display-mode: standalone)");
const reduced = () => matches("(prefers-reduced-motion: reduce)");
const vibrationKey = "haoduoyu.touch.vibration";

const pressTargets = "button,a[href],summary,[role=tab],[role=button],[role=checkbox],[role=menuitem]," +
  "input[type=checkbox],[data-nav],.daily-todo-check,.daily-todo-text";

export function registerTouchPress() {
  let contact;
  function clear() {
    contact?.control.removeAttribute("data-touch-pressed");
    contact = null;
  }
  const options = {capture:true, passive:true};
  document.addEventListener("pointerdown", event => {
    if (event.pointerType !== "touch") return;
    clear();
    if (!touchMode() || !event.isPrimary) return;
    const control = event.target.closest?.(pressTargets);
    if (!control || control.matches(":disabled,[aria-disabled=true]")) return;
    contact = {id:event.pointerId, x:event.clientX, y:event.clientY, control};
    control.setAttribute("data-touch-pressed", "");
  }, options);
  document.addEventListener("pointermove", event => {
    if (contact && contact.id === event.pointerId && Math.hypot(event.clientX - contact.x, event.clientY - contact.y) > 8) clear();
  }, options);
  for (const type of ["pointerup","pointercancel","lostpointercapture"]) {
    document.addEventListener(type, event => { if (event.pointerId === contact?.id) clear(); }, options);
  }
  window.addEventListener("blur", clear);
  window.addEventListener("pagehide", clear);
  document.addEventListener("visibilitychange", () => { if (document.hidden) clear(); });
}

export function haptic() {
  if (touchMode() && !reduced() && storage.get(vibrationKey) !== "off") globalThis.navigator?.vibrate?.(12);
}

export function vibrationSetting() {
  if (!touchMode()) return "";
  return `<label><input type="checkbox" id="touch-vibration" ${storage.get(vibrationKey) === "off" ? "" : "checked"}> 触摸时轻震</label>`;
}

export function setVibration(enabled) {
  storage.set(vibrationKey, enabled ? "on" : "off");
}

let currentTransition;
export function transitionRoute(render, back = false) {
  if (!touchMode() || reduced() || !document.startViewTransition) return render();
  currentTransition?.skipTransition();
  document.documentElement.toggleAttribute("data-route-back", back);
  const transition = document.startViewTransition(render);
  currentTransition = transition;
  transition.finished.finally(() => {
    if (transition === currentTransition) {
      currentTransition = null;
      document.documentElement.removeAttribute("data-route-back");
    }
  }).catch(() => {});
}

let pendingTouchRequests = 0, progressTimer;
export function beginTouchProgress() {
  if (!touchMode()) return () => {};
  if (!pendingTouchRequests++) progressTimer = setTimeout(() => document.documentElement.setAttribute("data-touch-loading", ""), 150);
  return () => {
    if (--pendingTouchRequests) return;
    clearTimeout(progressTimer);
    document.documentElement.removeAttribute("data-touch-loading");
  };
}

const submissions = new WeakSet();
export async function touchSubmit(event, submit) {
  if (!touchMode()) return submit(event);
  const form = event.target;
  if (submissions.has(form)) { event.preventDefault(); return; }
  submissions.add(form);
  const button = event.submitter;
  button?.setAttribute("data-touch-busy", "");
  haptic();
  try { await submit(event); }
  finally {
    submissions.delete(form);
    button?.removeAttribute("data-touch-busy");
  }
}
