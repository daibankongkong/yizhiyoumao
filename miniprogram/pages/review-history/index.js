const config = require('../../config/env');
const submissions = require('../../services/submissions');
const { myRecordsPage } = require('../../utils/my-records-page');
Page(myRecordsPage(submissions, 'reviews', {
  data: { demo: config.mode === 'demo', emptyTitle: "暂时没有审核记录", emptyNote: "提交的内容处理后，会在这里留下审核记录。", subtitle: "查看已经处理的记录与审核说明。" }
}, wx));
