// 说话按钮待在碎碎念编辑框那一行。碎碎念页每画一次编辑框，就把那一行交过来；没有打开的编辑框时交 null。
// 单独放一层、不引用别的文件：碎碎念页和说话按钮都只认这里，互相不引用。
let place = null;
export function setVoiceDock(next) { place = next; }
export function dockVoiceButton(row) { place?.(row); }
