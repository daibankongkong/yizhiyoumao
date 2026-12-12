// 仅在本机服务端使用。将 Node SDK 的直接数据参数适配为既有维护模块的微信 SDK 形状。
function adaptNodeDatabase(native) {
  const checked = async work => {
    const result = await work;
    if (result?.code && result.code !== 'OK') throw Object.assign(new Error('云数据库请求失败'), { code: result.code });
    return result;
  };
  function wrapQuery(query) {
    return { where: filter => wrapQuery(query.where(filter)), orderBy: (key, direction) => wrapQuery(query.orderBy(key, direction)),
      skip: offset => wrapQuery(query.skip(offset)), limit: count => wrapQuery(query.limit(count)), get: () => checked(query.get()), count: () => checked(query.count()) };
  }
  function wrapCollection(collection) {
    return { ...wrapQuery(collection), doc(id) {
      const document = collection.doc(id);
      return { get: () => checked(document.get()), set: ({ data }) => checked(document.set(data)), update: ({ data }) => checked(document.update(data)) };
    }, add: ({ data }) => checked(collection.add(data)) };
  }
  return { command: native.command, collection: name => wrapCollection(native.collection(name)), serverDate: (...args) => native.serverDate(...args),
    runTransaction: handler => native.runTransaction(tx => handler({ collection: name => wrapCollection(tx.collection(name)) })) };
}

function apiKeyApp(env) {
  if (typeof env.ADMIN_CLOUD_ENV !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(env.ADMIN_CLOUD_ENV)) throw new Error('云环境编号无效');
  if (typeof env.CLOUDBASE_APIKEY !== 'string' || env.CLOUDBASE_APIKEY.length < 20 || env.CLOUDBASE_APIKEY.length > 16384 || /\s/.test(env.CLOUDBASE_APIKEY)) throw new Error('需要有效的服务端 API Key');
  const cloudbase = require('@cloudbase/node-sdk');
  const app = cloudbase.init({ env: env.ADMIN_CLOUD_ENV, region: 'ap-shanghai', accessKey: env.CLOUDBASE_APIKEY, throwOnCode: true, timeout: 15000 });
  return app;
}
function apiKeyDatabase(env) { return adaptNodeDatabase(apiKeyApp(env).database()); }
module.exports = { adaptNodeDatabase, apiKeyDatabase, apiKeyApp };
