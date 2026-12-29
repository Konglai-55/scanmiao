// Scanic runs entirely inside the local WebView. Only JPEG bytes cross the bridge.
const scanic = require('./vendor/scanic.json');

module.exports = `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; worker-src blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline' 'wasm-unsafe-eval'">
<style>
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}
body{background:#0b1221;color:white;font:15px -apple-system,BlinkMacSystemFont,sans-serif;margin:0;height:100vh;display:flex;flex-direction:column;overflow:hidden}
#stage{flex:1;position:relative;min-height:0;margin:8px 16px;touch-action:none}
#stage.reviewing{overflow:hidden}
#preview,#crop{position:absolute;inset:0;width:100%;height:100%;object-fit:contain}
#target{position:absolute;inset:12px;margin:auto;max-width:calc(100% - 24px);max-height:calc(100% - 24px);cursor:crosshair;-webkit-touch-callout:none}
#pick[aria-pressed=true]{background:#DDF1FF;color:#103C5C}
#marks{position:absolute;pointer-events:none}
#marks span{position:absolute;border:1.5px solid #168aff;border-radius:3px;box-shadow:0 0 0 1px #ffffffb0}
#stage.marking #marks{cursor:crosshair;pointer-events:auto;-webkit-touch-callout:none}
#stage.marking #marks span{background:#1883ed16}
#stage.marking #preview{pointer-events:none}
#stage.marking+#status button{display:none}
#stage.marking+#status #hint{color:#deefff;font-size:15px}
#markTools p{text-align:center;font-size:13px;color:#aedcff;margin:0 0 12px}
#hint{color:#bdcce3;text-align:center;font-size:13px;line-height:20px;flex:1;font-variant-numeric:tabular-nums}
#status{display:flex;align-items:center;width:100%;max-width:700px;padding:0 16px;margin:0 auto 4px;gap:6px;min-height:44px}
button{cursor:pointer;touch-action:manipulation;-webkit-touch-callout:none}
button:focus-visible{outline:2px solid #64C2FF;outline-offset:2px}
button:disabled{cursor:default;opacity:.5}
button svg{height:18px;width:18px;stroke:currentColor;stroke-linecap:round;stroke-linejoin:round;fill:none;stroke-width:1.65}
#status button,#tools button{display:flex;gap:5px;align-items:center;justify-content:center}
#status button{min-height:44px;min-width:44px;padding:0 6px;background:transparent;border:none;color:#BCE6FF;font:500 14px -apple-system,sans-serif;touch-action:none;border-radius:16px}
#status button:active,#status button[aria-pressed=true],#status #tune[aria-expanded=true]{background:#20354F;color:white}
#status #tune.adjusted{color:#8ad9ff}
#status #protect{border-radius:16px;padding:0 12px;background:#1b3651;white-space:nowrap}
#status #protect.active{background:#d9efff;color:#103c5c}
@media(max-width:525px){
 #stage.reviewing:not(.marking)+#status{flex-wrap:wrap;justify-content:space-between;gap:2px}
 #stage.reviewing:not(.marking)+#status #hint{order:-1;flex-basis:100%}
}
#tone{display:flex;align-items:center;gap:10px;min-height:48px;font-size:13px;color:#cedbf0;padding:0 6px}
#tone input{flex:1;min-width:24px;height:44px;margin:0;accent-color:#9AD6FF;touch-action:none}
#tone button{background:transparent;color:#aec9ff;font-size:14px;flex:none;font-weight:500;min-width:44px}
#tone button:disabled{opacity:.6}
@media(max-width:374px){#status{padding-inline:10px;gap:2px}#hint{font-size:12px}#status #tune span{display:none}}
#zoom{font-variant-numeric:tabular-nums}
footer{padding:0 16px 10px;margin:auto;width:100%;max-width:700px}
.row{display:flex;gap:8px;margin-top:10px;justify-content:center}
footer button{font:600 15px -apple-system,sans-serif;flex:1;background:#1A2B40;color:#DAECFF;border:0;border-radius:18px;min-height:46px;padding:0 4px}
#styles{background:#17283D;border-radius:20px;padding:4px;gap:1px;margin-top:0}
#styles button{font-size:14px;font-weight:500;color:#cedbf0;background:transparent;border-radius:16px;min-height:44px;padding:0}
footer button:active{opacity:.7}#styles button.selected{background:#DDF1FF;color:#103C5C;font-weight:700}
footer button.primary{background:#A4DAFF;color:#103C5C;font-size:16px;min-height:54px;flex:1.85}
#next{flex:1.48;background:#224160;color:#C4EAFF}
.continuous #save{flex:1.56}
.continuous button{padding-inline:2px}
@media(max-width:415px){.continuous svg{display:none}}
@media(max-width:350px){footer{padding:0 12px 6px}footer button{font-size:14px}footer button.primary{font-size:15px}}
@media(prefers-reduced-motion:no-preference){#styles button{transition:background .18s,color .18s}}
[hidden]{display:none!important}
</style></head><body>
<div id="stage"><div id="crop"></div><canvas id="target" aria-label="点选要扫描的纸张" hidden></canvas><canvas id="preview" hidden></canvas><div id="marks" hidden aria-hidden="true"></div></div>
<div id="status">
 <button id="zoom" aria-label="放大预览" hidden>1×</button>
 <div id="hint" role="status">正在识别纸张边缘…</div>
 <button id="protect" aria-controls="markTools" hidden>保护签名</button>
 <button id="tune" aria-label="调节笔迹深浅" aria-controls="tone" aria-expanded="false" hidden>
  <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M1 6h4m5 0h9M1 14h9m5 0h4"/><circle cx="7.5" cy="6" r="2.4"/><circle cx="12.5" cy="14" r="2.4"/></svg><span>笔迹</span>
 </button>
 <button id="compare" hidden aria-pressed="false" aria-label="按住对比原色">按住对比</button>
</div>
<footer>
 <div id="markTools" hidden>
   <p>框内保留原色和笔迹，跳过文字识别</p>
   <div class="row"><button id="discardMarks">取消</button><button id="undoMark">撤销</button><button class="primary" id="finishMarks">完成</button></div>
 </div>
 <div id="adjust" hidden>
   <div class="row"><button id="detect">自动定位</button><button id="pick" aria-pressed="false">点选纸张</button><button id="whole">保留全图</button></div>
   <div class="row"><button id="cancelCrop" hidden>取消裁边</button><button id="apply" class="primary" disabled>校正并预览</button></div>
 </div>
 <div id="review" hidden>
   <div id="tone" hidden><span>淡</span><input type="range" id="strength" aria-label="笔迹深浅" min="-100" max="100" step="5" value="0"><span>深</span><button id="reset" aria-label="还原笔迹深浅">还原</button></div>
   <div class="row" id="styles" role="group" aria-label="滤镜"><button>原色</button><button>增强</button><button>黑白</button><button>去阴影</button><button>浅字</button></div>
   <div class="row" id="tools">
     <button id="back"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 1v13a1 1 0 0 0 1 1h13M1 5h13a1 1 0 0 1 1 1v13"/></svg>裁边</button>
     <button id="rotate" aria-label="顺时针旋转 90 度"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M17 2v5h-5m5 0a7 7 0 1 0 0 6"/></svg>旋转</button>
     <button id="next" hidden aria-label="加入本页并拍下一页">加入并续拍</button><button class="primary" id="save">加入文档</button>
   </div>
 </div>
</footer>
<script>${scanic.script}</script>
<script>${require('./vendor/corner-net.json').script}</script>
<script>
${require('./paper')}
const el=id=>document.getElementById(id);
const post=(type,data,adjustments,another)=>window.ReactNativeWebView.postMessage(JSON.stringify({type,data,adjustments,another}));
const image=new Image(), preview=el('preview');
const scene={};
let editor,automatic,extracted,appliedCorners,autoCrop=false,comparing=false,rotation=0,filter=3;
let cropRisk=false;
const marks=el('marks'),protect=el('protect');
const remapProtection=${require('./protection').toString()};
let protectedBoxes=[],draftBoxes,drag,suggestions=[];
window.hasProtection=()=>!!(protectedBoxes.length||draftBoxes?.length||drag);
const strength=el('strength'),tone=el('tone'),tune=el('tune');
const amounts=[0,0,0,0,0];
let cached,paint;
function note(text){el('hint').textContent=text}
function fullImage(){
 const x=image.width-1, y=image.height-1;
 return {topLeft:{x:0,y:0},topRight:{x,y:0},bottomRight:{x,y},bottomLeft:{x:0,y}};
}
async function locate(focus){
 try{
  if(focus){
   // A tap on printed ink can miss the local colour region. Keep the
   // displayed pair stable even if the touch lands a few pixels away.
   const hits=scene.choices?.filter(c=>containsPoint(c,focus[0]*image.width,focus[1]*image.height));
   if(hits?.length===1&&scene.choices.length===2)return hits[0];
   if(hits?.length>1)return null;
   return (await pickPaper(image,focus))||hits?.[0];
  }
  if(automatic)return automatic;
  automatic=await findPaper(image,scene);
  if(automatic&&!touchesFrame(automatic,image))insetPaper(automatic);
  scene.cropRisk=!!automatic&&protectPaper(image,automatic);
  return automatic;
 }catch{return null}
}
window.loadPhoto=async function(base64,button,previous,continuous,focus){
 try{
  protectedBoxes=previous?.protectedBoxes||[];
  suggestions=previous?.suggestions||[];
  if(button)el('save').textContent=button;
  if(continuous){
   el('next').hidden=false;
   el('next').parentNode.classList.add('continuous');
  }
  image.src='data:image/jpeg;base64,'+base64;
  await image.decode();
  automatic=null;
  scene.choices=null;
  const found=await locate(focus);
  appliedCorners=previous?.corners;
  autoCrop=!!previous?.autoCrop;
  // Older automatic crops have no safety verdict. Keep them unverified.
  cropRisk=autoCrop?previous.cropRisk:false;
  if(previous){
   filter=previous.filter;rotation=previous.rotation;
   if(filter>=2&&Number.isFinite(previous.strength))amounts[filter]=previous.strength;
  }
  el('adjust').hidden=false;
  editor=scanic.createCornerEditor({
   image,container:el('crop'),corners:(!focus&&previous?previous.corners:found)||fullImage(),
   toolbar:{enabled:false},nudges:{enabled:false},magnifier:{enabled:true,zoom:2.1,size:100},
   theme:{accent:'#88CEFF',edgeColor:'#8AD1FF',mask:'rgba(1,11,25,0.55)',handleSize:19,handleHit:46,handleRingColor:'#fff'}
  });
  el('apply').disabled=false;
  note(found?'已定位纸张 · 拖动四角微调':focus?'未找到所选纸张，请重新点选或拖动四角':'未找到纸边，请点选纸张或拖动四角');
  if(scene.choices&&!previous&&!focus)picking(true);
  post('loaded',!!found);
  if(found||(!focus&&previous))await el('apply').onclick();
 }catch{post('failed')}
};
const target=el('target'),pick=el('pick');
function picking(on){
 if(on){
  const scale=Math.min(1,1200/Math.max(image.width,image.height));
  target.width=Math.round(image.width*scale);
  target.height=Math.round(image.height*scale);
  const g=target.getContext('2d');
  g.drawImage(image,0,0,target.width,target.height);
  g.strokeStyle='#36B9FF';g.fillStyle='rgba(71,187,255,.12)';
  g.lineWidth=Math.max(2,target.width/170);
  for(const c of scene.choices||[]){
   g.beginPath();
   for(const {x,y} of Object.values(c))g.lineTo(x*scale,y*scale);
   g.closePath();g.fill();g.stroke();
  }
 }
 target.hidden=!on;
 el('crop').style.visibility=on?'hidden':'';
 el('apply').disabled=on;
 pick.setAttribute('aria-pressed',String(on));
 pick.textContent=on?'取消点选':'点选纸张';
 note(on?scene.choices?'有多张纸，轻点要扫描的那张':'轻点要扫描的纸张内部，尽量避开字迹':'拖动四角调整纸张范围');
}
pick.onclick=()=>picking(target.hidden);
async function retarget(focus){
 picking(false);
 el('adjust').inert=el('crop').inert=true;
 note('正在定位纸张…');
 const found=await locate(focus);
 el('adjust').inert=el('crop').inert=false;
 if(!focus&&scene.choices)return picking(true);
 if(!found||!editor.setCorners(found))return note('未找到纸边，已保留原框，请重新点选或拖动四角');
 if(focus)automatic=null;
 note(focus?'已选中纸张 · 拖动四角微调':'已恢复自动定位');
}
target.onpointerup=e=>{
 if(!e.isPrimary||e.button!==0)return;
 // The image element itself fits the photo, excluding the letterbox.
 const r=target.getBoundingClientRect();
 const u=(e.clientX-r.left)/r.width,v=(e.clientY-r.top)/r.height;
 if(u>=0&&u<=1&&v>=0&&v<=1)retarget([u,v]);
};
el('detect').onclick=()=>retarget();
el('whole').onclick=()=>{picking(false);editor.setCorners(fullImage());note('已选择整张照片')};

function enhance(ctx,mode){
 const {width:w,height:h}=ctx.canvas;
 const frame=ctx.getImageData(0,0,w,h), p=frame.data;
 if(mode>=2){
  // Keep a compact contrast map only while adjusting. On export recompute
  // from the untouched scan so reopening a page reproduces the same image.
  if(!tone.hidden)cached={frame,levels:new Uint16Array(w*h)};
  documentInk(frame,mode===2,mode===4,amounts[mode],cached?.levels);
  ctx.putImageData(frame,0,0);
  return;
 }
 const light=document.createElement('canvas');
 light.width=Math.max(2,Math.round(w/48));light.height=Math.max(2,Math.round(h/48));
 const small=light.getContext('2d');
 small.imageSmoothingQuality='high';
 small.drawImage(ctx.canvas,0,0,light.width,light.height);
 ctx.drawImage(light,0,0,w,h);
 const bg=ctx.getImageData(0,0,w,h).data;
 for(let i=0;i<p.length;i+=4){
  const white=Math.max(125,(bg[i]+2*bg[i+1]+bg[i+2])/4);
  const k=1.17*Math.min(1.42,252/white);
  p[i]=p[i]*k-33; p[i+1]=p[i+1]*k-33; p[i+2]=p[i+2]*k-33;
 }
 ctx.putImageData(frame,0,0);
}
// Restore the untouched ink from the same rotated source. Blue guides are DOM-only.
function restoreInk(ctx){
 if(!protectedBoxes.length)return;
 const {width:w,height:h}=preview;
 ctx.save();ctx.beginPath();
 for(const [l,t,r,b] of protectedBoxes){
  const x=Math.floor(l*w),y=Math.floor(t*h);
  ctx.rect(x,y,Math.ceil(r*w)-x,Math.ceil(b*h)-y);
 }
 ctx.clip();
 ctx.translate(w/2,h/2);ctx.rotate(Math.PI*rotation/2);
 ctx.drawImage(extracted,-extracted.width/2,-extracted.height/2);ctx.restore();
}
function render(compare=false){
 cancelAnimationFrame(paint);cached=null;
 comparing=compare;
 const ctx=drawPaper(extracted,preview,rotation);
 if(filter&&!compare&&!draftBoxes){enhance(ctx,filter);restoreInk(ctx)}
 Array.from(el('styles').children).forEach((b,i)=>{
  b.classList.toggle('selected',i===filter);
  b.setAttribute('aria-pressed',String(i===filter));
 });
 showStatus();
 showMarks();
}
function showStatus(){
 const n=amounts[filter]||0;
 strength.value=n;
 el('reset').disabled=!n;
 const value=n?(n>0?'加深 +':'减淡 ')+n:'默认深浅';
 strength.setAttribute('aria-valuetext',value);
 tune.hidden=filter<2;
 tune.classList.toggle('adjusted',!!n);
 tune.querySelector('span').textContent=n&&tone.hidden?(n>0?'+':'')+n:'笔迹';
 tune.setAttribute('aria-label','调节笔迹深浅，'+value);
 tune.setAttribute('aria-expanded',String(!tone.hidden));
 el('compare').hidden=!filter;
 el('compare').setAttribute('aria-pressed',String(comparing));
 const result=extracted===image?'全图':autoCrop&&touchesFrame(appliedCorners,image)?'按可见纸边裁切':'已校正';
 note(comparing?'原色对照':!tone.hidden?value:cropRisk?'已调整裁框，请检查边缘文字':result+' · '+preview.width+' × '+preview.height);
}
tune.onclick=()=>{
 tone.hidden=!tone.hidden;
 render();magnify(zoom,dx,dy);
};
strength.oninput=()=>{
 amounts[filter]=Number(strength.value);
 showStatus();
 cancelAnimationFrame(paint);
 paint=requestAnimationFrame(()=>{
  if(comparing||!cached)return;
  const {frame,levels}=cached,p=frame.data;
  const draw=inkTone(filter===2,filter===4,amounts[filter]);
  for(let i=0;i<levels.length;i++)if(levels[i]){
   const k=i*4;
   p[k]=p[k+1]=p[k+2]=draw(levels[i]/65535);
  }
  const ctx=preview.getContext('2d');
  ctx.putImageData(frame,0,0);restoreInk(ctx);
 });
};
el('reset').onclick=()=>{amounts[filter]=0;render()};
// Magnification affects only the view. Image processing and export use the full canvas.
const pointers=new Map();
let zoom=1,dx=0,dy=0,tap;
function magnify(z,x=0,y=0){
 const {clientWidth:w,clientHeight:h}=preview;
 const fit=Math.min(w/preview.width,h/preview.height);
 zoom=Math.max(1,Math.min(5,z));
 const clamp=(offset,extent)=>Math.max(-extent,Math.min(extent,offset));
 dx=clamp(x,Math.max(0,(preview.width*fit*zoom-w)/2));
 dy=clamp(y,Math.max(0,(preview.height*fit*zoom-h)/2));
 preview.style.transform='translate('+dx+'px,'+dy+'px) scale('+zoom+')';
 const width=preview.width*fit*zoom,height=preview.height*fit*zoom;
 Object.assign(marks.style,{width:width+'px',height:height+'px',left:((w-width)/2+dx)+'px',top:((h-height)/2+dy)+'px'});
 el('zoom').textContent=Number(zoom.toFixed(1))+'×';
 el('zoom').setAttribute('aria-label',zoom>1?'还原预览':'放大预览');
}
el('zoom').onclick=()=>magnify(zoom>1?1:2.5);
new ResizeObserver(()=>{if(!preview.hidden)magnify(zoom,dx,dy)}).observe(preview);
function drawMark(node,[l,t,r,b]){
 Object.assign(node.style,{left:l*100+'%',top:t*100+'%',width:(r-l)*100+'%',height:(b-t)*100+'%'});
}
function showMarks(){
 const boxes=draftBoxes||protectedBoxes;
 marks.hidden=comparing||(!draftBoxes&&!boxes.length);
 marks.replaceChildren();
 for(const box of boxes){
  const node=document.createElement('span');
  if(draftBoxes&&suggestions.includes(box))node.style.borderStyle='dashed';
  drawMark(node,box);marks.append(node);
 }
 protect.textContent='保护签名'+(boxes.length?' '+boxes.length:'');
 protect.classList.toggle('active',!!boxes.length);
 el('undoMark').disabled=!boxes.length;
 if(draftBoxes?.some(b=>suggestions.includes(b)))note('虚线是建议范围，轻点移除，也可拖动补框');
 else if(draftBoxes)note(boxes.length?'已框选 '+boxes.length+' 处，可继续拖动框选':'拖动框选签名、印章等，可选多处');
}
function markMode(on){
 drag=null;tap=null;pointers.clear();
 draftBoxes=on?[...protectedBoxes,...suggestions]:null;
 if(!on)suggestions=[];
 el('stage').classList.toggle('marking',on);
 el('markTools').hidden=!on;el('review').hidden=on;
 tone.hidden=true;
 render();magnify(zoom,dx,dy);
}
protect.onclick=()=>markMode(true);
el('discardMarks').onclick=()=>markMode(false);
el('undoMark').onclick=()=>{drag=null;draftBoxes.pop();showMarks()};
el('finishMarks').onclick=()=>{protectedBoxes=draftBoxes;markMode(false)};
function markPoint(e){
 const rect=marks.getBoundingClientRect(),clamp=n=>Math.max(0,Math.min(1,n));
 return [clamp((e.clientX-rect.left)/rect.width),clamp((e.clientY-rect.top)/rect.height)];
}
marks.onpointerdown=e=>{
 if(!e.isPrimary||e.button!==0)return;
 marks.setPointerCapture(e.pointerId);
 drag={start:markPoint(e),node:document.createElement('span')};
 marks.append(drag.node);
};
marks.onpointermove=marks.onpointerup=e=>{
 if(!drag||!e.isPrimary)return;
 const [a,b]=drag.start,[x,y]=markPoint(e);
 const box=[Math.min(x,a),Math.min(y,b),Math.max(x,a),Math.max(y,b)];
 drawMark(drag.node,box);
 if(e.type==='pointerup'){
  const valid=Math.abs(a-x)*marks.clientWidth>=8&&Math.abs(b-y)*marks.clientHeight>=8;
  const drop=!valid&&draftBoxes.findIndex(q=>suggestions.includes(q)&&a>=q[0]&&a<=q[2]&&b>=q[1]&&b<=q[3]);
  if(valid)draftBoxes.push(box);
  else if(drop>=0)draftBoxes.splice(drop,1);
  drag=null;showMarks();
  if(!valid&&drop<0)note('选区太小，请拖动框住完整笔迹');
 }
};
marks.onpointercancel=marks.onlostpointercapture=()=>{if(drag){drag=null;showMarks()}};
function position(e){
 const r=el('stage').getBoundingClientRect();
 return {x:e.clientX-r.left-r.width/2,y:e.clientY-r.top-r.height/2};
}
preview.onpointerdown=e=>{
 if(pointers.size>=2)return;
 preview.setPointerCapture(e.pointerId);
 const p=position(e);
 if(!pointers.size && tap && e.timeStamp-tap.t<310 && Math.hypot(p.x-tap.x,p.y-tap.y)<24){
  magnify(zoom>1?1:2.5,-p.x*1.5,-p.y*1.5);
  tap=null;
 }else tap=pointers.size?null:{...p,t:e.timeStamp};
 pointers.set(e.pointerId,p);
};
preview.onpointermove=e=>{
 const a=pointers.get(e.pointerId);
 if(!a)return;
 const b=position(e);
 if(tap&&Math.hypot(b.x-tap.x,b.y-tap.y)>8)tap=null;
 pointers.set(e.pointerId,b);
 if(pointers.size===1)return magnify(zoom,dx+b.x-a.x,dy+b.y-a.y);
 const origin=Array.from(pointers.values()).find(p=>p!==b);
 const distance=p=>Math.hypot(p.x-origin.x,p.y-origin.y);
 const z=Math.max(1,Math.min(5,zoom*distance(b)/Math.max(1,distance(a))));
 magnify(z,origin.x+(dx-origin.x)*z/zoom,origin.y+(dy-origin.y)*z/zoom);
};
preview.onpointerup=preview.onpointercancel=preview.onlostpointercapture=e=>pointers.delete(e.pointerId);
function reviewing(on){
 if(!on){tone.hidden=tune.hidden=el('compare').hidden=true;cached=null;cancelAnimationFrame(paint)}
 el('stage').classList.toggle('reviewing',on);
 el('zoom').hidden=protect.hidden=!on;
 if(!on)marks.hidden=true;
 el('adjust').hidden=el('crop').hidden=on;
 el('review').hidden=preview.hidden=!on;
 if(on)magnify(1);
}
el('apply').onclick=async()=>{
 if(!editor||el('apply').disabled)return;
 el('adjust').inert=el('crop').inert=true;
 el('apply').disabled=true;
 note('正在校正纸张…');
 try{
  // The editor keeps only x/y. Restore projected edges for an untouched
  // automatic selection or reopened scan, never after a manual adjustment.
  const selected=editor.getCorners();
  const corners=[appliedCorners,automatic].find(c=>c&&Object.keys(selected).every(k=>
   selected[k].x===c[k].x&&selected[k].y===c[k].y))||selected;
  const reselect=protectedBoxes.length&&appliedCorners&&corners!==appliedCorners;
  let moved;
  if(reselect){
   try{moved=remapProtection(protectedBoxes,appliedCorners,corners,rotation)}
   catch{
    note('裁边超出保护区或纸面弯曲，请扩大裁框，或返回重新框选');
    return;
   }
  }
  extracted=await cropPaper(image,corners);
  if(corners!==appliedCorners){
   autoCrop=corners===automatic;
   cropRisk=autoCrop&&!!scene.cropRisk;
  }
  appliedCorners=corners;
  if(reselect){
   protectedBoxes=moved;
   reviewing(true);markMode(true);
   note('保护框已随裁边移动，请核对后完成');
  }
  else{render();reviewing(true)}
 }catch{note('无法校正，请调整四角或选择保留全图')}
 finally{el('adjust').inert=el('crop').inert=false;el('apply').disabled=false}
};
el('back').onclick=()=>{
 el('apply').textContent='校正并预览';
 el('cancelCrop').hidden=false;
 reviewing(false);note('拖动四角调整纸张范围');
};
el('cancelCrop').onclick=()=>{
 picking(false);
 editor.setCorners(appliedCorners);
 render();reviewing(true);
};
Array.from(el('styles').children).forEach((b,i)=>b.onclick=()=>{
 if(i===filter)return;
 if(i<2)tone.hidden=true;
 filter=i;render();magnify(zoom,dx,dy);
});
const compare=el('compare');
compare.onpointerdown=e=>{
 compare.setPointerCapture(e.pointerId);
 render(true);
};
compare.onkeydown=e=>{if(!e.repeat&&(e.key===' '||e.key==='Enter'))render(true)};
compare.onkeyup=compare.onblur=compare.onpointerup=compare.onpointercancel=compare.onlostpointercapture=()=>{
 if(comparing)render();
};
el('rotate').onclick=()=>{
 rotation=(rotation+1)%4;
 protectedBoxes=protectedBoxes.map(([l,t,r,b])=>[1-b,l,1-t,r]);
 render();magnify(1);
};
function save(another){
 try{
  if(el('save').disabled||draftBoxes)return;
  if(comparing||cached){tone.hidden=true;render()}
  const jpeg=preview.toDataURL('image/jpeg',.92).split(',')[1];
  if(!jpeg)throw Error();
  el('next').disabled=el('save').disabled=true;
  const adjustments={filter,rotation,corners:appliedCorners,autoCrop,cropRisk,
   fullFrame:extracted===image,sourceSize:[image.width,image.height]};
  if(protectedBoxes.length)adjustments.protectedBoxes=protectedBoxes;
  if(amounts[filter])adjustments.strength=amounts[filter];
  post('page',jpeg,adjustments,another);
 }catch{el('next').disabled=el('save').disabled=false;note('图像处理失败，请尝试重新裁边')}
}
el('save').onclick=()=>save(false);
el('next').onclick=()=>save(true);
if(window.ReactNativeWebView)post('ready');
</script></body></html>`;
