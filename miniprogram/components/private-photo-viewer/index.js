Component({
  properties:{src:{type:String,value:''},title:{type:String,value:'我的照片'},note:{type:String,value:'本人私有预览'}},
  data:{failed:false},
  observers:{src(){this.setData({failed:false});}},
  methods:{close(){this.triggerEvent('close');},failed(){this.setData({failed:true});},stay(){}}
});
