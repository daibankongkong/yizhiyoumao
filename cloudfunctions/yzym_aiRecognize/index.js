const runtime=require('./lib/runtime');
const {createAi}=require('./lib/gateway');
const gateway=createAi(runtime,{env:process.env});
exports.main=runtime.endpoint('aiRecognize',event=>gateway.handle(event));
