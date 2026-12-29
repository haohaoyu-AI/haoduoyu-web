// 两种神态共用一张透明图，只切换显示的一半，唤醒时不用等新请求。
export function cat(awake=false){
  return '<span class="book-cat'+(awake?' listening':' napping')+'" aria-hidden="true"><img alt="" src="/reading/schoolcat.webp" width="768" height="384" draggable="false"></span>';
}
