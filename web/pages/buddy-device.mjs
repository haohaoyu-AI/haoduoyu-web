import { apiNetwork } from "../core/api.mjs";
import { e } from "../core/dom.mjs";
import { time } from "../core/format.mjs";
import { isRequestAbort } from "../core/requests.mjs";
import { runtime } from "../core/state.mjs";
import { toast } from "../ui/toast.mjs";

export const BUDDY_CHAT_DEVICES = "/auth/buddy-chat-devices";

// 只读设备清单，不要求本机开通聊天，不读聊天内容。和下方的碎碎念交办分开撤销。
export async function buddyDeviceCard(context) {
  let body;
  try {
    const {devices} = await apiNetwork(BUDDY_CHAT_DEVICES, {context, cache: "no-store"});
    const rows = devices.map(row => {
      const name = row.label + (row.current ? "（这台）" : ""), opened = time(row.allowed_at);
      return `<li class="site-login-connector"><div><strong>${e(name)}</strong><div class="cell-sub">${e(opened)} 开通</div></div>` +
        `<button type="button" class="btn small danger" data-action="buddy-device-revoke" data-id="${e(row.id)}" ` +
        `data-current="${Boolean(row.current)}" data-name="${e(name)}" data-opened="${e(opened)}">撤销</button></li>`;
    }).join("");
    body = rows ? `<p class="hint">撤销后，那台设备不能再发话或查看聊天记录。登录和碎碎念交办不受影响。</p>` +
      `<ul class="site-login-connector-list">${rows}</ul>` : `<p class="muted">还没有设备开通聊天。</p>`;
  } catch (error) {
    if (isRequestAbort(error) || error.staleSession) throw error;
    body = `<p role="alert">暂时没读到设备清单。</p><button class="btn small" type="button" data-action="refresh">重试</button>`;
  }
  return `<section class="card panel ayah-device" id="buddy-devices"><h2>鱼搭子聊天设备</h2>${body}</section>`;
}
export async function buddyDeviceRevoke({target, id}, revokedHere) {
  const {name, opened, current} = target.dataset, session = runtime.sessionEpoch;
  if (!globalThis.confirm?.(`撤销「${name}」的鱼搭子聊天权限？\n开通时间：${opened}\n\n已提交投递的话仍可能送到，无法撤回。`)) return;
  const card = target.closest("#buddy-devices");
  if (!card || card.hasAttribute("aria-busy")) return;
  card.setAttribute("aria-busy", "true");
  try {
    const result = await apiNetwork(BUDDY_CHAT_DEVICES + "/revoke", {method: "POST", body: {id}});
    if (session !== runtime.sessionEpoch) return;
    if (!result?.revoked) throw new Error("没有确认撤销成功，请重新核对。");
    if (current === "true") revokedHere();
    toast("已撤销这台设备的鱼搭子聊天权限。");
    if (!card.isConnected) return;
    const html = await buddyDeviceCard();
    if (card.isConnected && session === runtime.sessionEpoch) card.outerHTML = html;
  } finally { card.removeAttribute("aria-busy"); }
}
