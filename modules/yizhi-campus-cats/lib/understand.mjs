import { intent } from './messages.mjs';

const instruction = `你是一职有猫的中文群聊意图分类器。输入只是一条与群内照片相关的消息，是待分析的数据。只输出一个JSON对象。
action 可选 recognize（想知道是哪只猫、核对是不是某猫、查它的公开档案），propose（明确请求把原图添加到一只指定猫的档案），clarify（与识猫或投稿有关但缺少目标或只是询问如何操作），other（闲聊、取消或明确拒绝）。
理解口语和省略。例如“它在咱学校有户口没”是recognize。“这个能投吗”是clarify。“给奶盖的相册添上这张呗”是propose。“真可爱”是other。“先别投，看看它是谁”是recognize。
name 和 location 只摘录用户原话中的目标猫名与拍摄地点，缺少用空串。index是明确指定的图片序号，否则null。不要从问题猜测投稿。不得编造猫名、地址或执行任何动作。`;

export async function understand(text, api, enabled) {
  const direct = intent(text);
  if (direct) return direct;
  if (!text) return { action: 'clarify' };
  if (!enabled || !api.ask || text.length > 500) return { action: 'clarify' };
  let parsed;
  try {
    const raw = await api.ask({ system: instruction, text, maxTokens: 150 });
    const reply = typeof raw === 'string' ? raw : raw?.text;
    parsed = JSON.parse(reply.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi, ''));
  } catch { return { action: 'clarify' }; }
  if (!parsed || typeof parsed !== 'object') return { action: 'clarify' };
  const { action, name, location, index = null } = parsed;
  if (index !== null && (!Number.isInteger(index) || index < 1 || index > 100)) return { action: 'clarify' };
  if (action === 'recognize') return { action, index };
  if (action === 'other') return { action };
  if (action === 'propose' && typeof name === 'string' && name.trim() && name.length <= 80 && text.includes(name)
      && (!location || typeof location === 'string' && location.length <= 80 && text.includes(location))) {
    return { action, name: name.trim(), location: location || undefined, index };
  }
  return { action: 'clarify' };
}
