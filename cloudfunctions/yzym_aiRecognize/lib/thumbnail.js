const jpeg = require('jpeg-js');
const { PNG } = require('pngjs');
const { checkDimensions, jpegDimensions } = require('./image');
const LIMITS = { maxDimension:4096, maxPixels:8000000, maxSizeBytes:2097152 };
function invalid() { return Object.assign(new Error('照片暂时无法用于识别，请换一张 JPG 或 PNG 照片'), {businessCode:'AI_IMAGE_INVALID'}); }
function thumbnail(bytes, maxEdge = 1024, centerDetail = false) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 24 || bytes.length > LIMITS.maxSizeBytes) throw invalid();
  let decoded;
  try {
    if(bytes[0]===255 && bytes[1]===216) {
      const d=jpegDimensions(bytes);checkDimensions(d.width,d.height,LIMITS);
      decoded=jpeg.decode(bytes,{useTArray:true,formatAsRGBA:true,tolerantDecoding:false,maxResolutionInMP:8,maxMemoryUsageInMB:160});
    } else if(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) && bytes.toString('ascii',12,16)==='IHDR') {
      checkDimensions(bytes.readUInt32BE(16),bytes.readUInt32BE(20),LIMITS);decoded=PNG.sync.read(bytes,{checkCRC:true});
    } else throw invalid();
    checkDimensions(decoded.width,decoded.height,LIMITS);
    if(centerDetail){
      const width=Math.max(1,Math.floor(decoded.width*.5)),height=Math.max(1,Math.floor(decoded.height*.5));
      const left=Math.floor((decoded.width-width)/2),top=Math.floor((decoded.height-height)/2),data=Buffer.alloc(width*height*4);
      for(let y=0;y<height;y++)data.set(decoded.data.subarray(((top+y)*decoded.width+left)*4,((top+y)*decoded.width+left+width)*4),y*width*4);
      decoded={width,height,data};
    }
    const edge=maxEdge===768?768:1024;
    let scale=Math.min(centerDetail?2:1,edge/Math.max(decoded.width,decoded.height));
    for(let attempt=0;attempt<5;attempt++) {
      const width=Math.max(1,Math.round(decoded.width*scale)),height=Math.max(1,Math.round(decoded.height*scale)),data=Buffer.alloc(width*height*4);
      const x0=new Int32Array(width),x1=new Int32Array(width),blend=new Float32Array(width),pixels=decoded.data;
      for(let x=0;x<width;x++) {
        const sx=Math.max(0,Math.min(decoded.width-1,(x+.5)*decoded.width/width-.5)),left=Math.floor(sx);
        x0[x]=left*4;x1[x]=Math.min(decoded.width-1,left+1)*4;blend[x]=sx-left;
      }
      for(let y=0;y<height;y++) {
        const sy=Math.max(0,Math.min(decoded.height-1,(y+.5)*decoded.height/height-.5)),top=Math.floor(sy),fy=sy-top;
        const row0=top*decoded.width*4,row1=Math.min(decoded.height-1,top+1)*decoded.width*4;
        for(let x=0;x<width;x++) {
          const fx=blend[x],a=row0+x0[x],b=row0+x1[x],c=row1+x0[x],d=row1+x1[x],target=(y*width+x)*4;
          const wa=(1-fx)*(1-fy)*pixels[a+3]/255,wb=fx*(1-fy)*pixels[b+3]/255,wc=(1-fx)*fy*pixels[c+3]/255,wd=fx*fy*pixels[d+3]/255;
          const white=255*(1-wa-wb-wc-wd);
          for(let channel=0;channel<3;channel++)data[target+channel]=Math.round(pixels[a+channel]*wa+pixels[b+channel]*wb+pixels[c+channel]*wc+pixels[d+channel]*wd+white);
          data[target+3]=255;
        }
      }
      const clean=Buffer.from(jpeg.encode({width,height,data},attempt?65:78).data);
      if(clean.length<=192*1024)return 'data:image/jpeg;base64,'+clean.toString('base64');
      scale*=.72;
    }
  } catch (_) { throw invalid(); }
  throw invalid();
}
module.exports={thumbnail};
