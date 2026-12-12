import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { callMac } from './lib/client.mjs';
import { ids } from './lib/messages.mjs';

import { listen } from './lib/conversation.mjs';

const list = (key, label) => ({ key, label, type: 'textarea', hint: '每行一个号码，也可用逗号分隔' });
export default {
  id: 'yizhi-campus-cats', name: '一职有猫', version: '1.2.0', api: 3, platforms: ['qq'],
  description: '引用猫照并 @ 机器人识猫、代投稿，接收小程序投稿提醒',
  defaults: { naturalGroups: '', natural: true, live: false, consent: false, origin: '', key: '', groups: '', admins: '', notify: '' },
  settings: [
    { key: 'natural', label: '用 Harness 模型理解口语', type: 'switch', hint: '只发送这条指令的文字。自由表达的投稿会在确认后提交。' },
    { key: 'origin', label: 'Mac 后台地址', type: 'text', placeholder: 'http://192.168.50.184:4318' },
    { key: 'key', label: 'Mac 配对密钥', type: 'password' },
    list('groups', '启用群号'), list('naturalGroups', '自然对话群号（从启用群中选择）'), list('admins', '允许代投稿的管理 QQ'), list('notify', '投稿提醒群号'),
    { key: 'consent', label: '允许将指定猫照和公开参考图交给千问比对', type: 'switch' },
    { key: 'live', label: '连接真实后台', type: 'switch', hint: '模拟测试时关闭。打开后会读取 QQ 原图并处理真实投稿。' }
  ],
  setup(api) {
    const controller = new AbortController(), { signal } = controller;
    api.onDispose(() => controller.abort());
    const current = () => api.settings();
    listen(api, signal);
    // Each destination advances independently. Persist after each accepted send.
    let busy = false;
    async function poll() {
      if (busy || signal.aborted || !current().live) return;
      busy = true;
      try {
        for (const group of ids(current().notify)) {
          const s = current(), chat = 'group:' + group;
          if (signal.aborted || !s.live) break;
          if (!ids(s.notify).includes(group) || api.caps?.(chat)?.proactive === false) continue;
          try {
            const file = api.dataDir('cursor-' + group + '.json');
            let cursor;
            try { cursor = JSON.parse(await fs.readFile(file, 'utf8')); }
            catch (e) { if (e.code !== 'ENOENT') throw e; }
            const page = await callMac(s, 'events', { group, cursor }, signal);
            const save = async value => {
              const tmp = file + '.' + randomUUID();
              await fs.writeFile(tmp, JSON.stringify(value), { mode: 0o600 });
              await fs.rename(tmp, file);
            };
            if (!cursor) await save(page.cursor);
            for (const item of page.items) {
              if (signal.aborted || !current().live || !ids(current().notify).includes(group)) break;
              if (item.text) {
                const sent = await api.sendText(chat, item.text);
                if (sent === false || sent?.ok === false || sent?.status === 'failed') throw Error('群消息发送失败');
              }
              await save(item.cursor);
            }
          } catch { if (!signal.aborted) api.log.warn('投稿提醒查询或发送失败，将在下一轮重试'); }
        }
      } finally { busy = false; }
    }
    api.every(30000, poll, '查询新投稿');
    void poll();
  }
};
