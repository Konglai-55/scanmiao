/* global __dirname */
/* Build in a scratch directory with esearch-ocr@8.5.2, onnxruntime-web@1.22.0,
 * numpy and onnx==1.17.0. Extract ppocr_v6_small.zip and ppocr_v6_medium.zip
 * from https://github.com/xushengfeng/eSearch-OCR/releases/tag/4.0.0 into
 * v6_small/ and v6_medium/. Save jieba/dict.txt as jieba-dict.txt from
 * fxsjy/jieba at 67fa2e36e72f69d9134b8a1037b83fbb070b9775.
 * In ../language/sources place jieba extra_dict/dict.txt.big, analyse/idf.txt
 * (both flattened) and THUOCL/THUOCL_*.txt from the revisions in OCR-LICENSES.
 * Save ModelScope iic/cv_convnextTiny_ocr-recognition-handwritten_damo
 * model.onnx and vocab.txt in hand/ (hashes in OCR-LICENSES.txt).
 * Save pp_doclayout_s.onnx in the OCR directory. Source and hash in OCR-LICENSES.txt.
 * Run prepare-context.py in ../language/model containing the HFL checkpoint.
 * Run prepare-ocr.py then this script from the OCR scratch directory.
 * For the isolated P3 preview, run prepare-ocr.py --p3 DIR then this builder
 * with --p3 DIR and run build-desktop.cjs --p3. No medium weights are needed.
 * P4 uses the same prepared weights. Pass --p4 to both JS builders.
 * All of these are build tools. The WebView loads a single local HTML file.
 */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const read = file => fs.readFileSync(file, 'utf8');
const p4=process.argv[2]==='--p4';
if(process.argv.length>2&&(!['--p3','--p4'].includes(process.argv[2])||!process.argv[3]))throw Error('Usage: build-ocr.cjs [--p3|--p4 DIR]');
const p3=process.argv[3] ? path.resolve(process.argv[3]) : null;
const target=p3?path.resolve(__dirname,p4?'../../P4-双模型/vendor':'../../P3-双模型/vendor'):__dirname;
const dist = 'node_modules/onnxruntime-web/dist/';
const packed = file => zlib.gzipSync(fs.readFileSync(file)).toString('base64');
const notices = read(path.join(__dirname, 'OCR-LICENSES.txt')).replaceAll('-->', '-- >');
if(!p3&&read('v6_small/dic.txt')!==read('v6_medium/dic.txt'))throw Error('Models need the same character dictionary');
const vocabulary = require('./build-lexicon.cjs')('../language/sources');
// Bundle ORT's Emscripten factory statically for the offline worker. WebKit
// file origins cannot import a second blob module from a worker. ORT 1.22
// still resolves a filename even when handed the complete WASM binary.
const runtime=read(dist+'ort.wasm.min.js');
const wasmFactory=read(dist+'ort-wasm-simd-threaded.mjs');
const workerRuntime=runtime.replace(/import\(\/\*webpackIgnore:true\*\/\w+\)/,
 'Promise.resolve({default:m=>ortWasmThreaded({...m,locateFile:n=>n})})');
if(workerRuntime===runtime||!wasmFactory.includes('export default ortWasmThreaded;'))throw Error('Check the ORT worker entry point');
const workerBundle=workerRuntime+'\n'+wasmFactory.split('export default ortWasmThreaded;')[0].replaceAll('import.meta.url','self.location.href');

const html = String.raw`<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; connect-src blob:; worker-src blob:; script-src blob: 'unsafe-inline' 'wasm-unsafe-eval'">
<!-- ${notices} -->${p4?'\n<!-- '+read(path.join(__dirname,'CMU-LICENSE.txt')).replaceAll('-->', '-- >')+' -->\n<script id="english" type="application/octet-stream">'+packed(path.join(__dirname,'cmu-english.txt'))+'</script>':''}
<script>${runtime}</script>
<script>${read('node_modules/esearch-ocr/dist/esearch-ocr.umd.cjs')}</script>
<script id="wasm" type="application/octet-stream">${packed(dist+'ort-wasm-simd-threaded.wasm')}</script>
<script id="det" type="application/octet-stream">${packed(path.join(p3||'channels','ppocr6_small_det.onnx'))}</script>
${p3?'<script id="rec" type="application/octet-stream">'+packed(path.join(p3,'ppocr6_small_rec.onnx'))+'</script>':String.raw`<script id="rec" type="application/octet-stream">${packed('channels/ppocr6_medium_rec.onnx')}</script>
<script id="quick" type="application/octet-stream">${packed('channels/ppocr6_small_rec.onnx')}</script>`}
<script id="hand" type="application/octet-stream">${packed(path.join(p3||'channels','hand.onnx'))}</script>
<script id="layout" type="application/octet-stream">${packed('pp_doclayout_s.onnx')}</script>
<script id="lm" type="application/octet-stream">${packed('../language/model/generator.onnx')}</script>
<script id="tokens" type="application/octet-stream">${packed('../language/model/vocab.txt')}</script>
<script id="words" type="application/octet-stream">${zlib.gzipSync(vocabulary).toString('base64')}</script>
<script>
const send=(type,data,extra)=>{
 const message={type,data,...extra};
 if(window.ReactNativeWebView)window.ReactNativeWebView.postMessage(JSON.stringify(message));
 else if(parent!==window)parent.postMessage(message,location.origin);
};
const makeCanvas=(width,height)=>Object.assign(document.createElement('canvas'),{width,height});
async function unpack(id){
 const node=document.getElementById(id), str=atob(node.textContent);
 node.remove();
 const bytes=new Uint8Array(str.length);
 for(let i=0;i<bytes.length;i++)bytes[i]=str.charCodeAt(i);
 return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

let engine,recognizer,words,quick,hand;${p4?'\nconst rawVotes=new WeakMap();let english;':''}
const sessionOptions={executionProviders:['wasm'],enableCpuMemArena:false};
// WKWebView cannot depend on shared WASM memory. Keep just one independent
// reader for the next lines. Only normalized line tensors cross this boundary.
function lineWorker(){
 let reader,queue=Promise.resolve();
 // Keep FIFO even if two requests arrive during model initialization.
 self.onmessage=({data})=>{
  queue=queue.then(async()=>{
   if(data.weights){
    Object.assign(ort.env.wasm,{wasmBinary:data.binary,wasmPaths:{mjs:self.location.href},numThreads:1,proxy:false});
    reader=await ort.InferenceSession.create(data.weights,data.options);
    return;
   }
   const input=new ort.Tensor('float32',data.pixels,data.dims);
   const {ids,scores}=await reader.run({[reader.inputNames[0]]:input}).finally(()=>input.dispose());
   self.postMessage({ids:ids.data,scores:scores.data,dims:ids.dims});
   ids.dispose();scores.dispose();
  }).catch(()=>self.postMessage('failed'));
 };
}
let helper,launchReader;
function parallelReader(weights,binary){
 const jobs=[];
 let worker,url,timer;
 const stop=()=>{
  clearTimeout(timer);
  worker?.terminate();
  helper=null;
  for(const job of jobs.splice(0))job.reject();
 };
 try{
  const script=new Blob([${JSON.stringify(workerBundle)},'\n(',lineWorker.toString(),')();'],{type:'text/javascript'});
  url=URL.createObjectURL(script);
  worker=new Worker(url);
  worker.onerror=worker.onmessageerror=stop;
  worker.onmessage=({data})=>{
   if(data==='failed'||!jobs.length)return stop();
   try{
    const ids=new ort.Tensor('int64',data.ids,data.dims),scores=new ort.Tensor('float32',data.scores,data.dims);
    clearTimeout(timer);
    jobs.shift().resolve({ids,scores});
    if(jobs.length)timer=setTimeout(stop,15000);
   }catch{stop()}
  };
  worker.postMessage({weights,binary,options:sessionOptions},[weights,binary]);
  helper={inputNames:['line'],run:({line})=>new Promise((resolve,reject)=>{
   if(!jobs.length)timer=setTimeout(stop,15000);
   jobs.push({resolve,reject});
   try{worker.postMessage({pixels:line.data,dims:line.dims},[line.data.buffer])}catch{stop()}
  })};
 }catch{stop()}finally{if(url)URL.revokeObjectURL(url)}
}
// eSearch creates a full-size temporary source for each line it crops.
// Reuse that backing store to bound canvas memory on iOS.
const scratch=makeCanvas(1,1);
function canvas(w,h){
 if(w===scratch.width && h===scratch.height)return scratch;
 return makeCanvas(w,h);
}
async function init(){
 const binary=await unpack('wasm');
 const wasm=new Blob([binary],{type:'application/wasm'});
 const mjs=new Blob([${JSON.stringify(wasmFactory)}],{type:'text/javascript'});
 const paths={wasm:URL.createObjectURL(wasm),mjs:URL.createObjectURL(mjs)};
 ort.env.wasm.wasmPaths=paths;
 ort.env.wasm.numThreads=1;
 ort.env.wasm.proxy=false;
 const ocr=window['esearch-ocr'];
 ocr.setOCREnv({canvas});

 engine=await ocr.initDet({ort,ortOption:sessionOptions,input:await unpack('det'),ratio:.68});
 const weights=await unpack('rec');
 recognizer=await ort.InferenceSession.create(weights,sessionOptions);${p4?"\n english=new TextDecoder().decode(await unpack('english'));":''}
 words=(${require('./context.cjs').toString()})(await unpack('words'),ort,unpack,sessionOptions);
 URL.revokeObjectURL(paths.wasm);
 URL.revokeObjectURL(paths.mjs);
 if(typeof Worker==='function'&&(navigator.hardwareConcurrency||4)>=4){
  launchReader=()=>{launchReader=null;parallelReader(weights,binary)};
 }
 send('ready');
}

// PP-OCRv6 recognition expects a 48-pixel-high, planar BGR text strip.
const dictionary=${JSON.stringify(read(p3?'v6_small/dic.txt':'v6_medium/dic.txt'))}.trimEnd().split(/\r?\n/).concat(' ');
const handChars=['',...${JSON.stringify(read('hand/vocab.txt')).replaceAll('<','\\u003c')}.split(/\r?\n/)];

// ConvNextViT takes three overlapping RGB windows on one black-padded strip.
// On long lines, limit vertical padding to keep adjacent handwriting out.
async function readHand({img,box},height){
 if(!hand)hand=await ort.InferenceSession.create(await unpack('hand'),sessionOptions);
 const h=img.width>=10*img.height?Math.min(img.height,height):img.height;
 const w=Math.min(804,Math.floor(32*img.width/h));
 const src=makeCanvas(img.width,img.height),ctx=makeCanvas(804,32).getContext('2d');
 src.getContext('2d').putImageData(img,0,0);
 ctx.drawImage(src,0,Math.floor((img.height-h)/2),img.width,h,0,0,w,32);
 const rgb=ctx.getImageData(0,0,804,32).data;
 src.width=ctx.canvas.width=1;
 // A window starting beyond the line contains only padding. Its retained
 // timesteps are CTC blanks, so omit it from the batch.
 const tiles=Math.min(3,Math.ceil(w/252));
 const input=new Float32Array(tiles*3*32*300);
 for(let a=0;a<tiles;a++)for(let y=0;y<32;y++)for(let x=0;x<300;x++){
  const i=4*(804*y+252*a+x),j=300*(96*a+y)+x;
  input[j]=rgb[i]/255;input[j+9600]=rgb[i+1]/255;input[j+19200]=rgb[i+2]/255;
 }
 return decodeLine(hand,box,new ort.Tensor('float32',input,[tiles,3,32,300]),w);
}

async function recognize({img,box,upright},model=recognizer,stretch=1,separate=false){
 if(!upright && img.width<img.height)img=window['esearch-ocr'].rotateImg(img,-90);
 const w=Math.max(8,Math.min(2048,Math.floor(stretch*48*img.width/img.height)));
 const src=makeCanvas(img.width,img.height),ctx=makeCanvas(w,48).getContext('2d');
 src.getContext('2d').putImageData(img,0,0);
 // Bilinear sampling keeps thin strokes continuous when normalizing line height.
 ctx.imageSmoothingEnabled=true;
 ctx.drawImage(src,0,0,w,48);
 const pixels=ctx.getImageData(0,0,w,48).data, size=w*48;
 src.width=ctx.canvas.width=1;
 if(separate){
  // Slightly lighten the sides of strokes that touch after resizing.
  const copy=pixels.slice();
  for(let i=4;i<copy.length-4;i++){
   if((i&3)===3||i%(w*4)<4||i%(w*4)>=w*4-4)continue;
   pixels[i]+=.2*(Math.max(copy[i-4],copy[i+4])-copy[i]);
  }
 }
 const input=new Float32Array(3*size);
 for(let c=0;c<3;c++)for(let i=0;i<size;i++)input[c*size+i]=pixels[4*i+2-c]/127.5-1;
 return decodeLine(model,box,new ort.Tensor('float32',input,[1,3,48,w]));
}
async function decodeLine(model,box,tensor,handWidth){
 const letters=handWidth?handChars:dictionary;
 const {ids,scores}=await model.run({[model.inputNames[0]]:tensor}).finally(()=>tensor.dispose());
 // CTC drops blanks and adjacent repeated labels.
 let text='',sum=0,count=0;
 let prefix;
 const hints=[],centers=[],pool=[],stride=ids.dims[2];
 const confidence=${p4?'[],runners=[]':'handWidth&&!box?[]:undefined'};
 for(let i=0;i<ids.data.length;i+=stride){
  const id=Number(ids.data[i]);
  if(!id || (handWidth&&id===1) || ids.data[i]===ids.data[i-stride])continue;
  const char=letters[id-1] || '',score=scores.data[i];
  if(!text&&/^[1-9]$/.test(char)){
   prefix={score,alts:''};
   for(let k=1;k<stride&&scores.data[i+k]>=.08;k++){
    const alt=letters[Number(ids.data[i+k])-1];
    if(!alt||!/[①-⑨1-9]/.test(alt))continue;
    prefix.alts+=alt.normalize('NFKC');
    if(alt!==char&&alt.normalize('NFKC')===char&&scores.data[i+k]>=.3)prefix.circle=alt;
   }
  }
  // The handwriting model emits a token near the leading stroke every 4px.
  // Measure against the unpadded image, including the offset to the glyph centre.
  const position=handWidth?Math.min(.999,(4*i/stride+8)/handWidth):(i+stride/2)/ids.data.length;
${p4?String.raw`  if(!handWidth&&box&&score<.97&&/^[a-z]$/i.test(char)){
   for(let k=1;k<stride&&scores.data[i+k]>=.016;k++){
    const alt=letters[Number(ids.data[i+k])-1];
    if(alt&&/^[a-z]$/i.test(alt))runners.push({at:text.length,alt,p:scores.data[i+k]});
   }
  }
