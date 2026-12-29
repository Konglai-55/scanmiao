// Embedded by build-ocr.cjs inside the offline WebView. State is per page.
module.exports=function pageReader(height,enabled,width){
 const stats=window.p3stats={boxes:0,direct:0,hand:0,small:0,mixed:0,handPasses:0,smallPasses:0,errors:0};
 const han=/[\u3400-\u9fff]/,latin=/[a-z]{2}/i;
 const sensitive=s=>/\d{2}|\d[.,:/-]\d|[¥￥$%€£]/.test(s.normalize('NFKC'))||!!s.match(protectedText);
 // Prose-sized lines can go straight to the handwriting model. Small sorts
 // narrow labels, codes and mixed-script cells before a possible second pass.
 const prose=({img})=>enabled&&img.width>=width*.43&&img.width>=7*img.height;
 function prefetch(boxes,i,ahead){
  if(!enabled||boxes.length<6||(!helper&&!launchReader))return;
  for(let j=i+1;j<Math.min(i+5,boxes.length)&&ahead.size<2;j++){
   if(ahead.has(j)||ahead.has(j-1)||prose(boxes[j]))continue;
   launchReader?.();
   if(!helper)return;
   ahead.set(j,recognize(boxes[j],helper).catch(()=>null));
  }
 }
 async function ink(region){
  if(!enabled||(!hand&&!document.getElementById('hand')))return null;
  try{
   stats.handPasses++;
   return await readHand(region,height);
  }catch{
   stats.errors++;
   enabled=false;
   await hand?.release().catch(()=>{});
   hand=null;
   return null;
  }
 }
 // Small keeps the Latin prefix (including spaces). Hand supplies the Han
 // suffix. Only join at matching physical boundaries; preserve review offsets.
 function combine(a,b){
  const first=a.text.search(han),second=b.text.search(han);
  if(first<1||second<1||a.stops?.length!==a.text.length-1||b.stops?.length!==b.text.length-1)return;
  const left=a.text.slice(0,first),right=b.text.slice(second);
  if(!latin.test(left)||!latin.test(b.text.slice(0,second))||hanCount(right)<2||
     /[a-zA-Z\d]/.test(right+a.text.slice(first))||Math.abs(hanCount(right)-hanCount(a.text))>1)return;
  const x=a.stops[first-1],y=b.stops[second-1];
  if(Math.abs(x-y)>1450||Math.min(x,y)<1800)return;
  const stops=a.stops.slice(0,first-1).concat([Math.round((x+y)/2)],b.stops.slice(second));
  if(stops.some((v,i)=>i&&v<=stops[i-1]))return;
  const merge=k=>a[k].filter(q=>q.at<first).concat(b[k].filter(q=>q.at>=second).map(q=>({...q,at:q.at+first-second})));
  return {box:a.box,text:left+right,mean:(a.mean*x+b.mean*(10000-x))/10000,
          stops,pool:merge('pool'),hints:merge('hints'),prefix:a.prefix};
 }
 async function read(region,queued){
  stats.boxes++;
  let primary;
  if(prose(region)){
   stats.direct++;
   primary=await ink(region);
   if(primary&&primary.mean>=.84&&hanCount(primary.text)>=3&&
      !latin.test(primary.text)&&!sensitive(primary.text)){
    stats.hand++;
    return primary;
   }
  }
  stats.smallPasses++;
  const small=await queued||await recognize(region);
  const s=small.text,n=hanCount(s);
  const useSmall=()=>{stats.small++;return small};
  if(!enabled||region.img.width<region.img.height||sensitive(s))return useSmall();
  if(!primary){
   if((small.mean>=.68&&!n)||(small.mean>=.985&&!small.hints.length)||
      (n<2&&small.mean>=.85&&!latin.test(s))||region.img.width<1.3*region.img.height)return useSmall();
   primary=await ink(region);
  }
  if(!primary||primary.mean<.68||!han.test(primary.text)||sensitive(primary.text))return useSmall();
  const h=hanCount(primary.text);
  if(latin.test(s)&&small.mean>=.68){
   const mixed=combine(small,primary);
   if(!mixed)return useSmall();
   stats.mixed++;
   return mixed;
  }
  // Hand is the default for Chinese. Reject implausible coverage or a
  // conflicting field, without making Small's confidence the winning score.
  if((latin.test(primary.text)&&n>=2)||h*2<n||
     (small.mean>=.94&&primary.mean<.80&&wordScore(s)>wordScore(primary.text))||
     (small.mean>=.68&&s.match(/\d/g)?.join('')!==primary.text.match(/\d/g)?.join('')))return useSmall();
  keepPeer(primary,small);
  primary.suggestions=compareReadings(primary,small);
  stats.hand++;
  return primary;
 }
 return {read,prefetch};
};
