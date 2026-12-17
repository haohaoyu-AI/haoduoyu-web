// 50 ms 窗内的均方根音量，满幅为 1。只挡住整段都低于约 -54 dBFS 的录音。
export const SILENCE_RMS = 0.002;
export const NO_SPEECH = '没听到说话';

// 音频库每次写入的原声块大小，与转写分段无关。
export const RECORDING_PART_BYTES = 64 * 1024;

// 长录音等免费额度时的两种说法：网站服务器写进状态，页面照这个显示成「等待」，不当成失败。
// 免费额度按 UTC 零点（北京时间早上 8 点）重置。
export const FREE_WAIT = '原声已保留，等待免费额度';
export const FREE_TOMORROW = '今天的免费额度用完了，明早 8 点后自动接着转';
