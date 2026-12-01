import {storage} from "./storage.mjs";

const matches = query => globalThis.window?.matchMedia?.(query)?.matches;
export const touchMode = () => matches("(pointer: coarse)");
export const standaloneTouch = () => touchMode() && matches("(display-mode: standalone)");
const reduced = () => matches("(prefers-reduced-motion: reduce)");
const vibrationKey = "haoduoyu.touch.vibration";

const pressTargets = "button,a[href],summary,[role=tab],[role=button],[role=checkbox],[role=menuitem]," +
  "input[type=checkbox],[data-nav],.daily-todo-check,.daily-todo-text";

export function registerTouchPress() {
  let contact, showTimer, releaseTimer, rebound;
  function clear() {
    rebound?.cancel();
    rebound = null;
    clearTimeout(showTimer);
    clearTimeout(releaseTimer);
    contact?.control.removeAttribute("data-touch-pressed");
    contact = null;
  }
  function show() {
    contact.control.setAttribute("data-touch-pressed", "");
    contact.shownAt = performance.now();
  }
  function release() {
    const control = contact.control;
    clear();
    if (!reduced() && control.isConnected && !control.hasAttribute("data-touch-busy")) {
      // Keep the control's existing color and layout transitions, including the settings tabs.
      const animation = control.animate?.([{filter:"brightness(.88)"}, {filter:"brightness(1)"}], {duration:100, easing:"ease-out"});
      rebound = animation;
      if (animation) animation.onfinish = () => { if (rebound === animation) rebound = null; };
    }
  }
  const options = {capture:true, passive:true};
  document.addEventListener("pointerdown", event => {
    if (event.pointerType !== "touch") return;
    clear();
    if (!touchMode() || !event.isPrimary) return;
    const control = event.target.closest?.(pressTargets);
    if (!control || control.matches(":disabled,[aria-disabled=true]")) return;
    const list = Boolean(control.closest(".daily-todo-row,.idea-card,[role=listitem],li"));
    contact = {id:event.pointerId, x:event.clientX, y:event.clientY, control, list, shownAt:null};
    if (list && !control.matches(".todo-row-menu")) showTimer = setTimeout(show, 80);
    else show();
  }, options);
  document.addEventListener("pointermove", event => {
    if (contact?.id !== event.pointerId) return;
    const distance = Math.hypot(event.clientX - contact.x, event.clientY - contact.y);
    if (distance > (contact.list ? 3 : 8)) clear();
  }, options);
  document.addEventListener("pointerup", event => {
    if (contact?.id !== event.pointerId) return;
    clearTimeout(showTimer);
    if (contact.shownAt === null) show();
    contact.id = null; // Implicit capture is released after pointerup.
    const remaining = 100 - (performance.now() - contact.shownAt);
    if (remaining > 0) releaseTimer = setTimeout(release, remaining);
    else release();
  }, options);
  for (const type of ["pointercancel","lostpointercapture"]) {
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
  return transition.updateCallbackDone;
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
