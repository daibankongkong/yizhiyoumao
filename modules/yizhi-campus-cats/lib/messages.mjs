export const ids = value => [...new Set(String(value || '').split(/[\s,，;；]+/).filter(x => /^[1-9]\d{0,19}$/.test(x)))];
export function intent(text) {
  if (/[别勿]|不要|不用|暂缓|能否|能不能|可不可以|不想|取消/.test(text)) return null;
  const pick = text.match(/^第\s*(\d{1,3})\s*张[，,：:\s]*/);
  const line = text.slice(pick?.[0].length || 0).trim();
  const index = pick ? Number(pick[1]) : null;
  const submit = line.match(/^(?:请)?(?:把这张(?:照片)?投给|投稿给|投给)\s*([^，,。！？?！\n]{1,80}?)(?:\s+编号\s+([a-zA-Z0-9_-]+))?(?:[，,]\s*地点[：:\s]*(.{1,80}))?[。！!]?$/);
  if (submit && !/[吗么呢？?]/.test(line)) return { action: 'submit', name: submit[1].trim(), catId: submit[2], location: submit[3], index };
  if (/^(?:帮我|麻烦你?|请)?(?:识猫|认猫|认一下|看看这是谁家猫|这是什么猫|这是谁|这只是谁|这是哪只猫|这是.{1,15}吗)[呀啊呢嘛？?！!。]*$/.test(line)) return { action: 'recognize', index };
  return null;
}
export async function quoted(api, msg, index) {
  let raw;
  try { const res = await api.native('qq', 'get_msg', { message_id: msg.replyId }); raw = res?.data ?? res; }
  catch { throw Error('原消息读取失败，请重新发送照片并引用它'); }
  if ((raw?.message_type != null && raw.message_type !== 'group') || String(raw?.group_id) !== String(msg.groupId) ||
      String(raw?.message_id) !== String(msg.replyId) || !/^[1-9]\d*$/.test(String(raw?.sender?.user_id)))
    throw Error('无法确认原图来自本群，请重新发送照片并引用它');
  const images = Array.isArray(raw.message) ? raw.message.filter(part => part.type === 'image') : [];
  if (!images.length) throw Error('引用的消息里没有可读取的图片');
  if (images.length > 1 && index === null) throw Error('原消息有多张图，请重新引用，并在指令前写“第2张”等序号');
  const selected = index ?? 1;
  if (!images[selected - 1]) throw Error('原消息里没有这个序号的图片');
  let data;
  const hub = api.core.hub;
  try {
    const media = await hub.mediaBytes(msg.chatId, images[selected - 1]);
    data = media?.bytes ?? media;
  } catch { /* Older gateways may only retain an individually addressable cached image. */ }
  if (!(data instanceof Uint8Array) && typeof hub.referenceImage === 'function') {
    try { data = await hub.referenceImage(msg, 'msg:' + msg.replyId + ':' + selected); }
    catch { throw Error('原图已过期或无法读取，请重新发图'); }
  }
  if (!(data instanceof Uint8Array) || !data.byteLength) throw Error('无法读取原图，请重新发图');
  if (data.byteLength > 2097152) throw Error('请将图片压缩到 2 MB 以内再引用');
  return { author: String(raw.sender.user_id), index: selected, image: Buffer.from(data).toString('base64'), photoTime: raw.time };
}
