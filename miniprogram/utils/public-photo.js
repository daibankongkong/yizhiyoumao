// Only resize signed CloudBase URLs for approved public cat photos.
function thumbnailUrl(url, size = 480) {
  if (typeof url !== 'string' || !/^https:\/\/[a-z0-9-]+\.tcb\.qcloud\.la\/yzym\/public\/cats\/[^?#]+\?[^#]+$/i.test(url)) return url;
  return url + '&imageMogr2/thumbnail/' + size + 'x' + size + '/quality/76';
}

module.exports = { thumbnailUrl };
