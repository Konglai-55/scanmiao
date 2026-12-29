/* global makeCanvas, slanted, recognize, readHand, words */
// Invoked inside the offline reader. A rejected formula is never inserted
// into the transcript. Only retain anchored search hits for a user lookup.
module.exports=async function readGaps(source,page,gaps,areas,rows,refs,policy){
 const scale=source.width/page.width;
 const han=/^[\u3400-\u9fff]+$/;
 function crop({box:[a,b],width,height}){
  const w=Math.round(width*scale),h=Math.round(height*scale);
  if(w<16||h<9||w>1800||h>300||b[0]<=a[0])return;
  const ctx=makeCanvas(w,h).getContext('2d');
  ctx.rotate(-Math.atan((b[1]-a[1])/(b[0]-a[0])));
  ctx.drawImage(source,-scale*a[0],-scale*a[1]);
  const img=ctx.getImageData(0,0,w,h);
  ctx.canvas.width=1;
  return img;
 }
 // For a wide first cell next to an equation, compare only the first
 // Han word. Ignore the models' readings of operators and digits.
 const verified=new Set(),waiting=[];
 let heads=2,checks=4;
 for(let i=0;heads && i<rows.length;i++){
  const row=rows[i],line=row.find(l=>gaps.has(l)),entry=gaps.get(line);
  if(!entry||refs[i].fragment||refs[i].figures?.length||policy.hasLabel(row))continue;
  if(!han.test(line.text)){
   const ref=refs[i],cell=ref.inkCells?.[row.indexOf(line)];
   if(!cell||/[¥￥$€]|[票款税账签]|[0-9年月日元亿万]{5,}/.test(line.text))continue;
   const [at,,l,r]=cell;
   if(ref.terms.some(t=>t.at<at+2 && t.at+t.char.length>at)||
      ref.points.some(p=>p.at<at+2 && p.at>=at && p.reason==='初读'))continue;
   const img=crop(entry);
   if(!img)continue;
   heads--;
   const doubled=line.text[0]===line.text[1];
   const sub=doubled?slanted(img,0,img.width,.82,0):img;
   const ink=await readHand({img:sub},Infinity);
   const word=ink.text.slice(0,2),count=doubled?2:1;
   if(ink.mean<.8||word.length!==2||!han.test(word)||!words.tag(word)||
      !ink.text.startsWith(word+line.text[count]) || word===line.text.slice(0,2))continue;
   if(doubled){
    const small=await recognize({img:sub},undefined,1.2,true);
    if(small.mean<.8||!small.text.startsWith(word+line.text[2])||ink.confidence[0]<.85||ink.confidence[1]<.85)continue;
    verified.add(word);
   }else if(word[1]!==line.text[0]||ink.confidence[1]<.85)continue;
   const x=(l+(r-l)*line.stops[count-1]/20000)/10000;
   waiting.push({ref,p:{at,char:line.text.slice(0,count),x,choices:[word],reason:'原图复读'}});
   continue;
  }
  if(row.length!==1||refs[i].terms.length||refs[i].points.length||policy.sensitive(line.text))continue;
  const img=crop(entry);
  if(!img)continue;
  heads--;
  const small=await recognize({img},undefined,1,true);
  const word=small.text.slice(0,2);
  if(small.mean<.8||!han.test(small.text)||small.text.slice(1)!==line.text||!words.tag(word))continue;
  const hand=await readHand({img},Infinity);
  if(hand.mean<.8||!hand.text.endsWith(small.text))continue;
  refs[i].terms.push({at:0,char:line.text[0],choices:[word],x:line.stops[0]/20000,reason:'疑似漏字'});
  refs[i].uncertain=true;
 }
 for(const {ref,p} of waiting)if(verified.has(p.choices[0])){
  ref.terms.push(p);ref.terms.sort((a,b)=>a.at-b.at);ref.uncertain=true;
 }
 for(const area of areas){
  const region=gaps.get(area.box);
  if(!region||area.proof||!rows[area.row]||policy.hasLabel(rows[area.row]))continue;
  const {reads}=region;
  const sensitive=r=>policy.hasLabel([r])||/[¥￥$€%]|[签款税票章]|[0-9.]+\s*[年月日元万亿号角分]|[0-9]{5}/.test(r.text.normalize('NFKC'));
  if(reads.some(sensitive))continue;
  // Prefer the original pixels when the detector put an equation and a
  // phrase in one strip. Cap extra model passes even on dense pages.
  let retry;
  if(checks && reads.some(r=>/[\u3400-\u9fff]{3}/.test(r.text)&&/[a-z0-9=]/i.test(r.text))){
   const img=crop(region);
   if(img){
    checks--;
    retry=await recognize({img:slanted(img,0,img.width,.82,0)},undefined,1.2,true);
    if(sensitive(retry))continue;
   }
  }
  const hits=new Map();
  for(const r of retry?[retry,...reads]:reads){
   const {text,confidence,stops}=r;
   if(stops?.length!==text.length-1||confidence?.length!==text.length)continue;
   for(const run of text.matchAll(/[\u3400-\u9fff]{2,}/g)){
    const end=run.index+run[0].length;
    for(let i=run.index;i<end-1;i++){
     function keep(word,weak){
      const left=stops[i-1]??0,right=stops[i+word.length-1]??10000;
      if(right<=left||!words.tag(word)||hits.has(word)&&(!hits.get(word)[3]||weak))return;
      hits.set(word,[word,left,right,weak]);
     }
     for(let j=i+2;j<=Math.min(i+8,end);j++){
      const word=text.slice(i,j),c=Math.min(...confidence.slice(i,j));
      if(c>=.86 || r===retry&&c>=.4&&reads.some(q=>q.text.includes(word)))keep(word,false);
     }
     // A runner-up is only searchable with an independent exact instance.
     for(const p of r.pool||[]){
      if(p.at<i||p.at>=i+5||p.score>=.6)continue;
      const alt=p.choices[0];
      if(!(alt?.[1]>=(r===retry ? .08 : .15))||!han.test(alt[0]))continue;
      for(let j=Math.max(i+2,p.at+1);j<=Math.min(i+5,end);j++){
       if(confidence.slice(i,j).every((c,k)=>k+i===p.at||c>=.8)){
        keep(text.slice(i,p.at)+alt[0]+text.slice(p.at+1,j),true);
       }
      }
     }
    }
   }
  }
  if(!hits.size)continue;
  const [l,t,u,v]=area.box,w=page.width*(u-l),h=page.height*(v-t);
  const k=Math.min(1,720/w,82/h);
  const ctx=makeCanvas(Math.max(1,Math.round(w*k)),Math.max(1,Math.round(h*k))).getContext('2d');
  ctx.drawImage(page,page.width*l,page.height*t,w,h,0,0,ctx.canvas.width,ctx.canvas.height);
  const uri=ctx.canvas.toDataURL('image/jpeg',.82);
  ctx.canvas.width=1;
  if(!uri.startsWith('data:image/jpeg'))continue;
  area.rescue=[...hits.values()];
  area.proof={uri,ratio:w/h,boxes:[area.box]};
 }
};