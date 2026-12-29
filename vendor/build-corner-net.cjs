// Run with node build-corner-net.cjs [scanic-package-dir] [scanic-ml-package-dir] [output.json].
// Both directories are unpacked npm tarballs; this script never downloads anything.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const base=path.resolve(__dirname,'../node_modules');
const [pkg=base+'/scanic',weights=base+'/scanic-ml',out=__dirname+'/corner-net.json']=process.argv.slice(2);
for(const [dir,version] of [[pkg,'2.0.0'],[weights,'0.3.0']]){
 const p=JSON.parse(fs.readFileSync(path.join(dir,'package.json'),'utf8'));
 assert.equal(p.version,version);assert.equal(p.license,'MIT');
}
const mod=fs.readFileSync(path.join(pkg,'dist/scanic-wasm_nn_st_simd_base64.js'),'utf8').match(/"([A-Za-z0-9+/=]+)"/)[1];
const model=fs.readFileSync(path.join(weights,'dist/doccornernet_lean.bin'));
assert(WebAssembly.validate(Buffer.from(mod,'base64')));assert.equal(model.length,1736228);
const license=fs.readFileSync(path.join(pkg,'LICENSE'),'utf8');
const script=`/* Scanic 2.0.0, scanic-ml 0.3.0 (https://github.com/marquaye/scanic)
DocCornerNet architecture (https://github.com/mapo80/DocCornerNet-CoordClass), Copyright (c) 2024
${license}*/
(()=>{
 let engine;
 function bytes(s){
  if(Uint8Array.fromBase64)return Uint8Array.fromBase64(s);
  const raw=atob(s),data=new Uint8Array(raw.length);
  for(let i=0;i<raw.length;i++)data[i]=raw.charCodeAt(i);
  return data;
 }
 async function init(){
  const {instance}=await WebAssembly.instantiate(bytes('${mod}'),{});
  const nn=instance.exports,offset=nn.init(),weights=bytes('${model.toString('base64')}');
  if(nn.weights_len()*4!==weights.length)return null;
  new Uint8Array(nn.memory.buffer,offset,weights.length).set(weights);
  const c=document.createElement('canvas');
  c.width=c.height=224;
  const ctx=c.getContext('2d',{willReadFrequently:true});
  ctx.imageSmoothingQuality='medium';
  return {nn,ctx};
 }
 window.cornerNet=async canvas=>{
  if(!canvas?.width||!canvas.height)return null;
  if(!engine)engine=init().catch(()=>null);
  const ready=await engine;
  if(!ready)return null;
  const {nn,ctx}=ready;
  ctx.clearRect(0,0,224,224);
  ctx.drawImage(canvas,0,0,224,224);
  new Uint8Array(nn.memory.buffer,nn.rgba_ptr(),224*224*4).set(ctx.getImageData(0,0,224,224).data);
  nn.run_rgba();
  const values=new Float32Array(nn.memory.buffer,nn.output_ptr(),9);
  if(!values.every(Number.isFinite))return null;
  const corners={};
  for(const [i,key] of ['topLeft','topRight','bottomRight','bottomLeft'].entries()){
   corners[key]={x:values[2*i]*canvas.width,y:values[2*i+1]*canvas.height};
  }
  return {corners,score:1/(1+Math.exp(-values[8]))};
 };
})();
`;
assert(!/<\/script|import\(|fetch\(/i.test(script));
fs.writeFileSync(out,JSON.stringify({script}));
console.log(out,fs.statSync(out).size);
