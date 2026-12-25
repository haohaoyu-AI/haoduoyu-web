// 连接器（MCP）的工具调用在本进程里重新走一遍 /api/v1（见 mcp.mjs）。这些请求对象登记在这里，登录总闸认得它们：
// 连接器自己的钥匙在 /mcp 门口已经核过。只有进程里新建的请求能登记，外面发来的请求永远不在里面。
export const privateDiaryPath=/^\/(?:drive-archive|diary-inputs|recordings|recording-sync|history-recordings)(?:\/|$)/;
export const internalRequests=new WeakSet();
export function markInternal(request) {
  internalRequests.add(request);
  return request;
}
