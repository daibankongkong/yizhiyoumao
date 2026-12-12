const runtime = require('./lib/runtime');
const { createGateway } = require('./lib/gateway');
const gateway = createGateway(runtime);
const PUBLIC_READS = ['announcement', 'ranking'];
exports.main = runtime.endpoint('participation', async event => {
  const auth = PUBLIC_READS.includes(event.action) ? { identity: runtime.wxIdentity(), user: null } : await runtime.currentUser();
  return gateway.handle(event, auth);
});
