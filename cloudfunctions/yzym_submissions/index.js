const runtime = require('./lib/runtime');
runtime.notifications = require('./lib/notification-queue').createNotifications(runtime);
runtime.storageLedger = require('./lib/storage-ledger').createStorageLedger(runtime);
const { createGateway } = require('./lib/gateway');
const gateway = createGateway(runtime);
exports.main = runtime.endpoint('submissions', async event => {
  const identityAndUser = await runtime.currentUser();
  return gateway.handle(event, identityAndUser);
});
