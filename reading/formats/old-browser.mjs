// 旧安卓系统自带的浏览器内核（Chrome 113 一带）缺这两个函数，PDF 组件离了它们一本都打不开。
// 页面和 PDF 的后台线程各装一次；已经有的不动。这个文件会原样拼在线程文件最前面，不要写 import、export。
Promise.withResolvers ??= function () {
  let resolve, reject
  const promise = new this((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
AbortSignal.any ??= function (signals) {
  const all = new AbortController()
  for (const signal of signals) {
    if (signal.aborted) { all.abort(signal.reason); break }
    signal.addEventListener('abort', () => all.abort(signal.reason), { once: true, signal: all.signal })
  }
  return all.signal
}
