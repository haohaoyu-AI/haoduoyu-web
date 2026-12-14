// 说话按钮搬进碎碎念页（2026-12-14）。页面画出编辑框那一行时告诉按钮；底部那一条出现、收起时叫按钮重新找位置。
// 页面和那一条都不直接引用按钮那一大块。
let place = null, home = null;
export function setVoiceDock(next, rehome = null) { place = next; home = rehome; }
export function dockVoiceButton(row) { place?.(row); }
export function rehomeVoiceButton() { home?.(); }
