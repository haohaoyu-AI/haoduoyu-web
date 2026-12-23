// 设置 → 账号安全 →「让阿雅整理碎碎念」：每台设备第一次要在 Orca 里核对，之后随时能撤销。规矩见 src/ayah-devices.mjs。
import { api } from "../core/api.mjs";
import { e } from "../core/dom.mjs";
import { time } from "../core/format.mjs";
import { isRequestAbort } from "../core/requests.mjs";
import { toast } from "../ui/toast.mjs";

const ayahDevicePath = "/auth/ayah-devices", AYAH_POLL_MS = 5000;
let ayahCode = null, ayahPoll = null; // 6 位码只在申请的这一页显示，不存本机
const ayahCard = () => globalThis.document?.querySelector?.("#ayah-device");
const ayahButton = (action, text, more = "", kind = "") => `<button class="btn ${more ? "small danger" : kind}" type="button" ` +
  `data-action="${action}"${more}>${text}</button>`;

function ayahWaitingHtml(data) {
  const code = ayahCode && Date.parse(ayahCode.expires_at) > Date.now() ? ayahCode.code : "";
  if (!code) return `<p>申请过了，但 6 位码只显示一次。</p>${ayahButton("ayah-device-apply", "重新申请")}`;
  return `<p>到 Orca 里跟阿雅说这一句，只发这一句：</p><p class="ayah-code">允许这台设备 <strong>${e(code)}</strong></p>` +
    `<p class="hint" role="status">等你在 Orca 里说完，这里会自己变。${e(time(data.expires_at))} 前有效，别把码发给别人。</p>`;
}
function ayahDeviceHtml(data) {
  const devices = Array.isArray(data?.devices) ? data.devices : [], mine = data?.state === "allowed";
  const body = mine ? `<p class="ayah-on">这台设备可以交办。</p>` : data?.state === "waiting" ? ayahWaitingHtml(data) :
    `<p>这台设备还不能交办。</p>${ayahButton("ayah-device-apply", "允许这台设备交办给阿雅", "", "primary")}`;
  const rows = devices.map(row => `<li class="site-login-connector"><div><strong>${e(row.label)}${row.current ? "（这台）" : ""}</strong>` +
    `<div class="cell-sub">${e(time(row.allowed_at))} 允许</div></div>` +
    `${ayahButton("ayah-device-revoke", "撤销", ` data-id="${e(row.id)}"`)}</li>`).join("");
  return `<section class="card panel ayah-device" id="ayah-device" data-state="${e(data?.state || "none")}"><h2>让阿雅整理碎碎念</h2>` +
    `<p class="hint">在碎碎念里新写一条，比如「阿雅，把上周跟装修有关的碎碎念整理一下」，点发送。几分钟内结果写在那一条下面。` +
    `她只读你写明的那几天，不改别的，也不读日记。助理代写、语音直接存的、改旧的都不算。</p>${body}` +
    `${rows ? `<ul class="site-login-connector-list">${rows}</ul>` : ""}</section>`;
}
/** 读不到时这一块不出现，不挡着账号设置。 */
async function ayahDeviceCard(context) {
  try {
    const data = await api(ayahDevicePath, { context });
    if (!["none", "waiting", "allowed"].includes(data?.state)) return "";
    ayahWatch(data.state);
    return ayahDeviceHtml(data);
  } catch (error) {
    if (isRequestAbort(error) || error.staleSession) throw error;
    return "";
  }
}
async function ayahRefresh() {
  const data = await api(ayahDevicePath), card = ayahCard();
  if (!card) return;
  if (data.state === "allowed" && card.dataset.state === "waiting") { ayahCode = null; toast("可以交办了。"); }
  const html = ayahDeviceHtml(data);
  if (card.outerHTML !== html) card.outerHTML = html;
  ayahWatch(data.state);
}
// 等核对时每 5 秒看一次；离开这一页、批准了或过期了就停。
function ayahWatch(phase) {
  clearTimeout(ayahPoll); ayahPoll = null;
  if (phase !== "waiting" || !ayahCode) return;
  ayahPoll = setTimeout(async () => {
    if (!ayahCard() || document.hidden && Date.parse(ayahCode?.expires_at) < Date.now()) return;
    try { await ayahRefresh(); } catch { ayahWatch("waiting"); }
  }, AYAH_POLL_MS);
}
async function ayahDeviceApply() {
  ayahCode = await api(`${ayahDevicePath}/apply`, { method: "POST", body: {} });
  await ayahRefresh();
}
async function ayahDeviceRevoke({ id }) {
  await api(`${ayahDevicePath}/revoke`, { method: "POST", body: { id } });
  ayahCode = null; toast("已撤销。"); await ayahRefresh();
}
export { ayahDeviceApply, ayahDeviceCard, ayahDeviceHtml, ayahDeviceRevoke };
