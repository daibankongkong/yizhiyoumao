const fs = require('node:fs/promises');
const path = require('node:path');
const policy = require('../../cloud-shared/policy');
const { tableName, EXPECTED_APP_ID } = require('../../cloud-shared/collections');
const fault = (businessCode, message) => Object.assign(new Error(message), { businessCode });

function runtimeFor(db, cloud, environmentId = 'demo') {
  return { db, cloud, environmentId, tableName, policy, fault, asIso: value => value instanceof Date ? value.toISOString() : typeof value === 'string' ? value : null, collection: name => db.collection(tableName(name)),
    requirePermission(user, permission) { if (!policy.can(user, permission)) throw fault('FORBIDDEN', '当前账号没有档案编辑权限'); } };
}

function demoSeed() {
  const names = ['示例·橘子', '示例·小白', '示例·花卷', '示例·煤球', '示例·奶盖', '示例·三花'];
  const places = ['第一食堂', '图书馆', '教学楼', '第一食堂', '操场', '图书馆'];
  return { users: [{ _id: 'u_' + 'a'.repeat(64), _openid: 'demo-local', appId: EXPECTED_APP_ID, role: 'super_volunteer', status: 'active', deletedAt: null, nickname: '演示管理员' }],
    cats: names.map((name, i) => ({ _id: 'demo_cat_' + (i + 1), name, sex: ['male', 'female', 'unknown'][i % 3], coatColor: ['橘白', '纯白', '狸花', '纯黑', '奶牛', '三花'][i],
      ageEstimate: '', breed: '未知', bodySize: 'unknown', neuterStatus: 'unknown', personalityTags: [], aliases: [], birthMonth: '', interactionGuide: '', adoptionStatus: 'unknown',
      intro: '这是一份虚构档案，用于体验电脑端编辑操作。', frequentLocationName: places[i], status: i === 4 ? 'under_observation' : 'active',
      visibility: 'published', deletedAt: null, coverPhotoId: null, profileVersion: 0, updatedAt: new Date(Date.now() - i * 60000).toISOString() })), review_logs: [], cat_photos: [] };
}

// 与云数据库同形的本地演示存储；事务串行提交，先落盘再更新内存。
async function demoRuntime(filename) {
  let state;
  try { state = JSON.parse(await fs.readFile(filename, 'utf8'), (key, value) => /At$|Until$/.test(key) && typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) ? new Date(value) : value); }
  catch (error) { if (error.code !== 'ENOENT') throw error; state = demoSeed(); }
  if(state.users[0]?._id==='u_demo_admin')state.users[0]._id='u_'+'a'.repeat(64);
  let tail = Promise.resolve();
  function matches(value, condition) {
    if (condition && typeof condition === 'object' && condition.op) {
      if (condition.op === 'gt') return value > condition.values;
      if (condition.op === 'or') return condition.values.some(c => matches(value, c));
      if (condition.op === 'in') return condition.values.includes(value);
      if (condition.op === 'exists') return (value !== undefined) === condition.values;
      return value === condition.values;
    }
    if (value instanceof Date && condition instanceof Date) return value.getTime() === condition.getTime();
    return value === condition;
  }
  const command = Object.fromEntries(['or', 'in', 'eq', 'exists', 'gt'].map(op => [op, values => ({ op, values })]));
  function collection(name, source = () => state) {
    const logical = name.replace(/^yzym_/, '');
    function query(filter = {}, order = [], offset = 0, limit = 100) {
      return { where: f => query(f, order, offset, limit), orderBy: (key, direction) => query(filter, [...order, [key, direction]], offset, limit),
        skip: n => query(filter, order, n, limit), limit: n => query(filter, order, offset, n), async count() { return { total: (source()[logical] || []).filter(row => Object.entries(filter).every(([key, value]) => matches(row[key], value))).length }; }, async get() {
          let rows = (source()[logical] || []).filter(row => Object.entries(filter).every(([key, value]) => matches(row[key], value)));
          for (const [key, direction] of [...order].reverse()) rows.sort((a, b) => (a[key] > b[key] ? 1 : a[key] < b[key] ? -1 : 0) * (direction === 'desc' ? -1 : 1));
          return { data: structuredClone(rows.slice(offset, offset + limit)) };
        } };
    }
    return { ...query(), doc(id) { return { async set({data}) { const rows=source()[logical] || (source()[logical]=[]); const i=rows.findIndex(r=>r._id===id); const next={...structuredClone(data),_id:id}; if(i<0)rows.push(next);else rows[i]=next; }, async get() {
      const row = (source()[logical] || []).find(row => row._id === id);
      if (!row) throw { errMsg: 'document with _id ' + id + ' does not exist' };
      return { data: structuredClone(row) };
    }, async update({ data }) {
      const row = (source()[logical] || []).find(row => row._id === id);
      if (!row) throw fault('NOT_FOUND', '记录不存在');
      Object.assign(row, structuredClone(data));
    } }; }, async add({ data }) {
      const rows = source()[logical] || (source()[logical] = []);
      if (rows.some(row => row._id === data._id)) throw fault('DUPLICATE', '记录已存在');
      rows.push(structuredClone(data));
    } };
  }
  const db = { collection, command, serverDate: () => new Date(), runTransaction(handler) {
    const work = tail.then(async () => {
      const staged = structuredClone(state);
      const result = await handler({ collection: name => collection(name, () => staged) });
      await fs.mkdir(path.dirname(filename), { recursive: true });
      const temporary = filename + '.tmp';
      await fs.writeFile(temporary, JSON.stringify(staged, null, 2), { mode: 0o600 });
      await fs.rename(temporary, filename); state = staged;
      return result;
    }); tail = work.catch(() => {}); return work;
  } };
  const root = require('../../cloud-shared/storage-ledger').ROOT;
  const cloud = { async uploadFile({ cloudPath, fileContent }) {
    const folder = filename + '.images'; await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, require('node:crypto').createHash('sha256').update(root + cloudPath).digest('hex')), fileContent, { mode: 0o600 });
    return { fileID: root + cloudPath };
  }, async deleteFile() { return { fileList: [] }; } };
  const runtime = runtimeFor(db, cloud);
  runtime.imageDeps = { download: async id => fs.readFile(path.join(filename + '.images', require('node:crypto').createHash('sha256').update(id).digest('hex'))) };
  return { runtime, actorId: state.users[0]._id, mode: 'demo' };
}

