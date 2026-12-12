const { invalid } = require('../../cloudfunctions/yzym_volunteerGateway/lib/validation');
const { FIELDS } = require('./archive-tools');
const LABELS={id:'档案编号',profileVersion:'档案版本',name:'名字',sex:'性别',coatColor:'毛色',ageEstimate:'年龄估计',breed:'品种',bodySize:'体型',neuterStatus:'绝育情况',personalityTags:'性格标签',intro:'简介',frequentLocationName:'常出没地点',status:'档案状态',aliases:'别名',birthMonth:'估计出生月份',interactionGuide:'相处指南',adoptionStatus:'领养状态'};
const ENUMS={sex:{待确认:'unknown',公:'male',母:'female'},bodySize:{待确认:'unknown',偏小:'small',中等:'medium',偏大:'large'},neuterStatus:{待确认:'unknown',已绝育:'yes',未绝育:'no'},adoptionStatus:{待确认:'unknown',未领养:'not_adopted',寻找领养:'open',寄养中:'fostered',已领养:'adopted'},status:{校园活动中:'active',观察中:'under_observation',已救助:'rescued',已领养:'adopted',暂未发现:'missing',已离世:'deceased',已归档:'archived'}};
function parseCSV(text) {
  const rows=[];let row=[],cell='',quoted=false,closed=false;
  text=text.replace(/^\ufeff/,'');
  function pushCell(){row.push(cell);cell='';closed=false;if(row.length>25)throw invalid('表格列数过多');}
  function pushRow(){pushCell();if(row.some(x=>x.trim()))rows.push(row);row=[];if(rows.length>201)throw invalid('每次最多导入 200 行档案');}
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(quoted){if(c==='"'){if(text[i+1]==='"'){cell+='"';i++;}else{quoted=false;closed=true;}}else cell+=c;}
    else if(c==='"'){if(cell || closed)throw invalid('CSV 引号格式无效');quoted=true;}
    else if(c===',')pushCell();
    else if(c==='\r'||c==='\n'){if(c==='\r'&&text[i+1]==='\n')i++;pushRow();}
    else{if(closed)throw invalid('CSV 引号后含有多余内容');cell+=c;}
    if(cell.length>2000)throw invalid('表格单元格过长');
  }
  if(quoted)throw invalid('CSV 引号未闭合');if(cell||row.length)pushRow();return rows;
}
async function inspectZip(bytes) {
  const yauzl=require('yauzl');
  await new Promise((resolve,reject)=>yauzl.fromBuffer(bytes,{lazyEntries:true},(error,zip)=>{
    if(error)return reject(invalid('Excel 文件无法读取，请重新另存为 .xlsx'));
    let count=0,total=0,expanded=0,done=false,active;
    const fail=()=>{if(done)return;done=true;active?.destroy();zip.close();reject(invalid('Excel 文件过大、含超出 200 行/25 列的内容或不受支持，请使用导出的简单表格'));};
    zip.on('error',fail);zip.on('entry',entry=>{
      total+=entry.uncompressedSize;count++;
      if(total>20*1024*1024 || count>200 || /vbaProject|externalLinks/i.test(entry.fileName) || entry.generalPurposeBitFlag&1)return fail();
      if(/\/$/.test(entry.fileName)){zip.readEntry();return;}
      // 校验实际解压量，不能只相信中央目录声明的大小。
      zip.openReadStream(entry,(error,stream)=>{
        if(error||done){stream?.destroy();return fail();}active=stream;const chunks=[];
        const inspect=/^xl\/(worksheets\/[^/]+|sharedStrings|styles)\.xml$/i.test(entry.fileName);
        stream.on('error',fail);stream.on('data',chunk=>{expanded+=chunk.length;if(expanded>20*1024*1024)return fail();if(inspect)chunks.push(chunk);});
        stream.on('end',()=>{
          if(done)return;
          if(inspect){const xml=Buffer.concat(chunks).toString('utf8');
            if(/worksheets\//i.test(entry.fileName)){
              if((xml.match(/<row\b/g)||[]).length>201 || (xml.match(/<c\b/g)||[]).length>5025)return fail();
              for(const m of xml.matchAll(/<row\b[^>]*\br\s*=\s*['"](\d+)['"]/g))if(Number(m[1])>201)return fail();
              for(const m of xml.matchAll(/<c\b[^>]*\br\s*=\s*['"]([A-Za-z]+)(\d+)['"]/g)){let col=0;for(const c of m[1].toUpperCase())col=col*26+c.charCodeAt(0)-64;if(col>25||Number(m[2])>201)return fail();}
            }
            if(/sharedStrings/i.test(entry.fileName)&&(xml.match(/<si\b/g)||[]).length>5025)return fail();
            if(/styles/i.test(entry.fileName)&&(xml.match(/<(?:xf|font|fill|border)\b/g)||[]).length>2000)return fail();
          }
          active=null;zip.readEntry();
        });
      });
    });zip.on('end',()=>{if(!done){done=true;resolve();}});zip.readEntry();
  }));
}
async function parseSpreadsheet(payload) {
  if(typeof payload.name!=='string' || !/\.(csv|xlsx)$/i.test(payload.name))throw invalid('请选择 CSV 或 XLSX 表格');
  if(typeof payload.data!=='string' || payload.data.length>5600000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload.data))throw invalid('表格文件无效或超过 4MB');
  const bytes=Buffer.from(payload.data,'base64');if(bytes.length>4*1024*1024)throw invalid('表格文件不能超过 4MB');
  let rows;
  if(/\.csv$/i.test(payload.name)){let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw invalid('CSV 编码无法读取，请另存为 UTF-8 CSV 或 XLSX');}rows=parseCSV(text);}
  else{
    await inspectZip(bytes);const workbook=new (require('exceljs').Workbook)();
    try{await workbook.xlsx.load(bytes);}catch{throw invalid('Excel 文件无法读取，请重新另存为 .xlsx');}
    const sheets=workbook.worksheets.filter(s=>s.state==='visible');if(sheets.length!==1)throw invalid('请只保留一个可见工作表再导入');
    const sheet=sheets[0];if(sheet.actualRowCount>201 || sheet.rowCount>201 || sheet.columnCount>25)throw invalid('每次最多 200 行、25 列，请删除表格外多余内容');
    rows=[];sheet.eachRow(row=>{const cells=[];for(let i=1;i<=sheet.columnCount;i++){
      const value=row.getCell(i).value;
      if(value && typeof value==='object')throw invalid('表格不支持公式、超链接、日期对象或富文本；请粘贴为纯文本');
      const text=value===null||value===undefined?'':String(value);if(text.length>2000)throw invalid('表格单元格过长');cells.push(text);
    }if(cells.some(x=>x.trim()))rows.push(cells);});
  }
  if(rows.length<2)throw invalid('表格中没有档案数据');
  const headers=rows.shift().map(h=>h.trim()), lookup={...Object.fromEntries(Object.entries(LABELS).map(([k,label])=>[label,k])),...Object.fromEntries(Object.keys(LABELS).map(k=>[k,k]))};
  const keys=headers.map(h=>own(lookup,h)?lookup[h]:null);
  if(keys.some(k=>!k))throw invalid('表头含不支持的列，请从后台导出的表格开始编辑');
  if(new Set(keys).size!==keys.length || !keys.includes('id') || !keys.includes('profileVersion'))throw invalid('表头必须包含唯一的“档案编号”和“档案版本”');
  const items=rows.map((cells,index)=>{
    if(cells.length>headers.length && cells.slice(headers.length).some(x=>x.trim()))throw invalid('第 '+(index+2)+' 行列数与表头不一致');
    const values=Object.fromEntries(keys.map((k,i)=>[k,(cells[i]||'').trim()])),patch={};
    for(const key of FIELDS)if(own(values,key) && values[key]!==''){
      let value=values[key];if(/^''/.test(value)||/^'[\s]*[=+@-]/.test(value))value=value.slice(1);
      if(value==='【清空】')value=['aliases','personalityTags'].includes(key)?[]:'';
      else if(['aliases','personalityTags'].includes(key))value=value.split(/[、,，\n]/).map(x=>x.trim()).filter(Boolean);
      else value=ENUMS[key]?.[value]??value;patch[key]=value;
    }
    return {id:values.id,expectedVersion:/^\d+$/.test(values.profileVersion)?Number(values.profileVersion):-1,patch,line:index+2};
  });
  return {items};
}
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
module.exports={parseSpreadsheet,parseCSV,LABELS};