`:''}  if(score<.975 && stride>4 && /^[\u3400-\u9fff]$/.test(char)){
   const choices=[];
   for(let k=1;k<stride&&scores.data[i+k]>=.0075;k++){
    const alt=letters[Number(ids.data[i+k])-1];
    if(alt && /^[\u3400-\u9fff]$/.test(alt))choices.push([alt,scores.data[i+k]]);
   }
   if(choices.length)pool.push({at:text.length,score,position,choices});
  }
  if(score<.9&&char.length===1&&/^[\p{Letter}\p{Number}]$/u.test(char)){
   const han=/^[\u3400-\u9fff]$/.test(char);
   const choices=[],likely=[];
   for(let k=1;k<4;k++){
    const alt=letters[Number(ids.data[i+k])-1];
    const probability=scores.data[i+k];
    if(!alt||alt.length!==1||alt===char)continue;
    if(han&&score<.7&&probability>=.035&&/^[\u3400-\u9fff]$/.test(alt)){
     choices.push(alt);
     if(probability>=score*.15)likely.push(alt);
    }else if(probability>=.1&&(/^[*#%¥￥$+]$/.test(alt)||(!han&&/^[A-Za-z0-9]$/.test(alt)))){
     choices.push(alt);
    }
   }
   if(score<.7||choices.length)hints.push({score,char,at:text.length,position,choices,likely});
  }
  if(char){
   centers.push(position);
   confidence?.push(score);
  }
  text+=char;
  sum+=scores.data[i];
  count++;
 }
 ids.dispose();scores.dispose();
 const leading=text.length-text.trimStart().length;
 for(const hint of [...hints,...pool])hint.at-=leading;
 text=text.trim();
 // The recognizer's horizontal positions also track non-uniform handwriting.
 const stops=/[\u3400-\u9fff]/.test(text) ? Array.from(text).slice(1).map((_,i)=>
   Math.round(5000*(centers[leading+i]+centers[leading+i+1]))) : null;
 // Check a letter embedded in a numeric field or a standalone receipt mark,
 // even when the rest of the line is confident. Never change the decoded text.
 const review=hints.filter(h=>{
  const nearDigit=/\d/.test(text.charAt(h.at-1)+text.charAt(h.at+1));
  const symbol=text.length===1||text.includes('*');
  h.choices=h.choices.filter(c=>{
   if(/^[*#%¥￥$+]$/.test(c))return symbol;
   if(/\d/.test(c)&&!/\d/.test(h.char))return nearDigit;
   return h.score<.7;
  });
  h.check=h.choices.some(c=>/^[*#%¥￥$+\d]$/.test(c));
  return h.score<.7||h.check;
 });
 ${p4?'const result=':'return '}{box,text,mean:count?sum/count:0,hints:review,stops,pool,prefix,confidence:confidence?.slice(leading)};${p4?String.raw`
 if(box){
  const votes=rawVotes.get(box)||{};
  for(const r of runners)r.at-=leading;
  votes[handWidth?'ink':'small']=result;
  if(runners.length)result.runners=runners;
  rawVotes.set(box,votes);
 }
 return result;`:''}
}

// Tall crops alone are ambiguous (tables, vertical Chinese). Compare both
// directions on a few complete lines before changing the page coordinates.
async function readingTurn(boxes,input){
 // The detector already rotates some crops. Measure the original rectangles
 // and sample only masked pixels, including on manually protected documents.
 let across=0,down=0;
 const tall=[];
 for(const {box} of boxes){
  const [l,t,r,b]=bounds(box,input);
  const w=(r-l)*input.width,h=(b-t)*input.height;
  if(h>2.2*w){down+=h;tall.push({l,t,w,h,box})}
  else if(w>2*h)across+=w;
 }
 if(!tall.length||down<1.5*across)return 0;
 const sample=tall.sort((a,b)=>b.h-a.h).slice(0,3);
 const source=makeCanvas(input.width,input.height),ctx=source.getContext('2d');
 ctx.putImageData(input,0,0);
 for(const s of sample)s.img=ctx.getImageData(s.l*input.width,s.t*input.height,s.w,s.h);
 source.width=1;
 async function evidence(turn){
  let sum=0;
  for(const {img,box} of sample){
   const r=await recognize({img:window['esearch-ocr'].rotateImg(img,turn*90),box});
   if((r.text.match(/[a-zA-Z0-9\u3400-\u9fff]/g)||[]).length>=3)sum+=r.mean;
  }
  return sum/sample.length;
 }
 const left=await evidence(-1),right=await evidence(1);
 if(Math.max(left,right)<(sample.length===1 ? .93 : .78)||Math.abs(left-right)<.14)return 0;
 return left>right?-1:1;
}
function turnBox([l,t,r,b],turn){
 return turn===1?[1-b,l,1-t,r]:[t,1-r,b,1-l];
}
function turnLayer(ctx,turn){
 if(turn===1)ctx.transform(0,1,-1,0,ctx.canvas.width,0);
 if(turn===-1)ctx.transform(0,-1,1,0,0,ctx.canvas.height);
}

// Split only at a continuous gutter with substantial text on both sides.
// Scattered price fields and short table cells should stay in their rows.
function order(lines,width,height){
 if(lines.length>=16){
  const spans=lines.map(line=>{
   const xs=line.box.map(p=>p[0]/width);
   return [Math.min(...xs),Math.max(...xs)];
  });
  const substantial=column=>{
   const long=column.filter(i=>spans[i][1]-spans[i][0]>.17);
   if(long.length<8)return false;
   const ys=long.map(i=>lines[i].box[0][1]);
   return Math.max(...ys)-Math.min(...ys)>.4*height;
  };
  for(let step=46;step<=154;step++){
   const x=step/200;
   if(spans.some(([a,b])=>a+.009<x&&x<b-.009))continue;
   const left=[],right=[];
   spans.forEach(([a,b],i)=>((a+b)/2<x?left:right).push(i));
   if(substantial(left)&&substantial(right)){
    return [left,right].flatMap(indices=>order(indices.map(i=>lines[i]),width,height));
   }
  }
 }
 const groups=[],slopes=[];
 for(const line of lines){
  const ys=line.box.map(p=>p[1]),xs=line.box.map(p=>p[0]);
  line.y=(Math.min(...ys)+Math.max(...ys))/2;
  // A sloping line's bounding rectangle can be twice the actual pen height.
  line.height=(Math.abs(ys[3]-ys[0])+Math.abs(ys[2]-ys[1]))/2;
  line.left=Math.min(...xs);
  line.right=Math.max(...xs);
  // A tilted receipt can put distant cells half a character apart in Y.
  const dx=xs[1]-xs[0]+xs[2]-xs[3],dy=ys[1]-ys[0]+ys[2]-ys[3];
  if(dx>3*line.height && Math.abs(dy)<.15*dx)slopes.push(dy/dx);
 }
 // Only deskew grouping when several boxes agree. Retain the original crop coordinates.
 slopes.sort((a,b)=>a-b);
 const n=slopes.length,q=n>>2;
 const slope=n>=3 && slopes[n-1-q]-slopes[q]<.05?slopes[n>>1]:0;
 const rowY=line=>line.y-slope*(line.left+line.right)/2;
 const separate=(a,b)=>Math.min(a.right,b.right)-Math.max(a.left,b.left)<
    .15*Math.min(a.right-a.left,b.right-b.left);
 for(const line of lines.sort((a,b)=>rowY(a)-rowY(b))){
  const last=groups.at(-1);
  if(last && rowY(line)-rowY(last[0])<Math.min(line.height,last[0].height)*.43 &&
     last.every(other=>separate(line,other)))last.push(line);
  else groups.push([line]);
 }
 return groups.map(row=>row.sort((a,b)=>a.left-b.left));
}

// Upright, evenly spaced single Han glyphs with substantially wider column
// gaps are read top to bottom, beginning on the right. Leave mixed tables alone.
function verticalColumns(rows){
 if(rows.length<4||rows[0].length<2)return false;
 return rows.every((row,i)=>row.length===rows[0].length && row.every((g,j)=>{
  if(!/^[\u3400-\u9fff]$/.test(g.text))return false;
  if(!i)return true;
  const above=rows[i-1][j],dy=g.y-above.y;
  return dy>0 && dy<2.2*g.height && Math.abs(g.left-above.left)<.55*g.height &&
   (!j||g.left-row[j-1].left>1.4*dy);
 }));
}

// If a short caption is flanked vertically by a longer run of prose on
// its right, keep the caption together. Preserve genuine rows in tables.
function captions(rows,width,rejected,page){
 const prose=l=>(l.text.match(/[\u3400-\u9fff]/g)||[]).length>=10;
 for(let i=0;i<rows.length;i++){
  const start=rows[i].at(-1);
  if(start.left<width*.29||!prose(start))continue;
  const body=[],labels=[];
  let end=i;
  for(;end<rows.length;end++){
   const row=rows[end],right=row.at(-1);
   if(end>i&&row[0].y-rows[end-1][0].y>2*start.height)break;
   const aligned=Math.abs(right.left-start.left)<width*.045;
   const side=aligned?row.slice(0,-1):row;
   if(side.some(l=>l.right>start.left-width*.035||l.right-l.left>width*.26))break;
   if(aligned)body.push([right]);
   if(side.length)labels.push(side);
  }
  if(body.length<3||labels.length<2||body.filter(([l])=>prose(l)).length<2||
     labels.length>=body.length||labels.some(row=>!row.some(l=>/[\u3400-\u9fff]{2}/.test(l.text))))continue;
  if(labels[0][0].y<=start.y||labels.at(-1)[0].y>=body.at(-1)[0].y)continue;
  const caption=labels.map(row=>row.filter(l=>{
   if(!/^[a-zA-Z0-9]$/.test(l.text)||l.right-l.left>1.5*l.height)return true;
   rejected.push(bounds(l.box,page));
   return false;
  }));
  rows.splice(i,end-i,...caption,...body);
  i+=caption.length+body.length-1;
 }
 return rows;
}

const known=term=>words.get(term)!=null;
const hanCount=s=>(s.match(/[\u3400-\u9fff]/g)||[]).length;
function wordScore(text){
 let score=0;
 for(let i=1;i<text.length;i++){
  const tag=words.get(text.slice(i-1,i+1));
  if(tag!=null)score+=tag?2:1;
 }
 return score;
}
const protectedText=/“[^”]*”|《[^》]*》|「[^」]*」|『[^』]*』|‘[^’]*’|"[^"]*"|(?:姓名|收款人|开户名|经办人|负责人|联系人|甲方|乙方)[:：]\s*[^，,。；;\s]+|[零〇壹贰叁肆伍陆柒捌玖拾佰仟万亿圆元角分整]{2,}[元圆角分整]/g;
function preferHand(base,other){
 if(other.mean<Math.max(.9,base.mean))return false;
 // Different recognizers' confidence values are not calibrated to one another.
 // Require comparable coverage, unchanged numbers and support from real words.
 const fields=s=>(s.normalize('NFKC').match(/[+\-]?\d+(?:[.,:/-]\d+)*%?|[A-Za-z]+|[¥$￥|]|["“”《》「」『』‘’]/g)||[]).join('\n');
 if(fields(base.text)!==fields(other.text))return false;
 if((base.text.match(protectedText)||[]).join('\n')!==(other.text.match(protectedText)||[]).join('\n'))return false;
 const n=hanCount(base.text),delta=hanCount(other.text)-n;
 if(Math.abs(delta)>Math.max(1,n*.09))return false;
 const gain=wordScore(other.text)-wordScore(base.text);
 if(!(gain>0 || (gain===0 && delta>=0 && other.mean>=.96 && other.mean-base.mean>.04)))return false;
 for(let i=0;i<base.text.length;i++){
  if(base.text[i]===other.text[i])continue;
  const name=words.nameAt(base.text,i);
  if(name&&!other.text.includes(name))return false;
 }
 // The handwriting model often emits ASCII punctuation, even between Han
 // characters. Keep the primary reading's marks when their order is intact.
 const marks=/[，。,.、]/g,original=base.text.match(marks)||[];
 const count=(other.text.match(marks)||[]).length;
 if(count===original.length){
  let i=0;
  other.text=other.text.replace(marks,()=>original[i++]);
 }else if(!gain&&delta<=0)return false;
 return true;
}
function keepPeer(line,other){
 if(other.mean>=.8)line.peerText=other.text;
 if(line.prefix&&other.mean>=.75&&line.text.slice(1,3)===other.text.slice(1,3)){
  const circle=/^[①-⑨]/.test(other.text)?other.text[0]:other.prefix?.circle;
  const n=circle?.normalize('NFKC');
  if(n===line.text[0]||circle===other.text[0]&&other.mean>=.9&&line.prefix.score<.8&&line.prefix.alts.includes(n))
   line.prefix.circle=circle;
  if(circle&&line.prefix.circle===circle&&other.mean>=.95&&
     /^[①-⑨][\u3400-\u9fff]{4}[，、,.。]/.test(other.text))line.prefix.heading=other.text.slice(1,5);
 }
 if(other.mean<.85)return;
 // A tight line end can merge two glyphs. Keep the longer reading only
 // for a wide last slot whose final glyph is also in the first model's pool.
 const at=line.text.length-1,tail=other.text.slice(-2);
 if(at>=3&&other.mean>=.9&&line.stops?.length===at&&10000-line.stops.at(-1)>12500/(at+1)&&
    /^[\u3400-\u9fff]{4}$/.test(other.text.slice(-4))&&other.text.slice(-4,-2)===line.text.slice(-3,-1)&&
    line.pool.some(a=>a.at===at&&a.choices[0][0]===tail[1]&&a.choices[0][1]>=.04))line.tail=tail;
 // If both reads agree on the digit and its neighbours, retain the circle.
 if(/^[①-⑨][\u3400-\u9fff]{2}/.test(other.text)&&line.text[0]===other.text[0].normalize('NFKC')&&
    line.text.slice(1,3)===other.text.slice(1,3)){
  line.text=other.text[0]+line.text.slice(1);
  line.hints=line.hints.filter(p=>p.at!==0);
 }
 const normalize=s=>s.replace(/[，。,.、]/g,' ');
 const reading=normalize(other.text),src=normalize(line.text);
 // The first read may not even list the conjunction. Carry the independently
 // decoded word boundary to the context check without inventing a score.
 if(line.stops?.length===src.length-1)for(let at=2;at<src.length-2;at++){
  const ch=reading[at];
  if(ch===src[at]||!words.joins(src,at,ch)||
     reading.slice(at-2,at+3)!==src.slice(at-2,at)+ch+src.slice(at+1,at+3))continue;
  const p=line.pool.find(q=>q.at===at);
  if(p)p.join=ch;
  else (line.extra||=[]).push({at,score:1,choices:[],join:ch,position:(line.stops[at-1]+line.stops[at])/20000});
 }
 for(const a of line.pool){
  const i=a.at,left=src.slice(Math.max(0,i-2),i),right=src.slice(i+1,i+3);
  if(!left||!right)continue;
  for(const [ch,v] of a.choices){
   if(v<.025)continue;
   const near=left.at(-1)+ch+right[0],j=reading.indexOf(near);
   if(v>=.1&&j>=0&&Math.abs(i-j-1)<=2&&reading.lastIndexOf(near)===j)a.near=ch;
   const key=left+ch+right,pos=reading.indexOf(key);
   if(pos<0||reading.indexOf(key,pos+1)!==-1||other.hints.some(h=>h.at===pos+left.length))continue;
   a.peer=ch;
   break;
  }
 }
}
// Suggest only one unambiguous pair of model candidates. Never rewrite OCR text.
function suggestWords({text,hints,stops}){
 if(!stops?.length || !hints.some(h=>h.likely.length))return [];
 const options=new Map(hints.filter(h=>h.likely.length).map(h=>[h.at,h.likely]));
 const terms=[];
 for(let at=0;at<text.length-1;at++){
  if(!options.has(at)&&!options.has(at+1))continue;
  const char=text.slice(at,at+2);
  if(!/^[\u3400-\u9fff]{2}$/.test(char)||known(char)||
     (at>0&&known(text.slice(at-1,at+1)))||known(text.slice(at+1,at+3)))continue;
  const choices=[];
  for(const a of [char[0],...(options.get(at)||[])]){
   for(const b of [char[1],...(options.get(at+1)||[])])if(known(a+b))choices.push(a+b);
  }
  if(choices.length===1){
   const position=(stops[Array.from(text.slice(0,at)).length]??5000)/10000;
   terms.push({char,at,choices,position});
   at++;
  }
 }
 return terms;
}

// A second reading can recover a missing character that has no first-pass
// alternatives. Require two matching neighbours on both sides of the gap.
function compareReadings(line,other){
 const {text,stops,hints}=line;
 const terms=suggestWords(line);
 if(other.mean<.8||!stops)return terms;
 line.second=other.text;
 const add=(at,char,choice)=>{
  if(terms.some(p=>at<p.at+p.char.length&&p.at<at+char.length))return;
  const boundary=Array.from(text.slice(0,at)).length;
  const x=char.length===1?((stops[boundary-1]||0)+(stops[boundary]??10000))/2:stops[boundary];
  terms.push({char,at,choices:[choice],position:x/10000});
 };
 const test=other.text,han=/^[\u3400-\u9fff]+$/;
 for(let i=2;i<text.length-2;i++){
  const left=text.slice(i-2,i),pos=test.indexOf(left);
  if(pos<0||!han.test(left)||test.indexOf(left,pos+1)!==-1)continue;
  const at=pos+2,alt=test[at];
  if(!alt||!han.test(alt)||text[i]===alt||!han.test(text[i]))continue;
  const added=test.slice(at+1,at+3)===text.slice(i,i+2);
  const end=added?i:i+1,right=text.slice(end,end+2);
  if(right.length!==2||right!==test.slice(at+1,at+3)||!han.test(right))continue;
  if(other.hints.some(h=>h.at===at)||known(text.slice(i,i+2)))continue;
  if(!added&&known(text.slice(i-1,i+1)))continue;
  if(known(alt+right[0]))add(i,text.slice(i,end+1),alt+right[0]);
  else if(!added&&known(left[1]+alt))add(i-1,text.slice(i-1,i+1),left[1]+alt);
  else if(!added&&known(left)&&known(right)&&line.pool.some(p=>p.at===i&&p.choices.some(([ch,v])=>ch===alt&&v>=.08)))add(i,text[i],alt);
 }
 // A unique second-pass word still needs the same candidate in the first pass.
 for(const {char,choices} of suggestWords(other)){
  const at=text.indexOf(char);
  if(at<0||text.indexOf(char,at+1)!==-1)continue;
  if([...choices[0]].every((c,j)=>char[j]===c||hints.some(h=>h.at===at+j&&h.choices.includes(c))))add(at,char,choices[0]);
 }
 return terms.sort((a,b)=>a.at-b.at);
}

// A lower-ranked character must have support beyond its shape. Leave the
// transcript alone and show at most one unambiguous suggestion at a position.
function reviewContext(line,page){
 const {text,second}=line;
 const terms=line.suggestions||suggestWords(line);
 if(line.tail&&!terms.some(p=>p.at+p.char.length===text.length)&&
    page.replace(/[，、,]/g,'').includes(text.at(-2)+line.tail)){
  const at=text.length-1;
  terms.push({at,char:text[at],choices:[line.tail],position:(line.stops.at(-1)+10000)/20000,
   reason:'疑似漏字',context:{at,tail:true,provisional:true}});
 }
 // Numbering disagreements can prevent adopting a better handwritten
 // reading. Check the heading independently, without changing its number.
 const heading=line.prefix?.heading;
 if(heading&&text.slice(1,3)===heading.slice(0,2)&&/^[\u3400-\u9fff]{2}[，、,.。]/.test(text.slice(3))&&
    !words.has(text.slice(3,5))&&words.has(heading.slice(2))&&page.includes(heading)&&
    text[3]!==heading[2]&&text[4]!==heading[3]&&!terms.some(t=>t.at<5&&t.at+t.char.length>3)){
  terms.push({at:3,char:text.slice(3,5),choices:[heading.slice(2)],position:line.stops[3]/10000,
   pair:true,reason:'同页用词',context:{at:3,heading,provisional:true}});
 }
 // Require matching text next to the word, not just another occurrence somewhere.
 function confirmed(at,length,word){
  if(!second)return false;
  const left=text.slice(Math.max(0,at-2),at),right=text.slice(at+length,at+length+2);
  return (left.length===2&&second.includes(left+word))||(right.length===2&&second.includes(word+right));
 }
 for(const {at,score,choices,position} of line.pool){
  if(score>=.95)continue;
  if(known(text.slice(Math.max(0,at-1),at+1))||known(text.slice(at,at+2)))continue;
  let match,ambiguous=false;
  for(const [ch,p] of choices){
   for(let n=3;n>=2;n--)for(let start=Math.max(0,at-n+1);start<=at&&start+n<=text.length;start++){
    const char=text.slice(start,start+n);
    if(!/^[\u3400-\u9fff]+$/.test(char)||known(char))continue;
    if(terms.some(t=>start<t.at+t.char.length&&t.at<start+n))continue;
    const word=text.slice(start,at)+ch+text.slice(at+1,start+n);
    const repeated=p>=.01 && p>=choices[0][1]*.1 && page.includes(word);
    if(!known(word)&&!(repeated&&p>=.08&&confirmed(start,n,word)))continue;
    const phrase=n===3 && p>=.05;
    const doubled=n===2&&word[0]===word[1]&&p>=.1;
    if(!repeated&&!phrase&&!doubled){
     if(score>=.35||!words.get(word))continue;
     if((start>0&&known(text.slice(start-1,start+1)))||known(text.slice(start+n-1,start+n+1)))continue;
    }
    if(match && match.ch!==ch)ambiguous=true;
    match ||= {ch,at:start,char,choices:[word],position,reason:repeated?'同页用词':'词典建议'};
   }
  }
  if(match&&!ambiguous)terms.push(match);
 }
 const reviewed=terms.filter(p=>{
  const word=p.choices[0];
  if(words.get(p.char)===null&&p.char.length===word.length)return false;
  if(word.length>1&&page.includes(word))p.reason='同页用词';
  else if(confirmed(p.at,p.char.length,word))p.reason='二次识别';
  if(p.reason==='同页用词'||p.reason==='二次识别')p.supported=true;
  return true;
 });
 // These candidates never enter the shortcut for repeated words.
 for(const [k,a] of line.pool.entries()){
  const i=a.at,b=line.pool[k+1];
  if(i<1||i+1>=text.length||known(text.slice(i-1,i+1))||known(text.slice(i,i+2)))continue;
  const left=text.slice(Math.max(0,i-2),i),right=text.slice(i+1,i+3);
  const free=end=>!reviewed.some(t=>t.at<end&&t.at+t.char.length>i);
  // An extra mark between two complete words can be read as a character.
  if(a.score<.6&&known(left)&&known(right)&&second?.includes(left+right)&&
     !text.includes(left+right)&&free(i+3)){
   reviewed.push({at:i,char:text.slice(i,i+3),choices:[right],position:a.position,reason:'疑似多字'});
   continue;
  }
  if(b?.at!==i+1||known(right))continue;
  // Short headings can have no intact word on either side of a weak pair.
  if(free(i+2)&&!words.has(text.slice(i,i+2))&&(!text[i+2]||!known(left))){
   const options=[];
   for(const [x,p] of a.choices)for(const [y,q] of b.choices){
    if(p>=.025&&q>=.025&&p*q>=.003&&words.get(x+y))options.push(x+y);
   }
   if(options.length===1){
    const term={at:i,char:text.slice(i,i+2),choices:options,position:(a.position+b.position)/2,reason:'双字候选'};
    // A title may end in the disputed word. Without right context, require
    // both runner-ups in the line and a matching independent handwriting crop.
    if(hand&&i>=2&&i+2===text.length&&[a,b].every((q,k)=>
       q.choices[0][0]===options[0][k]&&q.choices[0][1]>=.08))term.pair=true;
    reviewed.push(term);
    continue;
   }
  }
  if(a.score>.94||b.score>.94)continue;
  const after=text.slice(i+2,i+4);
  if(!known(left)&&!known(after))continue;
  const char=text.slice(i,i+2),position=(a.position+b.position)/2;
  // A weak pair between two intact words can hide an uncommon term. Include
  // the original glyphs so competing single edits rule out automatic changes.
  if(a.score<.7&&b.score<.7&&!words.has(char)&&known(left)&&known(after)){
   const pairs=[];
   for(const [x,p] of [[char[0],a.score],...a.choices])
    for(const [y,q] of [[char[1],b.score],...b.choices]){
     if(p>=.02&&q>=.02&&p*q>=.005&&known(x+y))pairs.push(x+y);
    }
   const word=pairs[0];
   if(pairs.length===1&&char[0]!==word[0]&&char[1]!==word[1]){
    const existing=reviewed.find(t=>t.at<i+2&&t.at+t.char.length>i);
    if(!existing)reviewed.push({at:i,char,choices:pairs,position,reason:'双字候选',pair:true});
    else if(existing.at===i&&existing.char===char&&existing.choices[0]===word)existing.pair=true;
    continue;
   }
  }
  if(!free(i+2))continue;
  // Require a single common pair, both glyphs in the recognizer's own
  // alternatives and an intact word on one side.
  const matches=[];
  for(const [x,p] of a.choices)for(const [y,q] of b.choices){
   if(Math.max(p,q)>=.08&&p*q>=.0008&&words.get(x+y))matches.push(x+y);
  }
  if(matches.length===1)reviewed.push({at:i,char,choices:matches,position,reason:'双字候选'});
 }
 return reviewed.sort((a,b)=>a.at-b.at);
}

// Check unresolved substitutions against another visual reading. Ignore gaps,
// line fragments and uncertain neighbours. The original remains editable.
function toVerify(line){
 const {text,hints}=line;
 return line.suggestions.filter(({at,char,choices,supported,pair,reason})=>{
  const end=at+char.length;
  return reason!=='同页候选' && !pair && !supported && char.length===choices[0].length &&
   at>=2 && end+2<=text.length &&
   !hints.some(h=>h.at===at-1||h.at===end);
 });
}
function verifyWords(line,terms,other){
 if(other.mean<.8)return;
 const normalize=s=>s.replace(/，/g,',').replace(/。/g,'.');
 const reading=normalize(other.text);
 for(const p of terms){
  const end=p.at+p.char.length;
  const match=normalize(line.text.slice(p.at-2,p.at)+p.choices[0]+line.text.slice(end,end+2));
  const pos=reading.indexOf(match);
  if(pos<0||reading.indexOf(match,pos+1)!==-1)continue;
  if(other.hints.some(h=>h.at===pos+1||h.at===pos+match.length-2))continue;
  p.reason='笔画复核';
  p.supported=true;
  // A re-read of the line already confirmed this term. Use its normal
  // crop check instead of the fallback for unconfirmed rare words.
  if(p.context?.dual)delete p.context;
 }
}

// Re-read a disputed word and its neighbours without the rest of the line.
function shortReads(line){
 const {text,stops,second}=line;
 if(stops?.length!==text.length-1)return [];
 return line.suggestions.filter(({at,char,choices:[word],reason,pair,context})=>{
  if(pair||context)return true;
  if(reason!=='二次识别'&&reason!=='笔画复核')return false;
  const end=at+char.length;
  if(at<2||end>=text.length)return false;
  const before=text.slice(at-2,at),after=text.slice(end,end+2);
  if(!/^[\u3400-\u9fff，。,.]+$/.test(before+after))return false;
  if(!/[\u3400-\u9fff]/.test(before)||(!/[\u3400-\u9fff]/.test(after)&&after.length!==1))return false;
  if(reason==='二次识别'&&!second?.includes(before+word+after))return false;
  if(word.length!==char.length)return char.length===1&&word.slice(1)===char;
  return [...word].filter((ch,i)=>ch!==char[i]).length===1;
 });
}
function lineCrop(img,left,right,h=img.height){
 const strip=new ImageData(right-left,h),top=Math.floor((img.height-h)/2);
 for(let y=0;y<h;y++){
  const off=(y+top)*img.width;
  strip.data.set(img.data.subarray(4*(off+left),4*(off+right)),y*strip.width*4);
 }
 return strip;
}
async function checkCrop(line,img,p){
 const {text,stops}=line,wordEnd=p.at+p.char.length;
 const start=Math.max(0,(p.context?.at??p.at)-2),end=p.context?p.context.at+3:wordEnd+2;
 const left=Math.round(img.width*(stops[start-1]??0)/10000);
 const right=Math.round(img.width*(stops[end-1]??10000)/10000);
 if(right-left<img.height)return;
 const strip=lineCrop(img,left,right);
 if(p.context?.heading){
  const ink=await readHand({img:strip},Infinity).catch(()=>null);
  p.agreed=ink?.mean>=.9&&ink.text.startsWith(p.context.heading)&&/^[，、,.。]/.test(ink.text.slice(4));
  return;
 }
 if((p.pair||p.context?.tail)&&wordEnd===text.length){
  const ink=await readHand({img:strip},Infinity).catch(()=>null);
  p.agreed=ink?.mean>=(p.pair ? .7 : .9)&&ink.text===text.slice(start,p.at)+p.choices[0];
  return;
 }
 const local=await recognize({img:strip},recognizer,p.pair&&!p.context?1.3:1);
 if(p.context?.join){
  const expected=text.slice(start,p.at)+p.context.ch+text.slice(p.at+1,end);
  const corroborates=r=>{
   const next=r.pool.find(q=>q.at===2)?.choices[0];
   return r.mean>=.8&&r.text===text.slice(start,end)&&next?.[0]===p.context.ch&&next[1]>=.08;
  };
  if(p.context.peer){
   if(local.mean>=.85&&local.text===expected){p.agreed=true;return}
   const retry=await readHand({img:strip},Infinity).catch(()=>null);
   p.agreed=!!retry&&retry.mean>=.85&&retry.text===expected;
  }else if(corroborates(local)){
   const tight=lineCrop(img,left,right,Math.round(img.height*.83));
   const retry=await recognize({img:tight});
   p.agreed=corroborates(retry);
  }
  return;
 }
 if(p.context?.echo){
  // Only display a suggestion. Never promote to confirmed or auto-apply.
  const src=text.slice(start,end).replace(/^[，。,.、]/,'');
  const alt=local.pool.find(a=>a.at===p.at-(end-src.length))?.choices[0];
  if(local.mean>=.8&&local.text===src&&alt?.[0]===p.context.ch&&alt[1]>=.08)
   p.context.provisional=false;
  return;
 }
 if(p.context?.dual||p.context?.split){
  const {at,ch,dual}=p.context,norm=s=>s.replace(/，/g,',').replace(/。/g,'.');
  const expected=norm(text.slice(start,at)+ch+text.slice(at+1,end));
  if(local.mean<.8)return;
  if(dual){
   if(!hand||norm(local.text)!==expected)return;
   const ink=await readHand({img:strip},Infinity).catch(()=>null);
   p.agreed=!!ink&&ink.mean>=.8&&norm(ink.text)===expected;
  }else if(local.text===text.slice(start,end)){
   const alt=local.pool.find(a=>a.at===at-start)?.choices[0];
   if(alt?.[0]!==ch||alt[1]<.06)return;
   // When the same rare runner-up reappears, ask the independent reader
   // for all five glyphs. A weak vote alone must not displace a clear original.
   const close=p.context.close&&local.mean>=.9&&alt[1]<.1;
   if(close&&hand){
    const ink=await readHand({img:strip},Infinity).catch(()=>null);
    if(ink?.mean>=.95&&ink.text===expected){p.agreed=true;return}
   }
   if(p.context.visual<.04||alt[1]<.08)return;
   const pass=await recognize({img:strip},recognizer,.85,true).catch(()=>null);
   p.agreed=!!pass&&pass.mean>=.83&&pass.text===expected;
   if(!p.agreed&&(alt[1]>=.1||close)){
    const tight=lineCrop(img,left,right,Math.round(img.height*.83));
    const centered=await recognize({img:tight}).catch(()=>null);
    p.agreed=!!centered&&centered.mean>=.83&&centered.text===expected;
    // Below the usual margin, confirm the central triplet at a second scale.
    if(p.agreed&&close){
     const l=Math.round(img.width*stops[at-2]/10000),r=Math.round(img.width*stops[at+1]/10000);
     if(r-l<img.height){p.agreed=false;return}
     const core=await recognize({img:lineCrop(img,l,r,Math.round(img.height*.9))}).catch(()=>null);
     p.agreed=!!core&&core.mean>=.8&&core.text===expected.slice(1,4)&&!core.hints.some(a=>a.at===1&&a.score<.5);
    }
   }
  }
  return;
 }
 if(p.context){
  p.agreed=local.mean>=(p.context.strong&&p.context.peer ? .6 : .64)&&words.verify(line,p,local,start);
  // Retry a peer or a page-level match with existing stroke
  // support. A failed optional pass must not cancel other verified edits.
  const {repeated,visual,lm}=p.context;
  if(!p.agreed&&p.context.strong&&local.text===text.slice(start,end)){
   const {at,ch}=p.context,alt=local.pool.find(a=>a.at===at-start)?.choices[0];
   if(alt?.[0]===ch&&alt[1]>=.04){
    const expected=text.slice(start,at)+ch+text.slice(at+1,end);
    if(visual>=.08&&local.mean>=.85&&alt[1]>=.05)p.agreed=true;
    else if(hand){
     const ink=await readHand({img:strip},Infinity).catch(()=>null);
     p.agreed=!!ink&&ink.mean>=.9&&ink.text===expected;
    }
   }
  }
  // In a numbered item, the crop can lose the heading before a comma.
  // Retain the full clause and require the same close runner-up both times.
  if(!p.agreed&&p.context.strong&&visual>=.18&&lm>=.65&&
     /^[①-⑨][\u3400-\u9fff]{3,6}[，、,]/.test(text)){
   const {at,ch}=p.context;
   const raw=line.pool.find(a=>a.at===at);
   if(at===text.search(/[，、,]/)-1&&raw?.score<.55&&raw.choices[0][0]===ch){
    const end=Math.min(text.length,at+10),r=Math.round(img.width*(stops[end-1]??10000)/10000);
    const pass=await recognize({img:lineCrop(img,0,r)}).catch(()=>null);
    const normal=s=>s.normalize('NFKC').replace(/、/g,',');
    const vote=pass?.pool.find(a=>a.at===at);
    if(pass?.mean>=.85&&normal(pass.text)===normal(text.slice(0,end))&&
       vote?.score<.55&&vote.choices[0][0]===ch&&vote.choices[0][1]>=.18)p.agreed=true;
   }
  }
  if(!p.agreed&&hand&&(p.context.recover ||
     repeated&&p.reason==='同页用词'&&visual>=.04&&(lm>=.05||visual>=.18||p.char.length>=3))){
   const ink=await readHand({img:strip},Infinity).catch(()=>null);
   p.agreed=!!ink&&ink.mean>=.68&&words.verify(line,p,ink,start);
   // The outermost digit of a short crop may fall outside the ink window.
   // Only the middle Han character may change. Never edit the digit.
   if(!p.agreed&&repeated&&p.reason==='同页用词'&&p.char.length===3&&p.context.at===p.at+1&&
      ink?.mean>=.95&&!ink.hints.length&&/^\d[\u3400-\u9fff]{4}$/.test(text.slice(start,end))&&
      ink.text===p.choices[0]+text[end-1])p.agreed=true;
  }
  return;
 }
 if(local.mean<.77)return;
 // Punctuation can differ between readings. Never replace it in the text.
 const normalize=s=>s.replace(/[，。,.]/g,' ').trim();
 const expected=text.slice(start,p.at)+p.choices[0]+text.slice(wordEnd,end);
 if(normalize(local.text)===normalize(expected)){p.agreed=true;return}
 // Both readings must put the same glyph immediately behind the initial
 // choice. For a pair, the other glyph must win the crop outright.
 // Don't break an intact word across either edge of the proposed edit.
 const word=p.choices[0];
 if(p.at<2||word.length!==p.char.length||local.text.length!==expected.length||
    known(text.slice(p.at-1,p.at+1))||known(text.slice(wordEnd-1,wordEnd+1)))return;
 const j=Array.from(word).findIndex((c,i)=>local.text[2+i]!==c);
 if(j<0||p.char[j]===word[j]||local.text[2+j]!==p.char[j]||
    local.text!==expected.slice(0,2+j)+p.char[j]+expected.slice(3+j))return;
 const next=(items,at)=>items.find(q=>q.at===at)?.choices[0];
 const strong=q=>q?.[0]===word[j]&&q[1]>=.18;
 if(strong(next(line.pool,p.at+j))&&strong(next(local.pool,2+j)))p.agreed=true;
}
// Two unusually wide adjacent glyphs may share a missed character. Check
// one gap per prose line, never inside fields, names or existing corrections.
function gapTaken(suggestions,at){
 return suggestions.some(p=>(p.agreed||!p.context?.provisional)&&p.at<at+2&&at<p.at+p.char.length);
}
function wideGap({text,stops,suggestions}){
 if(text.length<10||stops?.length!==text.length-1)return;
 const min=14500/text.length;
 for(let at=2;at+2<text.length;at++){
  if(stops[at]-stops[at-1]<min||stops[at+1]-stops[at]<min)continue;
  if(!/^[\u3400-\u9fff]+$/.test(text.slice(at-1,at+4))||
     words.has(text.slice(at,at+2))||words.nameAt(text,at)||words.nameAt(text,at+1)||
     gapTaken(suggestions,at)||
     [...text.matchAll(protectedText)].some(m=>m.index<at+2&&at<m.index+m[0].length))continue;
  return at;
 }
}
// Short underlined captions sometimes include a decorative mark at the right.
// Locate a gap in the actual ink above the rule, leaving a pixel of padding.
function captionEnd({text,stops,mean},{width:w,height:h,data}){
 if(!hand||mean>=.94||stops?.length!==text.length-1||stops.at(-1)>7200||
    !/^[\u3400-\u9fff、，,]{3,10}[\u3400-\u9fff]{2}$/.test(text)||
    /(?:金额|万元|人民币|签名|姓名|甲方|乙方)/.test(text)||text.match(protectedText))return;
 for(let y=Math.ceil(.8*h);y<h;y++){
  let count=0;
  for(let x=0;x<w;x++)if(data[4*(y*w+x)]<140)count++;
  if(count<.6*w)continue;
  let gap=0;
  for(let x=Math.floor(.6*w);x<.9*w;x++){
   let j=Math.round(.2*h);
   while(j<Math.round(.74*h)&&data[4*(j*w+x)]>=140)j++;
   if(j===Math.round(.74*h))gap++;
   else if(gap>=.12*h)return x-Math.floor(gap/2)+1;
   else gap=0;
  }
  return;
 }
}
async function checkCaption({text,stops,pool,suggestions},img,right,page){
 const at=text.length-1,split=stops.at(-1);
 if(suggestions.some(p=>p.at+p.char.length>at))return;
 const strip=lineCrop(img,0,right,Math.round(img.height*.7));
 const a=await recognize({img:strip}),s=a.text,add=s.length===text.length+1;
 if(a.mean<.85||!/[\u3400-\u9fff]$/.test(s)||s===text||
    s.slice(0,-1)!==(add?text:text.slice(0,-1))||!page.split('\n').some(row=>row!==text&&row.includes(s.slice(-3)))||
    s.match(protectedText))return;
 if(!add&&(words.nameAt(text,at)||!pool.some(p=>p.at===at&&p.score<.6&&p.choices.some(([c])=>c===s.at(-1)))))return;
 const b=await readHand({img:strip},Infinity);
 if(b.text!==s||b.mean<.85||[a,b].some(l=>l.pool.some(p=>p.at===s.length-1&&p.score<.5)))return;
 const edge=Math.round(a.stops.at(-1)*right/img.width);
 if(add&&!(edge>split&&edge<10000))return;
 suggestions.push({at,char:text[at],choices:[s.slice(at)],agreed:true,reason:'笔画复核',
   position:(split/10000+right/img.width)/2,splits:add?[edge]:undefined});
}

async function checkGap({text,stops,suggestions},img,at,page){
 // A provisional suggestion may have been confirmed by checkCrop since wideGap.
 if(gapTaken(suggestions,at))return;
 const end=Math.min(at+4,text.length),old=text.slice(at,end);
 const l=Math.round(img.width*stops[at-1]/10000),r=Math.round(img.width*(stops[end-1]??10000)/10000);
 const h=Math.round(img.height*.9);
 if(r-l<h)return;
 const strip=lineCrop(img,l,r,h);
 const a=await recognize({img:strip}),ch=a.text[1];
 if(a.mean<.75||!/^[\u3400-\u9fff]$/.test(ch)||a.text!==old[0]+ch+old.slice(1)||
    ch===old[0]||ch===old[1]||(!known(old[0]+ch)&&!known(ch+old[1]))){
  if(a.mean<.75||a.text.length!==old.length)return;
  const add=await words.suggestGap(text,at+1,page);
  if(!add||a.text!==old&&a.text!==old[0]+add+old.slice(2))return;
  // Joined handwriting may not split into three separate ink runs. Check
  // both crops with the independent reader, including the preceding glyph.
  const expected=old[0]+add+old.slice(1);
  const start=Math.round(img.width*stops[at-2]/10000);
  const wide=await readHand({img:lineCrop(img,start,r,h)},Infinity);
  if(wide.mean<.75||wide.text!==text[at-1]+expected)return;
  const tight=await readHand({img:strip},Infinity);
  if(tight.mean<.65||tight.text!==expected&&tight.text!==expected.slice(0,2)+':'+expected.slice(2))return;
  // A confident surrounding phrase can hide an unreadable middle glyph.
  for(const [read,i] of [[wide,2],[tight,1]]){
   const glyph=read.hints.find(q=>q.at===i);
   const runner=read.pool.find(q=>q.at===i)?.choices[0]?.[1]||0;
   if(glyph&&glyph.score<(read===wide?Math.max(.35,2*runner):Math.max(.15,runner)))return;
  }
  const splits=[1,2].map(i=>Math.round(stops[at-1]+(stops[at+1]-stops[at-1])*i/3));
  suggestions.push({at,char:old.slice(0,2),choices:[expected.slice(0,3)],position:stops[at]/10000,
                    reason:'疑似漏字',agreed:true,splits});
  suggestions.sort((x,y)=>x.at-y.at);
  return;
 }
 const b=await recognize({img:strip},recognizer,1.25);
 if(b.mean<.8||a.text!==b.text)return;
 const p={at,char:old.slice(0,2),choices:[a.text.slice(0,3)],position:stops[at]/10000,reason:'疑似漏字'};
 suggestions.push(p);
 suggestions.sort((x,y)=>x.at-y.at);
 // Two scales can share the same error. Require three separate ink runs
 // in the two original slots and keep the measured boundaries for undo.
 for(const read of [a,b]){
  const glyph=read.hints.find(q=>q.at===1);
  const runner=read.pool.find(q=>q.at===1)?.choices[0]?.[1]||0;
  if(glyph&&glyph.score<Math.max(.35,2*runner))return;
 }
 const span=stops[at+1]-stops[at-1],width=Math.round(img.width*span/10000);
 let start=0;
 const runs=[];
 for(let x=0;x<=width;x++){
  let y=0;
  while(x<width&&y<h&&strip.data[4*(y*strip.width+x)]>=140)y++;
  if(x<width&&y<h)continue;
  if(x-start>=.2*width)runs.push([start,x]);
  start=x+1;
 }
 if(runs.length!==3||runs.slice(1).some(([x],i)=>x-runs[i][1]<Math.max(2,.025*width)))return;
 if(!await words.missing(text,at+1,ch))return;
 p.splits=[0,1].map(i=>Math.round(stops[at-1]+span*(runs[i][1]+runs[i+1][0])/(2*width)));
 p.agreed=true;
}

// Confirm a visually supported list marker against adjacent, aligned items.
// Check the original markers only, so one change cannot trigger another.
function listMarkers(rows,boxes,single){
 const marked=/^[①-⑨][\u3400-\u9fff]{2}/;
 if([...single].filter(l=>marked.test(l.text)).length<2)return;
 const pending=[];
 rows.forEach(([line],i)=>{
  const circle=line.prefix?.circle,s=line.text;
  if(!circle||!single.has(line)||s.length<12||!/^[1-9][\u3400-\u9fff]{4}/.test(s)||
     /[年月日时分秒天周季元角万千百亿人次件份小名台个张倍条级类组章页米吨套项位部号点本款家岁折成期]/.test(s[1]))return;
  const [x,y,r,b]=boxes[i][0],h=b-y;
  let matches=0;
  for(const d of [-1,1])for(let k=1;k<=2;k++){
   const j=i+d*k,near=rows[j]?.[0];
   if(!single.has(near))break;
   const [l,t,u,v]=boxes[j][0];
   if(Math.abs(t+v-y-b)>6.6*Math.max(h,v-t)||u<=x||l>=r)break;
   if(marked.test(near.text)){
    if(Math.abs(l-x)>.7*h)break;
    if(near.text.charCodeAt(0)!==circle.charCodeAt(0)+d)return;
    matches++;
    break;
   }
   if(/^[\d①-⑨(（一二三四五六七八九十]/.test(near.text))break;
  }
  if(matches)pending.push(line);
 });
 for(const line of pending){
  const char=line.prefix.circle,old=line.text[0];
  line.text=char+line.text.slice(1);
  line.hints=line.hints.filter(h=>h.at!==0);
  line.hints.unshift({at:0,char,choices:[old],reason:'初读',position:(line.stops?.[0]??10000/line.text.length)/20000});
 }
}

// Only after the list number has been independently confirmed, check the
// first word. Keep the original digit protection in the normal review pass.
async function checkHeading(line,img,rows){
 const {text,stops,prefix}=line,first=prefix.lead;
 if(text[0]!==prefix.circle||!first||!stops?.[4]||text[1]!==first.char||
    line.suggestions.some(p=>p.at<5)||line.hints.some(p=>p.at>1&&p.at<5&&p.reason==='初读'))return;
 const word=first.ch+text.slice(2,5);
 if(!rows.some(row=>row.length===1&&row[0]!==line&&row[0].text.includes(word)))return;
 const end=Math.round(stops[4]*img.width/10000);
 if(end<=img.height)return;
 const copy=await recognize({img:lineCrop(img,0,end,Math.round(.9*img.height))});
 if(copy.mean<.8||copy.text.slice(1)!==word||!/[1-9①-⑨]/.test(copy.text[0])||
    copy.hints.some(h=>h.at===1&&h.score<.6))return;
 line.text=text[0]+first.ch+text.slice(2);
 line.hints=line.hints.filter(h=>h.at!==1);
 line.hints.push({at:1,char:first.ch,choices:[first.char],position:first.position,reason:'初读',check:true});
 line.hints.sort((a,b)=>a.at-b.at);
}

// Re-sample original line pixels, never the enhanced scan. A shear keeps
// the baseline fixed and shifts the upper and lower strokes oppositely.
function slanted(img,left,right,height,shear,dy=0){
 const src=makeCanvas(img.width,img.height),h=Math.round(img.height*height);
 src.getContext('2d').putImageData(img,0,0);
 const c=makeCanvas(right-left,h),ctx=c.getContext('2d');
 ctx.fillStyle='white';ctx.fillRect(0,0,c.width,h);
 ctx.setTransform(1,0,shear,1,-left-img.height*shear/2,Math.round((h-img.height)/2+dy*img.height));
 ctx.drawImage(src,0,0);
 const result=ctx.getImageData(0,0,c.width,h);
 src.width=c.width=1;
 return result;
}

// Verify a short term in its own image, including bracketed annotations.
// Only an exact reading of the full term can promote a character change.
async function verifyFixed(line,img,item,automatic){
 const {text,stops}=line,{start,word,at,ch,position}=item;
 const end=start+word.length;
 const bracket=/[（(]/.test(text[start-1])&&/[）)]/.test(text[end]);
 const prefix=!bracket&&word.length===2&&/[\u3400-\u9fff]/.test(text[start-1])?text[start-1]:'';
 const left=Math.round(img.width*(stops[start-1-Number(bracket)-prefix.length]??0)/10000);
 const right=Math.round(img.width*(stops[end-1+Number(bracket)]??10000)/10000);
 if(right-left<img.height)return;
 const strip=lineCrop(img,left,right,bracket?Math.round(img.height*.86):img.height);
 const ink=await readHand({img:strip},Infinity);
 if(item.gap){
  const match=ink.text.normalize('NFKC').match(/^\(([\u3400-\u9fff]{3})\)$/);
  if(!match||ink.mean<.65||match[1][0]!==word[0]||match[1][2]!==word[1]||
     text.match(protectedText)||gapTaken(line.suggestions,start)||!await words.gapTerm(text,start,match[1]))return;
  const p={at:start,char:word,choices:[match[1]],position:stops[start]/10000,reason:'疑似漏字'};
  // A third character must survive two changes of slant and margin.
  // Keep a weak read as a suggestion even if the retry fails.
  line.suggestions.push(p);
  line.suggestions.sort((a,b)=>a.at-b.at);
  for(const [tilt,h] of [[-.3,.86],[-.1,.8]]){
   const vote=await readHand({img:slanted(img,left,right,h,tilt,.08)},Infinity);
   if(vote.text.normalize('NFKC')!==match[0]||vote.mean<.86||!(vote.confidence[2]>=.75))return;
  }
  p.splits=[1,2].map(i=>Math.round(stops[start-1]+(stops[start+1]-stops[start-1])*i/3));
  p.agreed=automatic;p.supported=true;
  if(automatic)applyReadings(line);
  return;
 }
 const offset=Number(bracket)+prefix.length+at-start;
 const expected=bracket?'('+word+')':prefix+word;
 if(ink.text.normalize('NFKC')!==expected||ink.mean<.72)return;
 const score=ink.confidence[offset]??0;
 if(!await words.confirmed(text,item,score))return;
 if(!item.peer&&item.visual>=.25){
  const second=await recognize({img:strip});
  if(second.mean<.8||second.text.normalize('NFKC')!==expected)return;
 }
 const conflict=t=>at>=t.at&&at<t.at+t.char.length;
 if(line.suggestions.some(t=>conflict(t)&&(t.agreed||t.pair||t.char.length!==t.choices[0].length||
     t.supported&&t.choices[0][at-t.at]!==ch)))return;
 line.suggestions=line.suggestions.filter(t=>!conflict(t));
 line.suggestions.push({at,char:text[at],choices:[ch],position,reason:'笔画复核',supported:true,agreed:automatic});
 line.suggestions.sort((a,b)=>a.at-b.at);
 if(automatic)applyReadings(line);
}

// A CTC blank is not necessarily a space. Focus retries on over-wide
// slots, disagreement on a short field and runs of uncertain pen strokes.
function splitChecks(line,img){
 const {text,stops,pool,peerText}=line,n=text.length,jobs=[];
 if(stops?.length!==n-1||n<3||text.match(protectedText)||
    /金额|签[字名]|姓名|人民币|甲方|乙方|[¥￥$%]/.test(text))return jobs;
 function add(kind,at,len){
  const raw=text.slice(at,at+len);
  if(!/^[\u3400-\u9fff]+$/.test(raw)||kind!=='meaning'&&!words.ordinary(raw)||
     /[0-9A-Za-z]/.test(text.slice(Math.max(0,at-1),at+len+1).normalize('NFKC'))||
     [...raw].some((_,i)=>words.nameAt(text,at+i)))return;
  jobs.push({kind,line,img,at,raw});
 }
 if(n>=10&&stops[1]*n>33000&&!known(text.slice(0,2))&&hanCount(text.slice(0,6))===6)add('head',0,2);
 if(n<=8&&peerText?.length===n+1&&/[：:]/.test(text[n-3])&&!known(text.slice(-2)))add('field',n-2,2);
 // Short lists may run two nouns together. Both second characters must
 // have a competing visual reading which completes the preceding one.
 if(n>=5&&n<=8&&[n-3,n-1].every(i=>!known(text.slice(i-1,i+1))&&pool.some(q=>
    q.at===i&&q.score<.85&&q.choices.some(([c,p])=>p>=.015&&known(text[i-1]+c)))))add('tail',n-4,4);
 // A negation changes the meaning. Always require manual confirmation.
 if(n>=5&&/[下末天][\u3400-\u9fff]{2}$/.test(text)&&known(text.slice(-2)))add('meaning',n-3,3);
 for(const {at,score,choices} of pool){
  if(score>.82)continue;
  const start=at-1,word=text.slice(start,at+2);
  if(start>0&&word.length===3&&!known(word)&&!known(word.slice(0,2))&&!known(word.slice(1))&&
     (/[，,、]/.test(text[start-1])&&score<.65&&/[\u3400-\u9fff]/.test(text[start+3])||
      choices.some(([c])=>known(word[0]+c+word[2]))))add('middle',start,3);
  if(score<.6&&at+4<=n&&pool.some(q=>q.at===at+1&&q.score<.4)&&
     pool.some(q=>q.at===at+2&&q.score<.6)&&!known(text.slice(at,at+2))&&!known(text.slice(at+2,at+4)))
   add('joined',at,4);
 }
 return jobs;
}

async function verifySplit({kind,line,img,at,raw},automatic){
 const {text,stops}=line,end=at+raw.length;
 if(!text.startsWith(raw,at)||
    line.hints.some(t=>t.reason==='初读'&&t.at<end&&at<t.at+t.char.length))return;
 const edge=i=>Math.round(img.width*(i===0?0:stops[i-1]??10000)/10000);
 const read=(l,r,h)=>lineCrop(img,edge(l),edge(r),Math.round(img.height*h));
 const handVote=img=>readHand({img},Infinity);
 let value,splits;
 if(kind==='head'){
  const a=await recognize({img:read(0,6,.8)});
  if(a.text.length!==8||a.mean<.8||a.text.slice(4)!==text.slice(2,6)||
     a.text[1]!==raw[0]||a.text[3]!==raw[1])return;
  value=a.text.slice(0,4);
  if(!words.ordinary(value)||!known(value.slice(0,2))||!known(value.slice(2)))return;
  const b=await recognize({img:read(0,6,.7)});
  if(b.text!==a.text||b.mean<.8)return;
  splits=a.stops.slice(0,3).map(p=>Math.round(p*stops[5]/10000));
 }else if(kind==='field'){
  const other=line.peerText.normalize('NFKC');
  value=other.slice(-3);
  if(other.slice(0,-3)!==text.slice(0,-2).normalize('NFKC')||value[0]!==raw[0]||value[2]!==raw[1]||
     !words.ordinary(value)||!known(value.slice(1))&&!known(value.slice(0,2)))return;
  const a=await handVote(read(0,end,.8));
  if(a.text.normalize('NFKC')!==other||a.confidence[at+1]<.9)return;
  const b=await recognize({img:slanted(img,0,img.width,.85,.16)});
  if(b.text.normalize('NFKC')!==other||b.mean<.8)return;
  splits=a.stops.slice(at,at+2);
 }else if(kind==='joined'){
  const a=await recognize({img:read(at,end,.72)});
  if(a.text.length!==4||a.mean<.65||!known(a.text.slice(0,2))||a.text.slice(-2)!==raw.slice(-2))return;
  const b=await recognize({img:slanted(img,edge(at),edge(end),.85,-.16)});
  if(a.text!==b.text||b.mean<.65)return;
  const c=await handVote(read(at,end,1)),right=c.text.slice(-2);
  value=a.text.slice(0,2)+right;
  if(!words.ordinary(value)||!known(right)||!line.peerText?.includes(right)||right[1]!==raw[3]||
     c.confidence.slice(-2).some(v=>v<.9)||![at,at+2].every(i=>line.pool.some(q=>
      q.at===i&&q.choices.some(([ch,p])=>ch===value[i-at]&&p>.05)))||!await words.joined(text,at,value))return;
 }else if(kind==='tail'){
  const a=await handVote(slanted(img,0,img.width,.9,.2));
  value=a.text.slice(-4);
  if(a.text.length!==text.length||!words.ordinary(value)||
     ![0,2].every(i=>raw[i]===value[i]&&known(value.slice(i,i+2))&&line.pool.some(q=>
      q.at===at+i+1&&q.choices.some(([c,p])=>c===value[i+1]&&p>=.015))))return;
  const b=await handVote(slanted(img,0,img.width,.82,.12));
  if(!b.text.endsWith(value)||b.text.length!==text.length||
     [at+1,at+3].some(i=>Math.min(a.confidence[i],b.confidence[i])<.3||
      Math.max(a.confidence[i],b.confidence[i])<.65))return;
  if(!line.peerText?.endsWith(value)){
   const c=await handVote(read(0,end,.9));
   if(!c.text.endsWith(value)||c.confidence.slice(-4).some(x=>x<.6))return;
  }
 }else if(kind==='middle'){
  // A punctuation mark at the edge may own the first stroke of the word.
  const wide=/[，,、]/.test(text[at-1])&&/[\u3400-\u9fff]/.test(text[end]);
  const l=at-Number(wide),r=end+Number(wide);
  const a=await handVote(read(l,r,wide ? .72 : .85));
  value=a.text.slice(0,3);
  if(a.text!==value+(wide?text[end]:'')||value[0]!==raw[0]||value[2]!==raw[2]||value===raw||
     !known(value)||!words.ordinary(value)||a.confidence[1]<.8)return;
  const b=await handVote(read(l,r,wide ? .8 : 1));
  if(a.text!==b.text||b.confidence[1]<.4||!await words.joined(text,at,value,.85))return;
 }else{
  const a=await handVote(slanted(img,edge(at),img.width,.86,-.3,.08));
  if(a.text.length!==3||a.text.slice(1)!==raw.slice(1)||!/[不未无]/.test(a.text[0]))return;
  const b=await handVote(slanted(img,edge(at),img.width,.8,-.3,.08));
  if(b.text!==a.text)return;
  value=a.text;
 }
 if(splits&&(!splits.every((x,i)=>x>(i?splits[i-1]:stops[at-1]??0)&&x<(stops[end-1]??10000))||
    splits.length!==value.length-1))return;
 const manual=kind==='meaning';
 // A provisional single-letter suggestion must not block a verified
 // multi-letter reading. Keep longer or contradictory supported choices.
 const conflict=t=>t.at<end&&at<t.at+t.char.length;
 if(line.suggestions.some(t=>conflict(t)&&(manual||t.agreed||t.at<at||t.at+t.char.length>end||
    t.supported&&!value.startsWith(t.choices[0],t.at-at))))return;
 line.suggestions=line.suggestions.filter(t=>!conflict(t));
 line.suggestions.push({at,char:raw,choices:[value],position:((stops[at-1]??0)+(stops[end-1]??10000))/20000,
  pair:true,splits,reason:manual?'核对否定词':splits?'疑似漏字':'笔画复核',supported:!manual,agreed:automatic&&!manual});
 line.suggestions.sort((a,b)=>a.at-b.at);
 if(automatic&&!manual)applyReadings(line);
}

function applyReadings(line){
 // Right to left so inserting one missing character preserves the other offsets.
 for(const p of line.suggestions.slice().reverse()){
  if(!p.agreed)continue;
  const word=p.choices[0],add=word.length>p.char.length;
  const whole=add||p.pair;
  const k=whole?0:[...word].findIndex((ch,i)=>ch!==p.char[i]),at=p.at+k;
  const from=whole?p.char:p.char[k],to=whole?word:word[k];
  line.text=line.text.slice(0,at)+to+line.text.slice(at+from.length);
  const old=line.hints.find(h=>h.at===at);
  line.hints=line.hints.filter(h=>h.at<at||h.at>=at+from.length);
  line.suggestions=line.suggestions.filter(t=>t!==p);
  if(add){
   const edges=line.stops;
   if(p.splits)edges.splice(at,from.length-1,...p.splits);
   else edges.splice(at,0,Math.round((edges[at-1]+(edges[at]??10000))/2));
   for(const h of [...line.hints,...line.suggestions])if(h.at>at)h.at+=to.length-from.length;
  }
  line.hints.push({at,char:to,choices:[from],reason:'初读',check:true,
   position:whole?p.position:old?.position??p.position,score:old?.score??.7});
 }
 line.hints.sort((a,b)=>a.at-b.at);
}

function bounds(box,source){
 const xx=box.map(p=>p[0]/source.width),yy=box.map(p=>p[1]/source.height);
 return [Math.max(0,Math.min(...xx)),Math.max(0,Math.min(...yy)),
  Math.min(1,Math.max(...xx)),Math.min(1,Math.max(...yy))];
}

// A slanted detection can span three baselines. Look between long Chinese
// rows for one missing band, then read just that strip on the masked page.
async function recoverRows(page,lines,regions,rejected,weak,overlaps){
 const w=page.width;
 function band({box:[[x,y],[u,v],[r,b],[l,t]]}){
  const left=(x+l)/2,right=(u+r)/2,slope=(v+b-y-t)/2/(right-left);
  return {left,right,slope,h:(t+b-y-v)/2,at:x=>(y+t)/2+slope*(x-left)};
 }
 const rows=lines.filter(l=>hanCount(l.text)>=10).map(band)
  .filter(a=>a.right-a.left>w*.48&&Math.abs(a.slope)<.3&&a.h>8)
  .sort((a,b)=>a.at(w/2)-b.at(w/2));
 let tries=0;
 for(let i=1;i<rows.length&&tries<2;i++){
  const a=rows[i-1],b=rows[i],step=(b.at(w/2)-a.at(w/2))/2;
  if(Math.abs(a.slope-b.slope)>.09||step<.7*Math.max(a.h,b.h)||step>1.28*Math.min(a.h,b.h))continue;
  const mid=x=>(a.at(x)+b.at(x))/2;
  const near=({box},left=0,right=w)=>{
   const [x,y,r,t]=bounds(box,page);
   const span=Math.min(right,r*w)-Math.max(left,x*w);
   return span>Math.min((r-x)*w*.6,step)&&Math.abs((y+t)*page.height/2-mid((x+r)*w/2))<step*.6;
  };
  const old=weak.find(l=>near(l));
  const {left,right}=old?band(old):{left:Math.min(a.left,b.left),right:Math.max(a.right,b.right)};
  if(lines.some(l=>l!==old&&near(l,left,right)))continue;
  const h=Math.round(step),y=mid(left)-h/2,end=mid(right)-h/2;
  if(Math.min(y,end)<0||Math.max(y,end)+h>page.height)continue;
  const box=[[left,y],[right,end],[right,end+h],[left,y+h]];
  if(overlaps(bounds(box,page)))continue;
  const ctx=makeCanvas(Math.round(right-left),h).getContext('2d');
  const slope=(end-y)/(right-left);
  ctx.transform(1,-slope,0,1,-left,slope*left-y);
  ctx.drawImage(page,0,0);
  const img=ctx.getImageData(0,0,ctx.canvas.width,h);
  ctx.canvas.width=1;
  // Require distributed vertical strokes. Blank paragraph gaps and notebook
  // rules must not trigger a recognition pass.
  let ink=0;
  for(let x=1;x<img.width-1;x+=3){
   let dark=0;
   for(let j=h>>2;j<h*.75;j+=2){
    const k=4*(j*img.width+x)+1;
    if(Math.abs(img.data[k-4]-img.data[k+4])>38)dark++;
   }
   if(dark>=2)ink++;
  }
  if(ink<img.width*.06)continue;
  tries++;
  const line=await recognize({img,box});
  if(!(line.mean>=.8)||hanCount(line.text)<10||
     lines.some(l=>l.text.includes(line.text)||hanCount(l.text)>=10&&line.text.includes(l.text)))continue;
  if(old){
   const j=lines.indexOf(old);
   if(j>=0){
    // Keep even a short accepted reading unless the longer one contains
    // all of its characters in order. Only 1–3 Han glyphs qualify above.
    let n=0;
    for(const c of line.text)if(c===old.text[n])n++;
    if(n!==old.text.length||line.mean<=old.mean)continue;
    lines.splice(j,1);
    regions.delete(old);
   }else{
    const original=bounds(old.box,page);
    const k=rejected.findIndex(r=>r.every((n,i)=>n===original[i]));
    if(k>=0)rejected.splice(k,1);
   }
  }
  lines.push(line);
  regions.set(line,{img,box});
 }
}

// A detector sometimes reads a cut-off strip above or below a handwritten
// line a second time. Keep short labels, columns, numbers and confident marks.
function clippedLine(row,neighbour){
 if(row.length!==1||neighbour?.length!==1)return false;
 const a=row[0],b=neighbour[0],w=a.right-a.left,width=b.right-b.left;
 if(a.mean>=.8||a.hints.length<2||!/^[\u3400-\u9fff]{3,9}$/.test(a.text)||
    b.mean<.93||hanCount(b.text)<12||a.height>.68*b.height||w>.6*width||
    Math.abs(a.y-b.y)>1.25*b.height||a.left<b.left-.25*b.height||a.right>b.right+.25*b.height)return false;
 // Partial echo at a common left or right edge, with a matching run of ink.
 if(a.text.length>=5&&(
    Math.abs(a.left-b.left)<.5*b.height&&b.text.startsWith(a.text.slice(0,4))||
    Math.abs(a.right-b.right)<.5*b.height&&b.text.endsWith(a.text.slice(-4))))return true;
 // Very thin, isolated strokes contained within a sloping line's bounds.
 const ys=b.box.map(p=>p[1]);
 return a.height<=.5*b.height&&w<width/3&&w>2.2*width*a.text.length/b.text.length&&
  a.box.every(([,y])=>y>=Math.min(...ys)&&y<=Math.max(...ys));
}

// Use the nearest row as an anchor for manual review.
function locateArea(box,rows,ratio){
 const [l,t,r,b]=box,x=(l+r)/2,y=(t+b)/2;
 let row=-1,after=false,best=Infinity;
 rows.forEach((fields,i)=>{
  for(const [left,top,right,bottom] of fields){
   const dy=y-(top+bottom)/2;
   const distance=Math.abs(dy)+.1*ratio*Math.max(0,left-x,x-right);
   if(distance>=best)continue;
   best=distance;
   row=i;
   after=y>=top&&y<=bottom ? x>(left+right)/2 : dy>0;
  }
 });
 return {box,ratio,row,after};
}

// Give the editable text a matching reference strip.
function reference(source,row,boxes,vertical){
 if(vertical){
  // Use the real glyph crops in reading order in the horizontal proof strip.
  const size=Math.min(96,Math.ceil(Math.max(...row.map(g=>Math.max(g.height,g.right-g.left)))));
  const strip=makeCanvas(size*row.length,size),layer=strip.getContext('2d');
  layer.fillStyle='white';layer.fillRect(0,0,strip.width,size);
  row=row.map((g,i)=>{
   const w=g.right-g.left,h=g.height,k=size/Math.max(w,h),left=i*size;
   layer.drawImage(source,g.left,g.y-h/2,w,h,left+(size-w*k)/2,(size-h*k)/2,w*k,h*k);
   return {...g,box:[[left,0],[left+size,0],[left+size,size],[left,size]]};
  });
  source=strip;
 }
 const points=row.flatMap(line=>line.box);
 const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
 // Flatten only the proof strip. X, page boxes and the original pixels
 // used by searchable PDF and protected artwork must stay unchanged.
 const dx=xs[1]+xs[2]-xs[0]-xs[3],dy=ys[1]+ys[2]-ys[0]-ys[3];
 const slope=!vertical && row.length===1 && dx>4*row[0].height && Math.abs(dy)<.2*dx ? dy/dx : 0;
 const leveled=ys.map((v,i)=>v-slope*xs[i]);
 const x=Math.max(0,Math.min(...xs)-5),y=Math.min(...leveled)-4;
 const w=Math.min(source.width,Math.max(...xs)+5)-x,h=Math.max(...leveled)+4-y;
 const scale=Math.min(1,1100/w,100/h);
 let uri;
 for(const k of [scale,scale/2]){
  const thumb=makeCanvas(Math.max(1,Math.round(w*k)),Math.max(1,Math.round(h*k)));
  const ctx=thumb.getContext('2d'),sx=thumb.width/w,sy=thumb.height/h;
  ctx.fillStyle='white';ctx.fillRect(0,0,thumb.width,thumb.height);
  ctx.setTransform(sx,-slope*sy,0,sy,-x*sx,-y*sy);
  ctx.drawImage(source,0,0);
  uri=thumb.toDataURL('image/jpeg',.82);
  thumb.width=1;
  if(uri.startsWith('data:image/jpeg'))break;
 }
 const uncertain=row.some(l=>l.hints.some(h=>h.reason!=='初读')||(!l.hints.length&&l.mean<.82));
 const pointsToCheck=[],terms=[];
 let focus,offset=0,lowest=.9;
 for(const part of row){
  const xx=part.box.map(point=>point[0]),left=Math.min(...xx);
  const locate=weak=>({at:offset+weak.at,char:weak.char,x:(left+(Math.max(...xx)-left)*weak.position-x)/w,choices:weak.choices});
  // A single weak word can be hidden by a high average on a long line.
  const suggestions=part.suggestions||suggestWords(part);
  terms.push(...suggestions.map(t=>({...locate(t),reason:t.reason,supported:t.supported})));
  for(const weak of part.hints){
   const point=locate(weak);
   if(weak.reason)point.reason=weak.reason;
   if(weak.choices.length${p4?'||weak.protect':''})pointsToCheck.push(point);
   if(weak.reason==='初读')continue;
   if(weak.score<lowest){lowest=weak.score;focus=point}
  }
  // A unit can look like two digits. A serial can have a confident but
  // wrong O/0 or I/1. Offer the original crop, never invent a replacement.
  for(const m of part.text.matchAll(/\d{6,}元|[A-Za-z0-9]+(?:[-_/][A-Za-z0-9]+)*/g)){
   const char=m[0],money=char.endsWith('元');
   if(!money&&(char.length<6||!/[A-Za-z]/.test(char)||!/\d/.test(char)||(char.match(/[0O1Il]/g)||[]).length<2))continue;
   const at=offset+m.index,end=at+char.length;
   if(pointsToCheck.some(p=>p.at>=at&&p.at<end&&p.choices.length))continue;
   const edges=part.stops;
   const position=edges?.length+1===part.text.length?
      ((edges[m.index-1]??0)+(edges[m.index+char.length-1]??10000))/20000:(m.index+char.length/2)/part.text.length;
   const point=locate({at:m.index,char,position,choices:[]});
   point.reason=money?'核对金额与单位':'核对编号';
   pointsToCheck.push(point);
   focus||=point;
  }
  offset+=part.text.length+(vertical?0:2);
 }
 return {uri,ratio:w/h,uncertain:uncertain||!!focus||terms.length>0,focus,points:pointsToCheck,terms,boxes,stops:row.map(line=>line.stops)};
}

${require('../ink')}
const detectLayout=(${require('./layout.cjs').toString()})(ort,unpack,sessionOptions,makeCanvas);
// Mark ink colour from strokes that contrast with both sides of the local paper.
// The editor gets positions and palette indices, never a hidden page bitmap.
function notation({width:w,height:h,data},refs){
 const d=Math.max(3,Math.round(w/170));
 const light=i=>(data[i]+2*data[i+1]+data[i+2])/4;
 for(const ref of refs){
  const ink=ref.boxes.map(([l,t,r,b])=>{
   const votes=[0,0,0,0];
   for(let y=Math.floor(h*(t*.82+b*.18));y<h*(t*.18+b*.82);y+=2){
    for(let x=Math.max(d,Math.floor(l*w));x<Math.min(w-d,r*w);x+=2){
     const k=4*(y*w+x);
     if(light(k)>195||Math.max(light(k-4*d),light(k+4*d))-light(k)<40)continue;
     const a=data[k],g=data[k+1],b=data[k+2];
     votes[b-a>26&&b-g>11?1:a-b>39&&a-g>31?2:g-a>18&&g-b>7?3:0]++;
    }
   }
   const peak=Math.max(...votes);
   return peak>=5&&peak>votes.reduce((a,b)=>a+b)*.48?votes.indexOf(peak):0;
  });
  if(ink.some(Boolean))ref.ink=ink;
 }
 refs[0].aspect=w/h;
}

// Only group an entire diagram when the detector and the scattered labels
// agree. Do not replace prose, hand-protected areas or user corrections.
function diagrams(layout,rows,text,drawings,overlaps){
 for(const hit of layout){
  const [l,t,r,b]=hit.box;
  if(hit.kind!=='image'||hit.score<.42||r-l<.38||b-t<.07||b-t>.5)continue;
  const inside=rows.map((fields,i)=>fields.every(([x,y,u,v])=>
    (x+u)/2>=l-.02&&(x+u)/2<=r+.02&&(y+v)/2>=t&&(y+v)/2<=b)?i:-1).filter(i=>i>=0);
  if(inside.length<3||inside.at(-1)-inside[0]+1!==inside.length||
     inside.some(i=>/[\u3400-\u9fff]{5}/.test(text[i]))||
     inside.filter(i=>rows[i].length>1).length<2)continue;
  const fields=inside.flatMap(i=>rows[i]);
  const x=Math.max(0,Math.min(l,...fields.map(q=>q[0]))-.005),u=Math.min(1,Math.max(r,...fields.map(q=>q[2]))+.004);
  const y=Math.max(0,Math.min(t,...fields.map(q=>q[1]))-.003),v=Math.min(1,Math.max(b,...fields.map(q=>q[3]))+.003);
  const box=[x,y,u,v];
  if(overlaps(box))continue;
  const parts=drawings.filter(({box:[a,c,d,e]})=>a>=x-.05&&d<=u+.05&&c>=y-.05&&e<=v+.05);
  if(!parts.length)continue;
  drawings=drawings.filter(f=>!parts.includes(f));
  drawings.push({box,diagram:true});
 }
 return drawings;
}

window.readPage=async function(source,allowFast=true,removeShadow=false,showPreview=!!window.ReactNativeWebView,automatic=true,protectedBoxes=[]){
 try{
  if(!allowFast)launchReader=null;
  // The desktop editor has decoded its photo. Keep its pixels without a JPEG round trip.
  let img=source;
  if(typeof source==='string'){
   img=new Image();
   img.src='data:image/jpeg;base64,'+source;
   await img.decode();
  }
  const scale=Math.min(1,1600/Math.max(img.width,img.height));
  let page=makeCanvas(Math.max(1,Math.round(img.width*scale)),Math.max(1,Math.round(img.height*scale)));
  const ctx=page.getContext('2d');
  ctx.drawImage(img,0,0,page.width,page.height);
  let input=ctx.getImageData(0,0,page.width,page.height);
  if(typeof source!=='string'){
   // The desktop can receive transparent PNG/WebP. For white lettering on
   // empty space the alpha channel itself carries the strokes.
   const px=input.data;
   let clear=0,dark=false;
   for(let i=0;i<px.length;i+=4){
    if(px[i+3]===0)clear++;
    else if(px[i+3]>127 && px[i]+px[i+1]+px[i+2]<600)dark=true;
   }
   const whiteInk=!dark && clear>px.length/8;
   for(let i=0;i<px.length;i+=4){
    if(!whiteInk && px[i+3]===255)continue;
    const opacity=px[i+3]/255;
    for(let c=i;c<i+3;c++)px[c]=255-opacity*(whiteInk?255:255-px[c]);
    px[i+3]=255;
   }
   if(removeShadow)documentInk(input,false,false);
   ctx.putImageData(input,0,0);
  }
  // Mask explicit selections before detection. The scanned page is only used for the original crops.
  const mask=([l,t,r,b])=>{
   const {data,width,height}=input;
   const x=Math.floor(l*width),end=Math.ceil(r*width),bottom=Math.ceil(b*height);
   for(let y=Math.floor(t*height);y<bottom;y++)data.fill(255,(y*width+x)*4,(y*width+end)*4);
  };
  const protectedAreas=(protectedBoxes||[]).filter(box=>Array.isArray(box)&&box.length===4&&
   box.every(n=>Number.isFinite(n)&&n>=0&&n<=1)&&box[2]>box[0]&&box[3]>box[1])
   .map(box=>({kind:'signature',manual:true,box}));
  for(const area of protectedAreas)mask(area.box);
  async function detect(){
   scratch.width=page.width;scratch.height=page.height;
   try{return await engine.det(input)}finally{scratch.width=scratch.height=1}
  }
  let boxes=await detect();
  const turn=await readingTurn(boxes,input).catch(()=>0);
  if(turn){
   boxes.length=0;
   const upright=makeCanvas(page.height,page.width),layer=upright.getContext('2d');
   turnLayer(layer,turn);
   layer.drawImage(page,0,0);
   page.width=1;
   page=upright;
   input=layer.getImageData(0,0,page.width,page.height);
   for(const area of protectedAreas){
    area.box=turnBox(area.box,turn);
    mask(area.box);
   }
   boxes=await detect();
  }
  // A tightly cropped, level text strip is already the recognizer's input.
  // Resampling it twice can clip a stroke at the top or bottom.
  if(boxes.length===1 && page.width>=3*page.height){
   const {img,box}=boxes[0],w=page.width,h=page.height;
   if(img.width>=w*.94 && img.height>=h*.7 && Math.abs(box[1][1]-box[0][1])<=h*.1){
    boxes[0]={img:input,box:[[0,0],[w,0],[w,h],[0,h]]};
   }
  }
${p3?'':String.raw`  // Try the small recognizer only after the main model confirms printed prose.
  // Short fields, numbers, or weak predictions always get the main model.
  const long=region=>region.img.width>page.width*.5 && region.img.height<page.height*.03;
  const clear=line=>line.mean>=.99 && !line.hints.length && !/\d{2}/.test(line.text) &&
    (line.text.match(/[a-zA-Z\u3400-\u9fff]/g)||[]).length>=20;`}
  const heights=boxes.filter(b=>b.img.width>=2*b.img.height).map(b=>b.img.height).sort((a,b)=>a-b);
  const handHeight=heights.length>=5?heights[heights.length>>1]:Infinity;
${p3?String.raw`  const canReview=allowFast;
  const reader=(${require('./p3-reader.cjs').toString()})(handHeight,allowFast,page.width);${p4?'\n  const verify=('+require('./p4-checks.cjs').toString()+')(allowFast,automatic);':''}
  let preview,lastUpdate=0;`:String.raw`  let probes=allowFast && boxes.filter(long).length>=12 ? 3 : 0;
  let fast=false,preview,lastUpdate=0,canReview=allowFast;
  async function smallModel(){
   if(!quick && document.getElementById('quick')){
    try{quick=await ort.InferenceSession.create(await unpack('quick'),sessionOptions)}catch{quick=null}
   }
   return quick;
  }`}
  if(showPreview && boxes.length){
   const k=Math.min(1,680/Math.max(page.width,page.height));
   const thumb=makeCanvas(Math.max(1,Math.round(page.width*k)),Math.max(1,Math.round(page.height*k)));
   thumb.getContext('2d').drawImage(page,0,0,thumb.width,thumb.height);
   preview={uri:thumb.toDataURL('image/jpeg',.85),ratio:page.width/page.height};
   thumb.width=1;
  }
  const lines=[],regions=new Map(),rejected=[],fields=[],weak=[];
  const ahead=new Map();
  for(let i=0;i<boxes.length;i++){
${p3?'   reader.prefetch(boxes,i,ahead);':String.raw`   if((helper||launchReader)&&allowFast&&boxes.length>=6){
    // Keep results in detector order and leave the adaptive printed-text
    // branch untouched. A rejected job is read again on the main session.
    for(let j=i+1;j<Math.min(boxes.length,i+5)&&ahead.size<2;j++){
     if(ahead.has(j)||ahead.has(j-1)||((fast||probes)&&long(boxes[j])))continue;
     launchReader?.();
     if(!helper)break;
     ahead.set(j,recognize(boxes[j],helper).catch(()=>null));
    }
   }`}
   if(i===0 || performance.now()-lastUpdate>450){
    const last=lines.at(-1);
    send('progress',[i,boxes.length],{preview,region:last && bounds(last.box,page)});
    preview=undefined;
    lastUpdate=performance.now();
    await new Promise(resolve=>setTimeout(resolve,16));
   }
${p3?'   let line=await reader.read(boxes[i],ahead.get(i));\n   ahead.delete(i);'+(p4?'\n   line=await verify.read(line,boxes[i]);':''):String.raw`   let line=await ahead.get(i);
   ahead.delete(i);
   if(fast && long(boxes[i])){
    try{
     const candidate=await recognize(boxes[i],quick);
     if(clear(candidate))line=candidate;
    }catch{fast=canReview=false}
   }
   if(!line)line=await recognize(boxes[i]);`}
   fields.push({box:bounds(line.box,page),text:line.text,stops:line.stops});
   // A nearly square code cell can be slightly taller than wide. Before
   // dropping a weak rotated reading, verify the same pixels upright twice.
   const {img,box}=boxes[i];
   if(img.width<img.height && img.width>=.72*img.height && line.mean<.93 && /^(?:\d{1,2}|[A-Z])$/.test(line.text)){
    const cell={img,box,upright:true};
    const a=await recognize(cell);
    if(a.mean>=.98 && /^(?:\d{2}|[A-Z]{2})$/.test(a.text) && a.text.includes(line.text)){
     const b=await recognize(cell,recognizer,1.2);
     if(b.mean>=.98 && a.text===b.text)line=a;
    }
   }
${p3?String.raw`   const shortField=hand&&/^[\u3400-\u9fff][：:][\u3400-\u9fff]{2}$/.test(line.text)&&!known(line.text.slice(-2));`:String.raw`   if(probes && long(boxes[i])){
    probes--;
    if(clear(line)){
     probes=0;
     fast=!!await smallModel();
    }
   }
   const shortField=hand&&/^[\u3400-\u9fff][：:][\u3400-\u9fff]{2}$/.test(line.text)&&!known(line.text.slice(-2));
   if(canReview && boxes[i].img.width>=boxes[i].img.height &&
      line.mean>=.68 && (shortField||line.mean<.97&&hanCount(line.text)>=4) &&
      !/\d\d|\d[.,:/-]\d|[¥￥$%]/.test(line.text.normalize('NFKC')) &&
      (hand||document.getElementById('hand'))){
    try{
     let other=await readHand(boxes[i],handHeight);
     // A dense handwritten line can include ink above or below the baseline.
     // If word coverage is ambiguous, try one different vertical margin.
     const gain=wordScore(other.text)-wordScore(line.text);
     if(img.width>=10*img.height && img.height>=handHeight && hanCount(line.text)>=24 &&
        line.hints.length>=3 && line.mean<.93 && other.mean>=.9 && gain>=0 && gain<=1){
      const h=Math.floor(img.height*(handHeight<img.height*.85 ? .90 : .81));
      const retry=await readHand(boxes[i],h).catch(()=>null);
      if(retry && retry.mean>=.93 && wordScore(retry.text)>wordScore(other.text) &&
         preferHand(line,retry))other=retry;
     }
     if(shortField){
      if(other.mean>=.8)line.peerText=other.text;
     }else if(preferHand(line,other)){
      keepPeer(other,line);
      other.suggestions=compareReadings(other,line);
      line=other;
     }else keepPeer(line,other);
    }catch{
     // A rejected session must not prevent the main model from finishing.
     await hand?.release().catch(()=>{});
     hand=null;
    }
   }
   if(!line.suggestions && canReview && line.mean>=.68 && line.hints.length>=3 && !/\d{2}/.test(line.text) &&
      (line.text.match(/[\u3400-\u9fff]/g)||[]).length>=12 && await smallModel()){
    try{
     const second=await recognize(boxes[i],quick,1.15);
     line.suggestions=compareReadings(line,second);
    }catch{fast=canReview=false}
   }`}
   if(img.width>page.width*.48&&img.height>1.5*handHeight&&
      (line.mean<.68||line.mean<.82&&/^[\u3400-\u9fff]{1,3}$/.test(line.text)))weak.push(line);
   if(line.text && line.mean>=.68)lines.push(line);
   else rejected.push(bounds(line.box,page));
   if(canReview&&line.mean>=.68&&(shortField${p4?'||line.checkGap':''}||(line.pool.length||line.extra)&&hanCount(line.text)>=5))
    regions.set(line,boxes[i]);
   boxes[i]=null;
  }
  const signatures=${require('./signatures.cjs').toString()};
  const overlaps=([x,y,u,v])=>protectedAreas.some(({box:[l,t,r,b]})=>x<r&&u>l&&y<b&&v>t);
  for(const box of signatures(input,fields)){
   if(overlaps(box))continue;
   protectedAreas.push({kind:'signature',box});
   mask(box);
  }
  const proof=protectedAreas.length?makeCanvas(page.width,page.height):page;
  if(protectedAreas.length){
   proof.getContext('2d').putImageData(input,0,0);
   const hidden=([x,y,u,v])=>protectedAreas.some(({box:[l,t,r,b]})=>
    (x+u)/2>=l&&(x+u)/2<=r&&(y+v)/2>=t&&(y+v)/2<=b);
   for(let i=lines.length-1;i>=0;i--)if(hidden(bounds(lines[i].box,page))){
    regions.delete(lines[i]);
    lines.splice(i,1);
   }
   for(let i=rejected.length-1;i>=0;i--)if(hidden(rejected[i]))rejected.splice(i,1);
  }
  if(canReview&&Number.isFinite(handHeight)){
   try{await recoverRows(proof,lines,regions,rejected,weak,overlaps)}catch{ /* Keep the first pass. */ }
  }
  const ordered=order(lines,page.width,page.height);
  const vertical=verticalColumns(ordered);
  const rows=vertical?ordered[0].map((_,j)=>ordered.map(row=>row[j])).reverse():
   captions(ordered,page.width,rejected,page);
  const fragments=new Map();
  if(automatic&&!vertical)for(let i=rows.length-1;i>=0;i--){
   if(!clippedLine(rows[i],rows[i-1])&&!clippedLine(rows[i],rows[i+1]))continue;
   const [line]=rows[i],box=bounds(line.box,page);
   if(overlaps(box))continue;
   const {uri,ratio}=reference(proof,rows[i],[box],false);
   fragments.set(box,{fragment:line.text,proof:{uri,ratio,boxes:[box],turn}});
   rejected.push(box);
   regions.delete(line);
   rows.splice(i,1);
  }
  const transcript=()=>rows.map(row=>row.map(l=>l.text).join(vertical?'':'  ')).join('\n');
  const text=transcript();
  for(const row of rows)for(const line of row){
   // A date or a title only protects its own span. Other words on the same
   // line still benefit from a second reading.
   const spans=[...line.text.matchAll(protectedText)];
   const protectedAt=i=>spans.some(m=>i>=m.index&&i<m.index+m[0].length)||
    /[A-Za-z0-9¥￥$%]/.test(line.text.slice(Math.max(0,i-1),i+2).normalize('NFKC'))||
    words.nameAt(line.text,i);
   line.suggestions=reviewContext(line,text).filter(p=>
    ![...p.char].some((c,k)=>c!==p.choices[0][k]&&protectedAt(p.at+k)));
   if(automatic&&!vertical&&line.prefix?.circle&&/^[1-9][\u3400-\u9fff]{4}/.test(line.text)){
    const alt=line.pool.find(a=>a.at===1&&a.score<.6&&a.choices[0][1]>=.35);
    if(alt){
     const ch=alt.choices[0][0],char=line.text[1];
     if(words.has(ch+line.text[2])&&!words.has(line.text.slice(1,3))&&
        !words.nameAt(line.text,1)&&!words.nameAt(ch+line.text.slice(2),0))
      line.prefix.lead={ch,char,position:alt.position};
    }
   }
   line.pool=line.pool.filter(a=>!protectedAt(a.at));
   if(line.extra)line.extra=line.extra.filter(a=>!protectedAt(a.at));
  }
  const rowBoxes=rows.map(row=>row.map(line=>bounds(line.box,page)));
  const single=new Set();
  rows.forEach((row,i)=>{
   if(row.length!==1)return;
   // Smaller marks inside a neighbouring line may be stray strokes.
   const [x,y,r,b]=rowBoxes[i][0];
   const nested=([l,t,u,v])=>(b-y)*3<v-t&&(r-x)*3<u-l&&x>=l&&r<=u&&
    Math.min(v,b)-Math.max(t,y)>(b-y)/2;
   if(!rowBoxes[i-1]?.some(nested)&&!rowBoxes[i+1]?.some(nested))single.add(row[0]);
  });
  // Bound inference for very dense pages and process the least certain first.
  const tasks=[];
  for(const line of regions.keys()){
   if(!single.has(line)||line.stops?.length!==line.text.length-1)continue;
   for(const a of line.extra||[])tasks.push({line,a});
   for(const a of line.pool){
    if(a.join||a.score<.95&&(a.score<.8||a.choices[0][1]>=.02)||
       a.score>=.95&&words.retry(line.text,a))tasks.push({line,a});
   }
  }
  // Give proposed edits a context check before spending the remaining budget.
  for(const task of tasks)task.proposed=!!task.a.join||words.phrase(task.line.text,task.a)||task.line.suggestions.some(p=>
   task.a.at>=p.at&&task.a.at<p.at+p.char.length&&p.choices[0][task.a.at-p.at]!==task.line.text[task.a.at]);
  tasks.sort((x,y)=>Number(y.proposed)-Number(x.proposed)||x.a.score-y.a.score);
  const count=Math.min(80,tasks.length);
  for(let i=0;i<count;i++){
   const {line,a}=tasks[i];
   if(!i||performance.now()-lastUpdate>450){
    send('progress',[i+1,count],{checking:true,context:true,region:bounds(line.box,page),snippet:line.text});
    lastUpdate=performance.now();
    await new Promise(resolve=>setTimeout(resolve,16));
   }
   try{await words.review(line,a,text)}catch{break} // Preserve the initial reading on low-memory devices.
  }
  for(const line of regions.keys()){
   // Extra candidates are optional. A failed lookup cannot discard the page.
   if(single.has(line))try{words.recover(line,text)}catch{ /* Keep the other suggestions. */ }
   line.suggestions.sort((a,b)=>a.at-b.at);
  }
  const checks=[],particle=/^[的地得了着过]$/;
  for(const [line,region] of regions){
   const terms=toVerify(line);
   const gap=single.has(line)?wideGap(line):undefined;
   const end=single.has(line)?captionEnd(line,region.img):undefined;
   if(end||gap!=null||terms.length||(single.has(line)&&(line.prefix?.lead||shortReads(line).length))){
    // Only pre-read lines that require a full second vote regardless of
    // what the short crops say. Conditional retries stay on demand.
    const cropFirst=single.has(line)&&terms.every(({reason,context:c,char})=>
     reason==='上下文建议'&&c&&!particle.test(char)&&
     (c.visual<.06||c.lm>=.025||c.repeated));
    checks.push({line,region,terms,gap,end,cropFirst});
   }
  }
  // Subcolumns can be read independently without treating their neighbours
  // as one sentence. Reuse the already loaded handwriting model, cap work per page.
  const fixed=[],splits=[];
  if(hand&&canReview&&!vertical)for(const [line,{img}] of regions){
   splits.push(...splitChecks(line,img));
   if(line.stops?.length!==line.text.length-1||!line.peerText)continue;
   for(const item of words.fixedTerms(line,text))fixed.push({line,img,item,text:line.text});
  }
  regions.clear();
  for(const [i,{line,region,terms,gap,end,cropFirst,vote}] of checks.entries()){
   const next=checks[i+1];
   if(helper&&allowFast&&next?.terms.length&&!next.cropFirst)
    next.vote=recognize(next.region,helper,.85,true).catch(()=>null);
   send('progress',[i+1,checks.length],{checking:true,region:bounds(line.box,page),snippet:line.text});
   // Let the browser paint the current line and handle cancellation before inference.
   await new Promise(resolve=>setTimeout(resolve,16));
   try{
    if(!cropFirst&&terms.length)verifyWords(line,terms,await vote||await recognize(region,recognizer,.85,true));
    if(single.has(line)){
     for(const p of shortReads(line)){
      // A short crop loses sentence structure. An isolated particle can
      // change the whole sentence, so retain it for manual review.
      if(particle.test(p.char)&&p.choices[0].length===1){
       delete p.supported;
       // Keep the raw letter choices, but don't recommend a lone weak alternative.
       if(!particle.test(p.choices[0])&&p.reason!=='笔画复核'&&!p.context?.peer&&!p.context?.repeated&&
          (p.context?.lm??0)<.5&&line.pool.some(a=>a.at===p.at&&a.score>=.5&&a.score>=2*a.choices[0][1]))p.weak=true;
       continue;
      }
      await checkCrop(line,region.img,p);
     }
     if(cropFirst&&terms.some(p=>!p.agreed&&!p.context.provisional))
      verifyWords(line,terms,await recognize(region,recognizer,.85,true));
     if(gap!=null)await checkGap(line,region.img,gap,text).catch(()=>{});
     if(end)await checkCaption(line,region.img,end,text).catch(()=>{});
     if(automatic)applyReadings(line);
     else for(const p of line.suggestions)if(p.agreed){
      p.supported=true;
      p.reason='笔画复核';
     }
    }
   }catch{break} // Optional review cannot invalidate a successful first pass.
  }
  fixed.sort((a,b)=>b.item.visual-a.item.visual);
  for(const {line,img,item,text:initial} of fixed.slice(0,6)){
   if(line.text!==initial)continue;
   try{await verifyFixed(line,img,item,automatic)}catch{ /* Keep the original reading. */ }
  }
  // Limit the extra passes on dense pages. Work backwards so a restored
  // prefix cannot invalidate later offsets.
  for(const job of splits.slice(0,6).sort((a,b)=>b.at-a.at)){
   try{await verifySplit(job,automatic)}catch{ /* Keep the original reading. */ }
  }
  if(automatic&&!vertical){
   listMarkers(rows,rowBoxes,single);
   for(const {line,region} of checks)if(line.prefix?.lead&&single.has(line))
    await checkHeading(line,region.img,rows).catch(()=>{});
  }
  // Follow an established Chinese sentence-ending convention. Keep the
  // original mark available in the review list and in suggestions-only mode.
  if(automatic && [...single].filter(l=>/[\u3400-\u9fff]。$/.test(l.text)).length>=2){
   for(const line of single){
    if(!/[\u3400-\u9fff]{3}\.$/.test(line.text)||/[A-Za-z$¥￥%]/.test(line.text))continue;
    const at=line.text.length-1;
    line.text=line.text.slice(0,at)+'。';
    line.hints=line.hints.filter(p=>p.at!==at);
    line.hints.push({at,char:'。',choices:['.'],reason:'初读',position:((line.stops?.at(-1)??9700)+10000)/20000});
   }
  }
${p4?'  if(!vertical)verify.finish(rows);\n':''}  const refs=rows.map((row,i)=>{
   // Discard extra language-only guesses when the photograph did not confirm them.
   for(const line of row)line.suggestions=line.suggestions.filter(p=>
    p.agreed||(!p.context?.provisional&&(!p.weak||p.supported)));
   const ref=reference(proof,row,rowBoxes[i],vertical);
   if(vertical)ref.vertical=true;
   if(turn)ref.turn=turn;
   if(row.length===1&&!single.has(row[0])){
    ref.fragment=ref.uncertain=true;
    for(const term of ref.terms)delete term.supported;
   }
   return ref;
  });
  const areas=rejected.filter(([l,t,r,b])=>r>l&&b>t)
   .sort((a,b)=>a[1]-b[1]||a[0]-b[0])
   .map(box=>({...locateArea(box,rowBoxes,page.width/page.height),...fragments.get(box)}));
  // Negative row indices address reviewed fragments in the original area list.
  areas.forEach((area,i)=>{if(area.proof)area.proof.sourceRow=-1-i});
  // Region Review shows the original, unrotated scan.
  if(turn)for(const area of areas){
   area.box=turnBox(area.box,-turn);
   area.ratio=1/area.ratio;
  }
  // Keep the scanned pixels, including ink and colour, separate from OCR guesses.
  const standalone=[];
  const findFigures=${require('./figures.cjs').toString()};
  const textRows=transcript().split('\n');
  let drawings=[];
  try{drawings=findFigures(input,rowBoxes).filter(f=>!overlaps(f.box))}catch{ /* Optional artwork. */ }
  if(refs.length){
   notation(input,refs);
   if(allowFast)try{
    refs[0].layout=await detectLayout(proof);
    drawings=diagrams(refs[0].layout,rowBoxes,textRows,drawings,overlaps);
   }catch{ /* The coordinate layout remains available with no layout model. */ }
  }
  for(const figure of [...protectedAreas,...drawings].sort((a,b)=>a.box[1]-b.box[1]||a.box[0]-b.box[0])){
    const [l,t,r,b]=figure.box;
    const inside=fields=>fields.every(([x,y,u,v])=>x>=l-.008&&u<=r+.008&&(y+v)/2>=t&&(y+v)/2<=b);
    let index=rowBoxes.findIndex(inside);
    if(index<0)index=rowBoxes.findIndex(fields=>fields.some(([,y,,v])=>(y+v)/2>=t));
    const after=index<0;
    if(after)index=Math.max(0,refs.length-1);
    const embedded=[];
    if(!figure.kind)for(let i=index;i<refs.length&&inside(rowBoxes[i]);i++)embedded.push(textRows[i]);
    const original=figure.kind==='signature'?img:page;
    const rotate=figure.kind==='signature'?turn:0;
    const [x,y,u,v]=rotate?turnBox(figure.box,-turn):figure.box;
    const w=(u-x)*original.width,h=(v-y)*original.height,k=Math.min(1,(figure.kind?1600:1200)/Math.max(w,h));
    const crop=makeCanvas(Math.max(1,Math.round((rotate?h:w)*k)),Math.max(1,Math.round((rotate?w:h)*k)));
    const {width,height}=crop;
    const layer=crop.getContext('2d');
    layer.fillStyle='white';layer.fillRect(0,0,width,height);
    turnLayer(layer,rotate);
    layer.drawImage(original,x*original.width,y*original.height,w,h,0,0,rotate?height:width,rotate?width:height);
    const uri=crop.toDataURL('image/jpeg',.94);
    crop.width=1;
    const dest=refs.length?(refs[index].figures??=[]):standalone;
    if(uri.startsWith('data:image/jpeg'))dest.push({...figure,turn,uri,width,height,pageRatio:page.width/page.height,embedded,after:after&&refs.length>0});
    else if(figure.kind)throw Error('Signature could not be preserved');
  }
  proof.width=1;
  send('text',transcript(),{refs,omitted:rejected.length>0,areas,standalone});
  page.width=1;
 }catch{send('error','此页识别失败，请检查文档清晰度和文字方向。')}
};
init().catch(()=>send('error','无法启动本地文字识别引擎，请重新打开文档。'));
</script>`;

fs.mkdirSync(target,{recursive:true});
fs.writeFileSync(path.join(target, 'ocr.html'), html);
