const { enhancePage } = require('../../utils/page-experience');
const { createReviewDetailPage } = require('../../utils/review-detail-page');
const review = require('../../services/review');
const catalog = require('../../services/catalog');
const privatePreview = require('../../services/private-preview');
const navigation = require('../../utils/navigation');
Page(enhancePage('review-detail', createReviewDetailPage({review, catalog, privatePreview, navigation, wx}), wx));
