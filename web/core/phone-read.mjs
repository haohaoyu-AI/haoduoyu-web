// 待办、碎碎念接「先看手机里的」用：离线功能存着的那一份，没有就给 null。已经叠上还没传完的修改。
import {getOfflineRuntime} from '../offline/runtime.mjs';

export async function phoneCopy(path) {
  const offline = getOfflineRuntime();
  if (!offline?.state.scope) return null;
  try {
    const value = await offline.localRead(path);
    // 只有本机新加的、没有网站那份打底时，空列表不算数，免得先显示「没有」。
    return value?.offline_partial && !(value.items || value.entries)?.length ? null : value;
  } catch { return null; }
}