function cloudRuntime(env = process.env) {
  const required = ['ADMIN_CLOUD_ENV', 'ADMIN_OPERATOR_ID', ...(env.CLOUDBASE_APIKEY ? [] : ['TENCENTCLOUD_SECRETID', 'TENCENTCLOUD_SECRETKEY'])];
  for (const key of required) {
    if (!env[key]) throw new Error('正式模式缺少服务端配置：' + key);
  }
  if (!/^u_[a-f0-9]{64}$/.test(env.ADMIN_OPERATOR_ID)) throw new Error('ADMIN_OPERATOR_ID 必须是现有管理员的完整用户编号');
  if (env.CLOUDBASE_APIKEY) {
    const { apiKeyApp, adaptNodeDatabase } = require('./node-database');
    const app = apiKeyApp(env);
    const cloud = { uploadFile: x => app.uploadFile(x), async deleteFile(x) { const r=await app.deleteFile(x);return {fileList:(r.fileList||[]).map(f=>({...f,status:f.code==='SUCCESS'||f.code==='OK'||f.code===0?0:-1}))}; }, async getTempFileURL(x) { const r=await app.getTempFileURL(x); return {fileList:r.fileList.map(f=>({...f,status:f.code==='SUCCESS'||f.code==='OK'||f.code===0?0:-1}))}; } };
    return { runtime: runtimeFor(adaptNodeDatabase(app.database()), cloud, env.ADMIN_CLOUD_ENV), actorId: env.ADMIN_OPERATOR_ID, mode: 'cloud' };
  }
  const sdk = require('../../cloudfunctions/yzym_volunteerGateway/node_modules/wx-server-sdk');
  const cloud = sdk.createNewInstance({ env: env.ADMIN_CLOUD_ENV, secretId: env.TENCENTCLOUD_SECRETID, secretKey: env.TENCENTCLOUD_SECRETKEY,
    sessionToken: env.TENCENTCLOUD_SESSIONTOKEN || undefined });
  return { runtime: runtimeFor(cloud.database(), cloud, env.ADMIN_CLOUD_ENV), actorId: env.ADMIN_OPERATOR_ID, mode: 'cloud' };
}
module.exports = { demoRuntime, demoSeed, cloudRuntime, runtimeFor };
