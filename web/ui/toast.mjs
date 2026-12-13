import { $ } from "../core/dom.mjs";
function toast(message, error = false, once = false, signal) {
  if (signal?.aborted) return;
  if (once && Array.from($("#toasts").children).some(node => node.textContent === message)) return;
  const node = document.createElement("div");
  node.className = `toast${error ? " error" : ""}`;
  node.setAttribute("role", error ? "alert" : "status");
  node.textContent = message;
  $("#toasts").append(node);
  while ($("#toasts").children.length > 3) $("#toasts").firstElementChild.remove();
  const dismiss = () => { node.remove(); signal?.removeEventListener("abort", dismiss); };
  signal?.addEventListener("abort", dismiss, {once:true});
  setTimeout(dismiss, error ? 8e3 : 4500);
}
export {
  toast
};
