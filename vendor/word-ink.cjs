// Compact per-glyph evidence on the existing proof strip. Keep block offsets
// in UTF-16, as used by TextReader. Never join terms across column separators.
module.exports=function wordInk(canvas,row,x,width,tag){
 if(!row.some(l=>l.stops?.length))return;
 const {width:w,height:h}=canvas;
 const pixels=canvas.getContext('2d').getImageData(0,0,w,h).data;
 const gray=new Uint8Array(w*h);
 for(let i=0;i<gray.length;i++)gray[i]=(pixels[4*i]+2*pixels[4*i+1]+pixels[4*i+2])>>2;
 function key(l,r){
  if(r-l<7||h<9||r-l>2*h)return null;
  let lo=255,hi=0;
  for(let y=0;y<h;y++)for(let u=l;u<r;u++){
   const g=gray[y*w+u];lo=Math.min(lo,g);hi=Math.max(hi,g);
  }
  if(hi-lo<48)return null;
  const cutoff=hi-(hi-lo)*.32;
  let a=r,b=l,c=h,d=0,n=0;
  for(let y=0;y<h;y++)for(let u=l;u<r;u++)if(gray[y*w+u]<cutoff){
   a=Math.min(a,u);b=Math.max(b,u);c=Math.min(c,y);d=Math.max(d,y);n++;
  }
  if(b-a<4||d-c<6||n<12||n>(r-l)*h*.65)return null;
  const bins=new Float32Array(64);
  for(let y=c;y<=d;y++)for(let u=a;u<=b;u++){
   const dark=cutoff-gray[y*w+u];
   if(dark>0)bins[Math.floor((y-c)*8/(d-c+1))*8+Math.floor((u-a)*8/(b-a+1))]+=dark;
  }
  const peak=Math.max(...bins);
  return Array.from(bins,v=>String.fromCharCode(65+Math.round(15*v/peak))).join('');
 }
 const inkKeys=[],spans=[],cells=[],alternates=[],locks=[];
 let offset=0;
 for(const {text,stops,box,pool} of row){
  const xs=box.map(p=>p[0]),left=Math.min(...xs),span=Math.max(...xs)-left;
  const pos=k=>Math.max(0,Math.min(1,(left+span*k/10000-x)/width));
  if(stops?.length===text.length-1 && stops.length && span>0 &&
    stops.every((v,j)=>v>(stops[j-1]??0)&&v<10000)){
   cells.push([offset,text.length,Math.round(10000*pos(0)),Math.round(10000*pos(10000))]);
   for(const run of text.matchAll(/[\u3400-\u9fff]+/g)){
    const end=run.index+run[0].length;
    for(let i=run.index;i<end;i++){
     inkKeys[offset+i]=key(Math.round(w*pos(stops[i-1]??0)),Math.round(w*pos(stops[i]??10000)));
     // Preserve strong complete terms already visible in the original.
     // The packed lexicon stays in the OCR WebView.
     for(let j=Math.min(end,i+8);j>=i+2;j--){
      const value=tag(text.slice(i,j));
      if(!value || (j===i+2 && (value&48)<32 && (value&15)<5))continue;
      spans.push([offset+i,offset+j]);
      break;
     }
    }
   }
   // Keep visually plausible alternatives even if a two-character language
   // guess hid them. Only a corroborated manuscript search can use these.
   for(const {at,score,choices} of pool||[]){
    if(score>=.8 && !choices.some(([,v])=>v>=.06))locks.push(offset+at);
    if(score>=.7 || !text[at])continue;
    const alts=choices.filter(([ch,v])=>v>=.035 && (
     (at && tag(text[at-1]+ch)) || (at+1<text.length && tag(ch+text[at+1]))));
    if(alts.length)alternates.push([offset+at,alts.map(a=>a[0]).join('')]);
   }
  }else cells.push(null);
  offset+=text.length+2;
 }
 if(!inkKeys.length)return;
 return {inkKeys,inkLocks:locks.length?locks:undefined,wordSpans:spans.length?spans:undefined,inkCells:row.length>1?cells:undefined,
   inkAlternates:alternates.length?alternates:undefined};
};