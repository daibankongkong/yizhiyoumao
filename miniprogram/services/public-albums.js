const catalog = require('./catalog');
// 可见卡片最多同时读取两本相册；同页的排队和在途读取共享，完成即释放。
const queue = [];
const tasks = new Map();
let running = 0;
function isNeeded(consumer) {
  try { return consumer.needed(); } catch (_) { return false; }
}
function finish(task, settle) {
  if (tasks.get(task.key) === task) tasks.delete(task.key);
  running--;
  for (const consumer of task.consumers) {
    if (isNeeded(consumer)) settle(consumer);
    else consumer.resolve(null);
  }
  pump();
}
function pump() {
  while (running < 2 && queue.length) {
    const task = queue.shift();
    const active = [], canceled = [];
    for (const consumer of task.consumers) (isNeeded(consumer) ? active : canceled).push(consumer);
    if (!active.length) tasks.delete(task.key);
    task.consumers = active;
    for (const consumer of canceled) consumer.resolve(null);
    if (!active.length) continue;
    running++;
    Promise.resolve().then(() => {
      task.startedAt = Date.now();
      return catalog.listRecords(task.catId, 'album', task.cursor);
    }).then(
      result => finish(task, consumer => consumer.resolve({ result, startedAt: task.startedAt })),
      error => finish(task, consumer => consumer.reject(error))
    );
  }
}
function loadPage(catId, cursor, needed) {
  return new Promise((resolve, reject) => {
    const pageCursor = cursor || null;
    const key = JSON.stringify([catId, pageCursor]);
    let task = tasks.get(key);
    if (!task) {
      task = { key, catId, cursor: pageCursor, consumers: [] };
      tasks.set(key, task);
      queue.push(task);
    }
    task.consumers.push({ needed, resolve, reject });
    pump();
  });
}
module.exports = { loadPage };
