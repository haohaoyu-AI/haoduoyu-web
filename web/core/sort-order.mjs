// 排序双箭头记在这台手机上（少字版 PR 2，2026-12-16）：日记和碎碎念时间轴各记各的，没记过就是新的在上。
import {storage} from './storage.mjs';

export const diaryOrderKey = 'haoduoyu.diary.order';
export const notesOrderKey = 'haoduoyu.notes.order';
export const savedOrder = key => storage.get(key) === 'asc' ? 'asc' : 'desc';
export function saveOrder(key, order) {
  const value = order === 'asc' ? 'asc' : 'desc';
  storage.set(key, value);
  return value;
}
