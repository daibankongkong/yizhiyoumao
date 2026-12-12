// 有界并行保持输入顺序；失败后等已启动任务结束，再交给上层释放会话锁。
async function mapLimit(items, limit, task) {
  const results = new Array(items.length);
  let next = 0, error;
  await Promise.all(Array.from({length: Math.min(limit, items.length)}, async () => {
    while (!error && next < items.length) {
      const index = next++;
      try { results[index] = await task(items[index], index); }
      catch (cause) { error = cause; }
    }
  }));
  if (error) throw error;
  return results;
}

// 仅缓存已公开参考图的脱敏缩略图；权限和审核状态每次仍由 gateway 重新核对。
// 不缓存用户私有上传、签名 URL 或失败结果，实例重启自动清空。
function createReferenceCache(now) {
  const entries = new Map(), pending = new Map();
  const ttl = 300000, maxBytes = 6 * 1024 * 1024, maxEntries = 24;
  let bytes = 0;
  const remove = key => { const item = entries.get(key); if (item) { bytes -= item.bytes; entries.delete(key); } };
  return async function get(ref, load) {
    for (const [key, item] of entries) if (item.expiresAt <= now()) remove(key);
    const key = JSON.stringify([ref.fileId, ref.version, 'bilinear-768-v2']);
    const hit = entries.get(key);
    if (hit) { entries.delete(key); entries.set(key, hit); return hit.value; }
    if (pending.has(key)) return pending.get(key);
    const prepare = async () => {
      const value = await load(), size = Buffer.byteLength(value);
      if (size <= maxBytes) {
        remove(key);
        while (entries.size && (entries.size >= maxEntries || bytes + size > maxBytes)) remove(entries.keys().next().value);
        entries.set(key, {value, bytes:size, expiresAt:now()+ttl}); bytes += size;
      }
      return value;
    };
    // 限制共享中的任务数量；超过上限仍正常准备，但不长期保留 promise。
    const work = prepare();
    if (pending.size >= maxEntries) return work;
    pending.set(key, work);
    try { return await work; } finally { if (pending.get(key) === work) pending.delete(key); }
  };
}
module.exports = { mapLimit, createReferenceCache };
