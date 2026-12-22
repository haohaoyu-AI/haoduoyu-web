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
// 带一个按钮的提示（撤销这类）。点了等 run 做完：什么都没返回就收起，返回一句话就换成那句、还能再点。
function actionToast(message, label, run, ms = 8e3) {
  const host = $("#toasts");
  if (!host) return () => {};
  const node = document.createElement("div"), text = document.createElement("span"), button = document.createElement("button");
  let timer = 0;
  const dismiss = () => { clearTimeout(timer); node.remove(); };
  const wait = () => { clearTimeout(timer); timer = setTimeout(dismiss, ms); };
  node.className = "toast has-action";
  node.setAttribute("role", "status");
  text.textContent = message;
  button.type = "button"; button.className = "btn text"; button.textContent = label;
  button.addEventListener("click", async () => {
    if (button.disabled) return;
    clearTimeout(timer); button.disabled = true;
    let problem;
    try { problem = await run(); } catch (error) { problem = error?.message || "没成功，请再点一次"; }
    if (!problem) { dismiss(); return; }
    text.textContent = problem; button.disabled = false; wait();
  });
  node.append(text, button); host.append(node);
  while (host.children.length > 3) host.firstElementChild.remove();
  wait();
  return dismiss;
}
export {
  actionToast,
  toast
};
