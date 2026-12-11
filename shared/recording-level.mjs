// 50 ms 窗内的均方根音量，满幅为 1。只挡住整段都低于约 -54 dBFS 的录音。
export const SILENCE_RMS = 0.002;
export const NO_SPEECH = '没听到说话';

// 音频库每次写入的原声块大小，与转写分段无关。
export const RECORDING_PART_BYTES = 64 * 1024;
