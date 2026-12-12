import { ids, quoted } from './messages.mjs';
import { understand } from './understand.mjs';
import { callMac } from './client.mjs';

const help = '你想认认照片里的猫，还是把照片投进某只猫的档案？';
const confirm = /^(?:确认|确认投稿|确认提交)[。！!]?$/;
const cancel = /^(?:取消|算了|先不投了)[。！!]?$/;
const photoQuestion = /谁|叫啥|叫什么|哪[只个位]|什么猫|认[认猫出得识一]|眼熟|啥猫|有印象|见过|哪位|认领|识[别猫]|有.{0,8}(档案|户口|收录)|花名册|是不是|是.{1,16}(?:吗|嘛)|投[给稿]|相册|加.{0,8}档案|查.{0,5}档案/;
const ttl = 120000;
function prune(map, now) {
  for (const [key, item] of map) if (item.until <= now) map.delete(key);
}
function receipt(result) {
  const id = result?.message_id ?? result?.messageId ?? result?.data?.message_id ?? result;
  return /^-?\d+$/.test(String(id)) ? String(id) : '';
}

export function listen(api, signal, send = callMac) {
  const recent = new Map(), pending = new Map();
  signal.addEventListener('abort', () => { recent.clear(); pending.clear(); }, { once: true });
  api.on('message', async msg => {
    const s = api.settings(), group = String(msg.groupId), sender = String(msg.userId);
    if (msg.kind !== 'group' || (msg.platform && msg.platform !== 'qq') || !ids(s.groups).includes(group)) return;
    if (String(msg.raw?.self_id) === sender) return;
    const natural = ids(s.naturalGroups).includes(group);
    if (!natural && !(msg.mentioned && msg.replyId)) return;
    const now = Date.now(), who = group + '/' + sender;
    prune(recent, now);
    prune(pending, now);
    const image = !!msg.images?.length, reply = msg.replyId ? String(msg.replyId) : '';
    const text = String(msg.text || '').replace(/\[图片\]/g, '').trim();
    const id = String(msg.messageId || '');
    if (natural && image && id) recent.set(who, { ref: id, group, until: now + ttl });
    const checking = confirm.test(text) || cancel.test(text);
    const allowed = () => !signal.aborted && ids(api.settings().groups).includes(group) &&
      (!natural || ids(api.settings().naturalGroups).includes(group));
    try {
      let cmd, ref, command = id;
      if (checking && !image) {
        const matches = [...pending.entries()].filter(([, task]) => task.who === who &&
          (!reply || task.ref === reply || task.prompt === reply));
        if (!matches.length) {
          if (natural && !msg.mentioned) return;
          await api.reply(msg, '没有待确认的投稿，请重新指定照片和猫名。'); return true;
        }
        if (matches.length > 1) {
          await api.reply(msg, '你有多笔待确认投稿，请引用对应的确认消息或原图回复。'); return true;
        }
        const [key, task] = matches[0];
        pending.delete(key);
        if (cancel.test(text)) { await api.reply(msg, '好，这张先不投。'); return true; }
        ({ cmd, ref, command } = task);
      } else {
        if (natural && !msg.mentioned && (!text || !photoQuestion.test(text))) return;
        ref = (natural && image && id) || reply || recent.get(who)?.ref;
        if (!ref) {
          if (!msg.mentioned && ![...recent.values()].some(item => item.group === group)) return;
          await api.reply(msg, '你指的是哪张照片？引用那张问我就行。'); return true;
        }
        cmd = await understand(text, api, s.live && s.natural !== false);
        if (!allowed() || cmd.action === 'other') return;
        if (cmd.action === 'clarify') { await api.reply(msg, help); return true; }
        if (cmd.action === 'propose' || (natural && cmd.action === 'submit')) {
          if (!ids(api.settings().admins).includes(sender)) { await api.reply(msg, '只有模块设置里的管理 QQ 可以代投稿。'); return true; }
          const which = cmd.index ? '第' + cmd.index + '张图' : '这张照片';
          const task = { who, ref, command, cmd: { ...cmd, action: 'submit' }, until: now + 300000 };
          // Quote the source photo so the operator can verify it even after intervening messages.
          const target = natural ? { ...msg, messageId: ref } : msg;
          const hint = natural ? '五分钟内回“确认”即可。' : '请再引用同一条原消息，@我说“确认投稿”。';
          const result = await api.reply(target, '把' + which + '投给「' + cmd.name + '」' + (cmd.location ? '，地点记为「' + cmd.location + '」' : '') + '，对吗？' + hint);
          task.prompt = receipt(result);
          if (allowed()) pending.set(who + '/' + (command || ref), task);
          return true;
        }
      }
      if (!allowed()) return true;
      if (cmd.action === 'submit' && !ids(api.settings().admins).includes(sender)) { await api.reply(msg, '只有模块设置里的管理 QQ 可以代投稿。'); return true; }
      if (!api.settings().live) { await api.reply(msg, '模拟模式：已识别' + (cmd.action === 'submit' ? '代投稿' : '识猫') + '指令。'); return true; }
      if (cmd.action === 'recognize' && !api.settings().consent) { await api.reply(msg, '本群尚未开启千问识猫授权。'); return true; }
      const photo = await quoted(api, { ...msg, replyId: ref }, cmd.index);
      const fresh = api.settings();
      if (!allowed() || !fresh.live) return true;
      const result = await send(fresh, cmd.action, { ...cmd, ...photo, group, sender, command,
        quote: ref, admins: cmd.action === 'submit' ? ids(fresh.admins) : undefined, consent: fresh.consent }, signal);
      if (!allowed()) return true;
      await api.reply(msg, result.text);
      for (const url of result.photos || []) await api.sendImage(msg.chatId, url);
    } catch (e) { if (!signal.aborted) await api.reply(msg, String(e.message || '本次请求未完成').slice(0,180)); }
    return true;
  });
}
