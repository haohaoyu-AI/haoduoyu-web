// 心灵交流由主人授权的助理经 MCP 写入，网页只读（2026-12-23 主人）。正文不进离线队列，也不存在这台设备上。
import {apiNetwork} from './core/api.mjs';
import {state} from './core/state.mjs';

const path='/assistant/heart-dialogue';
const headers=() => ({'X-Diary-Owner':state.me?.recordingScope || 'unverified'});
export const readHeart=(date,signal) => apiNetwork(path+'?date='+date,{signal,headers:headers()});
export const readHeartDates=signal => apiNetwork(path+'?index=1',{signal,headers:headers()});
