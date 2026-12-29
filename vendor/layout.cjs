// PP-DocLayout-S (PicoDet), PaddlePaddle, 480px RGB. The exported graph
// rescales its boxes. A unit scale keeps them in the 480px coordinate space.
module.exports = function layoutModel(ort,unpack,options,makeCanvas){
 const labels='paragraph_title image text number abstract content figure_title formula table table_title reference doc_title footnote header algorithm footer seal chart_title chart formula_number header_image footer_image aside_text'.split(' ');
 let model;
 return async function detectLayout(page){
  if(!model)model=await ort.InferenceSession.create(await unpack('layout'),options);
  const side=480,n=side*side;
  const canvas=makeCanvas(side,side),ctx=canvas.getContext('2d');
  ctx.drawImage(page,0,0,side,side);
  const rgb=ctx.getImageData(0,0,side,side).data;
  canvas.width=1;
  const data=new Float32Array(3*n);
  for(let i=0,p=0;i<n;i++,p+=4){
   data[i]=(rgb[p]/255-.485)/.229;
   data[i+n]=(rgb[p+1]/255-.456)/.224;
   data[i+2*n]=(rgb[p+2]/255-.406)/.225;
  }
  const image=new ort.Tensor('float32',data,[1,3,side,side]);
  const scale=new ort.Tensor('float32',Float32Array.of(1,1),[1,2]);
  let out;
  try{
   out=await model.run({image,scale_factor:scale});
   const [boxes,count]=model.outputNames.map(name=>out[name].data);
   const regions=[];
   for(let i=0;i<Math.min(Number(count[0]),boxes.length/6);i++){
    const k=i*6,kind=labels[boxes[k]],score=boxes[k+1];
    if(!kind||score<.3)continue;
    const box=Array.from(boxes.subarray(k+2,k+6),v=>Math.min(1,Math.max(0,Math.round(v*10000/side)/10000)));
    const [x,y,u,v]=box;
    if(u>x&&v>y&&(u-x)*(v-y)<.8)regions.push({kind,score:Math.round(score*1000)/1000,box});
   }
   return regions;
  }finally{
   image.dispose();
   scale.dispose();
   if(out)for(const value of Object.values(out))value.dispose();
  }
 };
};

