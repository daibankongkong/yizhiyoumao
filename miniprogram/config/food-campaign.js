// 仅为首次读取前的筹备占位；正式内容由活动管理云端配置提供。
const model = require('../utils/food-campaign-data');
module.exports = model.present(model.defaults());
