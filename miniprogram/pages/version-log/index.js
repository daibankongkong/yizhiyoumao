const routes = require('../../config/routes');
Page({onLoad(){wx.redirectTo({url:routes.community_info+'?type=team'});}});
