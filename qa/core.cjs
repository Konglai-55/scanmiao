/* global __dirname */
const fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path');
const text=f=>fs.readFileSync(path.join(__dirname,'..',f),'utf8');
const remap=require('../protection'),merge=require('../reread');
const quad=(x,y,w,h)=>({topLeft:{x,y},topRight:{x:x+w,y},bottomRight:{x:x+w,y:y+h},bottomLeft:{x,y:y+h}});
const full=quad(0,0,100,100),small=quad(10,10,80,80);
for(let r=0;r<4;r++){
 const [out]=remap([[.2,.3,.6,.8]],full,small,r);
 assert(out.every((v,i)=>Math.abs(v-[.125,.25,.625,.875][i])<1e-6));
 assert.throws(()=>remap([[0,0,.6,.8]],full,small,r));
}
const a={page:0,boxes:[[.1,.1,.3,.16]],adjusted:true};
const b={page:0,boxes:[[.1,.2,.3,.25]],adjusted:true};
const c={page:1,boxes:[[.1,.3,.3,.4]]};
const m=merge(['手改','原签名','下一页'],[a,b,c],0,{data:'未改',refs:[a]},[b.boxes[0]],true);
assert.equal(m.text,'手改\n下一页');assert.equal(m.kept,1);
for(const [aligned,masked,expected] of [[true,false,1],[false,false,0],[true,true,0]]){
 const row={...a,adjusted:false,initial:'原字'};
 assert.equal(merge(['手改'],[row],0,{data:'重读',refs:[a]},masked?a.boxes:[],aligned).kept,expected);
 assert.equal(merge(['原字'],[row],0,{data:'重读',refs:[a]},[],aligned).kept,0);
}
const groups=Function(text('LineReview.js').split('export function reviewGroups')[1].split('// A strip')[0].replace(/^\(/,'return function('))();
const marks=[{start:0,end:1},{start:1,end:2},{start:3,end:4}];
const ref={boxes:[[.1,.1,.3,.2]],stops:[[2500,5000,7500]]};
assert.equal(groups('文字校对',ref,marks).length,2);
assert.equal(groups('文字校对',{...ref,adjusted:true},marks).length,3);
assert.equal(marks[0].end,1);
const ink=Function(require('../ink')+'\nreturn documentInk')();
const w=320,h=240,data=new Uint8ClampedArray(w*h*4);
for(let i=0;i<w*h;i++){
 const x=i%w,y=Math.floor(i/w),bg=x<160?225:128;
 let level=bg;
 if(y===40)level-=9;
 if(y===80)level-=65;
 data.set(y===120?[190,32,30,255]:[level,level,level,255],4*i);
}
ink({data,width:w,height:h},false,false);
const pixel=(x,y)=>data[(x+y*w)*4];
for(const x of [20,100,159,160,180,300]){
 assert(pixel(x,40)<254);assert(pixel(x,80)<180);
 assert(pixel(x,60)>=252);assert.equal(pixel(x,120),190);
}
const policy=require('../vendor/reader-policy.cjs')(true);
for(const s of ['金额：1280','日期2026','编号A10','姓名：甲乙','叁佰元整']){
 const line={text:s,hints:[]};
 policy.remember(line);line.text='别的字';policy.guard([line]);
 assert.equal(line.text,s);
}
// Column role labels alone are insufficient. Empty rules, ordinary tables
// and a sentence mentioning signatures must never create a suggestion.
const signatures=require('../vendor/signatures.cjs');
for(const shape of ['solid','ring','outlined']){
 const sheet={width:600,height:600,data:new Uint8ClampedArray(600*600*4).fill(255)};
 for(let x=210;x<=390;x++)for(let y=210;y<=390;y++){
  if(shape==='ring'&&Math.abs(Math.hypot(x-300,y-300)-80)>7)continue;
  if(shape==='outlined'&&Math.max(Math.abs(x-300),Math.abs(y-300))<63)continue;
  const i=(600*y+x)*4;
  sheet.data[i+1]=sheet.data[i+2]=0;
 }
 assert.equal(signatures(sheet,[]).length,shape==='solid'?0:1,shape);
}
const columns=require('../vendor/signature-columns.cjs');
const signed={width:600,height:600,data:new Uint8ClampedArray(600*600*4).fill(255)};
const roles=[{text:'经办',box:[.1,.2,.17,.24]},{text:'批准',box:[.5,.2,.57,.24]}];
const heading={text:'签批记录',box:[.1,.12,.3,.17]};
for(const x of [60,300])for(let y=170;y<320;y++)for(let i=x;i<x+210;i++)
 if(y===170||y===319||i===x||i===x+209)signed.data[4*(600*y+i)+1]=0;
assert.equal(columns(signed,[heading,...roles]).length,0);
for(const x of [100,340])for(let y=210;y<248;y++)for(let i=x;i<x+45;i++)
 signed.data[4*(600*y+i)+1]=0;
assert.equal(columns(signed,roles).length,0);
assert.equal(columns(signed,[{...heading,text:'签字后文件生效'},...roles]).length,0);
assert.equal(columns(signed,[heading,...roles]).length,2);
assert.equal(columns(signed,[heading,roles[0]]).length,0);
const camera=text('ScanCamera.js');
const hint=Function(camera.slice(camera.indexOf('function takeoverHint('),camera.indexOf('function similar('))+'return takeoverHint')();
assert.match(hint({count:1,reason:'已找到纸张，请保持稳定'}),/点一下/);
assert.match(hint({reason:'纸边不清，请调整角度'}),/点一下/);
assert.match(hint({count:1,reason:'请后移，让四角都入镜'}),/后移/);
assert.match(hint({focus:[.3,.4],count:1}),/稳定/);
assert.equal(hint({reason:'光线太暗，请打开补光'}),'光线太暗，请打开补光');
const take=Function('scope','with(scope){'+camera.slice(camera.indexOf('async function take()'),camera.indexOf('// Count capture and detection time'))+';return take()}');
const press=Function('scope','with(scope){'+camera.slice(camera.indexOf('function pressShutter()'),camera.indexOf('function detectorFailed()'))+';pressShutter()}');
async function race(at) {
 let pending,release,shots=0;
 const wait=new Promise(r=>pending=r);
 const block=async k=>{if(at===k){pending();await new Promise(r=>release=r)}};
 const scope={cancelled:false,AppState:{currentState:'active'},manual:null,running:{current:false},state:{},auto:true,batch:true,inspectShot:true,
  ready:true,loaded:true,captured:false,pending:{},sequence:{current:0},lastPage:{},camera:{current:{takePictureAsync:async()=>{await block(0);return {width:600,height:800,release(){}}}}},
  inspect:async(j,c)=>{await block(c?2:1);return {corners:[],pattern:[1]}},jpeg:async()=>1,observe:()=>({capture:true}),
  onShot:{current:async()=>{shots++;await block(3);return true}},update(){},setCaptured(){},setManual(){},setFailed(){throw Error('unexpected')},setDetection(){throw Error('unexpected')},setAuto(){},waiting:{}};
 const job=take(scope);await wait;press(scope);press(scope);
 release();await job;
 if(scope.running.manual){at=-1;scope.manual='inspect';await take(scope)}
 assert.equal(shots,1);
}
// Exercise the actual bundled router, including a rejected speculative job.
async function fallback(){
 const src=text('vendor/reader.html'),start=src.lastIndexOf('function pageReader(');
 const code=src.slice(start,src.indexOf('return {read,prefetch}',start))+'return {read,prefetch}}';
 const failed=[],serial=[],pages=[],scope={helper:{},launchReader:null,window:{},protectedText:/^never$/,hanCount:()=>0,
  recognize:async(box,worker)=>{
   if(worker){failed.push(box.id);throw Error('injected worker failure')}
   serial.push(box.id);return {text:String(box.id),mean:1,hints:[]};
  }};
 const make=Function('scope','with(scope){return '+code+'}')(scope);
 for(const page of [1,2]){
  const reader=make(1000,true,700),ahead=new Map();
  const boxes=Array.from({length:8},(_,i)=>({id:page*100+i,img:{width:112,height:30}}));
  for(const [i,box] of boxes.entries()){
   reader.prefetch(boxes,i,ahead);
   pages.push(+(await reader.read(box,ahead.get(i))).text);ahead.delete(i);
  }
  assert.equal(ahead.size,0);
 }
 assert(failed.length>0);assert.deepEqual(serial,pages);
 assert.deepEqual(pages,Array.from({length:16},(_,i)=>100+100*Math.floor(i/8)+i%8));
 console.log('PASS two pages in order, rejected worker tasks',failed.length);
}
(async()=>{await fallback();for(let i=0;i<4;i++)await race(i);console.log('PASS four shutter race points, pencil, colour, shadow, protection remap, surviving edits, group expansion and sensitive fields')})().catch(e=>{console.error(e);process.exitCode=1});
