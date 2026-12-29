// Only a committed capture needs the full image, previews stay at 600 px.
const { script } = require('./vendor/scanic.json');

module.exports = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; script-src 'unsafe-inline' 'wasm-unsafe-eval'; worker-src blob:">
<script>${script}</script>
<script>${require('./vendor/corner-net.json').script}</script>
<script>
${require('./paper')}
const post=value=>window.ReactNativeWebView.postMessage(JSON.stringify(value));
const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d',{willReadFrequently:true});
async function decode(jpeg){
 const image=new Image();
 image.src='data:image/jpeg;base64,'+jpeg;
 await image.decode();
 return image;
}
const points=(c,im)=>[c.topLeft,c.topRight,c.bottomRight,c.bottomLeft].map(p=>[p.x/im.width,p.y/im.height]);
// Sample inside the four edges. A textured table can look sharp even when
// the text is blurred. Keep only 16 x 20 local stroke strengths for matching.
function inspectPaper(p,w,h,corners,channel=1,interior=false,checkText=false){
 const [a,b,c,d]=corners;
 const bins=new Uint32Array(320);
 let red=0,blue=0,light=0,lap=0,edge=0,ink=0,strokes=0;
 for(let y=0;y<160;y++){
  const v=.035+.93*(y+.5)/160;
  const x0=a[0]*(1-v)+d[0]*v,x1=b[0]*(1-v)+c[0]*v;
  const y0=a[1]*(1-v)+d[1]*v,y1=b[1]*(1-v)+c[1]*v;
  for(let x=0;x<128;x++){
   const u=.035+.93*(x+.5)/128;
   const i=4*(Math.round((x0+(x1-x0)*u)*w)+w*Math.round((y0+(y1-y0)*u)*h))+channel;
   const m=p[i],l=p[i-4],r=p[i+4],t=p[i-4*w],s=p[i+4*w];
   const contrast=Math.max(Math.abs(m-l),Math.abs(m-r),Math.abs(m-t),Math.abs(m-s));
   bins[(y>>3)*16+(x>>3)]+=Math.max(0,contrast-7);
   light+=m;
   if(channel===1){red+=p[i-1];blue+=p[i+1]}
   // Thin dark strokes survive in focused text even when broad
   // gradients or reflected light depress the global sharpness ratio.
   if(checkText&&x>14&&x<113&&y>18&&y<141&&Math.max(Math.min(l,r),Math.min(t,s))-m>25)strokes++;
   lap+=(4*m-l-r-t-s)**2;
   edge+=(l-r)**2+(t-s)**2;
   if(contrast>16&&(!interior||(contrast>24&&x>14&&x<113&&y>18&&y<141)))ink++;
  }
 }
 // A saturated red or blue page can look almost black in green. Only
 // switch for a bright paper surface, then verify ink and focus there too.
 if(light<80*128*160){
  if(Math.max(red,blue)>=128*128*160)return inspectPaper(p,w,h,corners,red>blue?0:2,interior,checkText);
  return {reason:'光线太暗，请打开补光'};
 }
 if(ink<30)return {reason:'纸面细节较少，可按快门拍摄'};
 if(interior)return {};
 if(lap<edge*(strokes>=32 ? .55 : .65)||lap<35*128*160)return {reason:'请对焦，保持手机平稳'};
 return {corners,sharp:lap/Math.max(1,edge),aspect:w/h,pattern:Array.from(bins,n=>Math.min(255,Math.round(n/32)))};
}
// Many separate, compact, strongly coloured patches suggest a board of sticky notes.
// Test only when the user hasn't selected a page. Never choose a patch for them.
// On verified bordered prints ignore sparse background patterns, but
// still pause for compact notes and check large patches independently.
function noteBoard(p,w,h,large=false,bordered=false){
 const step=Math.max(1,Math.ceil(Math.max(w,h)/160));
 const cols=Math.ceil(w/step)+2,n=cols*(Math.ceil(h/step)+2);
 const mask=new Uint8Array(n),queue=new Uint16Array(n);
 for(let y=0,j=cols+1;y<h;y+=step,j+=2)for(let x=0;x<w;x+=step,j++){
  const i=4*(y*w+x),r=p[i],g=p[i+1],b=p[i+2],hi=Math.max(r,g,b);
  if(hi>=120&&hi-Math.min(r,g,b)>=(large?35:50))mask[j]=1;
 }
 const offsets=[-1,1,-cols,cols];
 let notes=0;
 for(let i=cols;i<n-cols;i++)if(mask[i]){
  let left=cols,right=0,top=n,bottom=0,len=1;
  queue[0]=i;mask[i]=0;
  for(let k=0;k<len;k++){
   const at=queue[k],x=at%cols,y=(at/cols)|0;
   left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
   for(const d of offsets)if(mask[at+d]){mask[at+d]=0;queue[len++]=at+d}
  }
  const a=right-left+1,b=bottom-top+1;
  if(left===1||right===cols-2||top===1||bottom===n/cols-2)continue;
  if(Math.max(a,b)>2*Math.min(a,b))continue;
  // Three large notes can fill the view. Their shadows reduce saturation,
  // so require more of each bounding box to be filled in this second pass.
  if(large?len<n*.045||len>n*.25||len<.7*a*b:len<n/400||len>n/20||len<(bordered ? .7 : .55)*a*b)continue;
  if(++notes>=(large?3:4))return true;
 }
 return false;
}
// Inside, on and outside a proposed edge. Look for a dark or saturated
// object spanning all three samples between two otherwise clear margins.
function blocked(p,w,h,corners){
 return corners.some(([x,y],i)=>{
  const [u,v]=corners[(i+1)%4],dx=(u-x)*w,dy=(v-y)*h,len=Math.hypot(dx,dy);
  let before=0,run=0,after=0;
  for(let j=1;j<49;j++){
   const level=d=>{
    const u=Math.max(0,Math.min(w-1,Math.round(x*w+dx*j/49-dy*d/len)));
    const v=Math.max(0,Math.min(h-1,Math.round(y*h+dy*j/49+dx*d/len)));
    const k=4*(u+w*v);
    return Math.min(p[k],p[k+1],p[k+2]);
   };
   const a=level(-6),b=level(0),c=level(6);
   if(Math.min(a,b,c)>120){
    if(before<4)before++;
    else if(run>=2&&++after>=4)return true;
   }
   if(before>=4&&run<2)run=Math.max(a,b,c)<95?run+1:0;
  }
  return false;
 });
}
// A mat can supply four perfectly straight edges around a smaller print.
// If all four sides have a flat lip and a second continuous inner step,
// keep the guide for manual review. Never guess which border to remove.
function doubleBorder(pts,p,w,h){
 return pts.every((a,i)=>{
  const b=pts[(i+1)%4],dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);
  let inner=0,flat=0;
  for(let j=5;j<=25;j++){
   const sample=d=>{
    const x=Math.round(a.x+dx*j/30-dy*d/len),y=Math.round(a.y+dy*j/30+dx*d/len);
    return p[4*(y*w+x)+1];
   };
   if(Math.abs(sample(2)-sample(0))<13)flat++;
   for(let d=3;d<=16;d++){
    if(sample(d-2)-sample(d+2)>8&&sample(d-4)-sample(d+4)>8){inner++;break}
   }
  }
  return flat>=17&&inner>=12;
 });
}
// A fold or colour change can split a sheet into two plausible pages.
// Check for writing beyond it AND both neighbouring edges continuing
// past the corners, with matching contrast from paper to background.
function splitsSheet(points,p,w,h){
 function extension(a,b,span=54,inside=false){
  const dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);
  let hits=0;
  for(let j=0;j<12;j++){
   const d=(10+(span-10)*j/11)*(inside?-1:1);
   const sample=t=>{
    const x=Math.round(a.x-(dx*d+dy*t)/len),y=Math.round(a.y-(dy*d-dx*t)/len);
    return x>=0&&x<w&&y>=0&&y<h?p[4*(y*w+x)+1]:NaN;
   };
   const delta=sample(-16)-sample(16);
   if(Math.abs(delta)>=18)hits+=Math.sign(delta);
  }
  return hits;
 }
 return points.some((a,i)=>{
  const b=points[(i+1)%4];
  // A shadow boundary can look like an edge even in a blank margin.
  // Follow both adjacent sides almost to the frame, also on dark paper.
  const gap=q=>[q.y,w-1-q.x,h-1-q.y,q.x][i];
  const span=Math.min(gap(a),gap(b))-2;
  const close=span>=18&&Math.max(gap(a),gap(b))<Math.min(w,h)*.3;
  const prev=points[(i+3)%4],next=points[(i+2)%4];
  // Traversing the opposite edge reverses the normal. Require the
  // same contrast on the visible part to rule out the desk itself.
  if(close&&extension(a,prev,span)<=-10&&extension(b,next,span)>=10&&
     extension(a,prev,46,true)<=-8&&extension(b,next,46,true)>=8)return true;
  const first=extension(a,prev);
  if(Math.abs(first)<10)return false;
  const last=extension(b,next);
  return Math.abs(last)>=10&&first*last<0&&cutsWriting(a,b,p,w,h,4);
 });
}
// Compare margins in preview pixels, even for the final full-size photo.
function paperMargin(q,image){
 const scale=Math.min(1,600/Math.max(image.width,image.height));
 const w=Math.round(image.width*scale),h=Math.round(image.height*scale);
 return Math.min(...q.map(([x,y])=>Math.min(x*w,y*h,w-1-x*w,h-1-y*h)));
}
// On overlapping pages a faint transition can be enough if both
// ends and most of each edge agree that the paper is brighter.
function paperRim(c,p,w,h){
 return Object.values(c).every((a,i,pts)=>{
  const b=pts[(i+1)%4],dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);
  let hits=0,start=0,end=0;
  for(let j=1;j<32;j++){
   const x=a.x+dx*j/32,y=a.y+dy*j/32;
   const sample=d=>{
    const u=Math.round(x-dy*d/len),v=Math.round(y+dx*d/len);
    return u>=0&&v>=0&&u<w&&v<h?p[4*(u+w*v)+1]:NaN;
   };
   for(let k=-6;k<=0;k++)if(Math.min(sample(k+6),sample(k+9))-sample(k)>7){
    hits++;if(j<=4)start++;if(j>=28)end++;break;
   }
  }
  return (hits>=24||hits>=23&&start+end>=7)&&start>=3&&end>=3;
 });
}
// An exposed fold has a shallow crease with matching paper on both
// sides. Deep printed rules inside a cropped table must still block it.
function shallowFold(a,b,p,w){
 const dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);
 let matches=0;
 for(let k=1;k<=23;k++){
  const at=d=>p[1+4*(Math.round(a.x+dx*k/24-dy*d/len)+w*Math.round(a.y+dy*k/24+dx*d/len))];
  const l=at(-5),r=at(5),dip=Math.min(l,r)-Math.min(at(-1),at(0),at(1));
  if(Math.abs(l-r)<12&&dip>=4&&dip<32)matches++;
 }
 return matches>=17;
}
// A predicted corner can sit safely inside the photo even when the real
// paper runs off the edge. Look for exposed background at both ends.
function exposedMargin(c,p,w,h,layered=false,pale=false){
 const pts=Object.values(c);
 for(const [i,a] of pts.entries())for(const j of [i,(i+3)%4]){
  const b=pts[j===i?(i+1)%4:j];
  const side=q=>[q.y,w-1-q.x,h-1-q.y,q.x][j];
  const gap=side(a);
  // The next edge may continue past a printed border to the frame.
  // Require continuous contrast and a consistent paper colour inside.
  // The facing page continues past the binding. The fold itself must still be visible.
  if(pts[j].seam>=16&&gap>=10&&shallowFold(pts[j],pts[(j+1)%4],p,w))continue;
  if(gap>=10&&gap<40){
   const prev=pts[(i+(j===i?3:1))%4],span=side(prev)-gap;
   const axis=j%2?'y':'x',step=b[axis]>a[axis]?12:-12;
   let paper;
   if(span>80&&[gap+10,gap+3,gap*.67,gap*.33,1].every(d=>{
    const pos=Math.round(a[axis]+(prev[axis]-a[axis])*(d-gap)/span),u=Math.round(d);
    const light=v=>v>=0&&v<(j%2?h:w)?p[4*[v+u*w,w-1-u+v*w,v+(h-1-u)*w,u+v*w][j]+1]:NaN;
    const inside=light(pos+step);
    if(paper==null)paper=inside;
    return inside-light(pos-step)>50&&Math.abs(inside-paper)<18;
   }))return false;
  }
  if(gap>=15)continue;
  let clear=0;
  for(const t of [.015,.025,.04,.06,.08,.11,.14]){
   const u=Math.round(a.x+t*(b.x-a.x)),v=Math.round(a.y+t*(b.y-a.y));
   const inside=Math.round(gap+t*(side(b)-gap))+5;
   const at=d=>4*[u+d*w,w-1-d+v*w,u+(h-1-d)*w,d+v*w][j];
   const x=at(0),y=at(inside);
   if(Math.max(Math.abs(p[x]-p[y]),Math.abs(p[x+1]-p[y+1]),Math.abs(p[x+2]-p[y+2]))>16||
      (pale&&gap>=7&&p[x]-p[x+2]-(p[y]-p[y+2])>=5))clear++;
  }
  if(clear<(layered?4:gap<4?6:2))return false;
 }
 return true;
}
// A line can continue into a clipped corner. For each near corner,
// check both edges locally while the background is still in frame.
function visibleTips(c,p,w,h,all=false){
 const pts=Object.values(c);
 return pts.every(({x,y},i)=>{
  if(!all&&Math.min(x,w-1-x,y,h-1-y)>=7)return true;
  const sides=[pts[(i+3)%4],pts[(i+1)%4]].map(b=>{
   const dx=b.x-x,dy=b.y-y,s=3/Math.hypot(dx,dy);
   let hits=0;
   for(const t of [.025,.05,.1,.15]){
    const u=x+dx*t,v=y+dy*t;
    // A horizontal offset outside the image would wrap to the adjacent row.
    const at=(x,y)=>4*(Math.min(w-1,Math.max(0,Math.round(x)))+w*Math.min(h-1,Math.max(0,Math.round(y))));
    const a=at(u-dy*s,v+dx*s),z=at(u+dy*s,v-dx*s);
    if(Math.max(Math.abs(p[a]-p[z]),Math.abs(p[a+1]-p[z+1]),Math.abs(p[a+2]-p[z+2]))>10)hits++;
   }
   return hits>=2;
  });
  return all?sides.some(Boolean):sides.every(Boolean);
 });
}
// A hand bridging two adjacent notes can make their outer contour look
// continuous. Look for exposed dark background between two bright surfaces.
function paperGap(pts,p,w,seam=false){
 return [0,1].some(i=>{
  const a=pts[i],b=pts[i+1],c=pts[i+2],d=pts[(i+3)%4];
  const depth=(Math.hypot(d.x-a.x,d.y-a.y)+Math.hypot(c.x-b.x,c.y-b.y))/2;
  if(depth<80||(seam&&depth<1.5*Math.hypot(b.x-a.x,b.y-a.y)))return false;
  for(let row=Math.ceil(depth*.17);row<depth*.83;row+=2){
   let gap=0;
   for(let col=1;col<16;col++){
    const t=col/16,x=a.x+(b.x-a.x)*t,y=a.y+(b.y-a.y)*t;
    const dx=(d.x+(c.x-d.x)*t-x)/depth,dy=(d.y+(c.y-d.y)*t-y)/depth;
    const peak=offset=>{
     const k=4*(Math.round(y+dy*(row+offset))*w+Math.round(x+dx*(row+offset)));
     return Math.max(p[k],p[k+1],p[k+2]);
    };
    if(seam){
     // Adjacent equally coloured notes can share an outer contour.
     if(Math.abs(peak(-4)-peak(4))>22&&++gap>=11)return true;
    }else{
     const floor=Math.max(peak(-2),peak(2));
     if(floor<70&&Math.min(peak(-13),peak(13))-floor>60&&++gap>=9)return true;
    }
   }
  }
  return false;
 });
}
// Two broad colour strips, each ending in a straight shadow, can indicate
// stacked tickets even when both sit on one continuous backing sheet.
function stackedTickets(pts,p,w){
 return pts.some((a,i)=>{
  const b=pts[(i+1)%4],c=pts[(i+2)%4],d=pts[(i+3)%4];
  const len=Math.hypot(b.x-a.x,b.y-a.y),depth=Math.hypot(d.x-a.x,d.y-a.y);
  if(len<140||depth<150)return false;
  function band(from,to){
   const samples=[];
   for(let j=2;j<=22;j++){
    const t=j/24,x=a.x+t*(b.x-a.x),y=a.y+t*(b.y-a.y);
    const dx=(d.x+t*(c.x-d.x)-x)/depth,dy=(d.y+t*(c.y-d.y)-y)/depth;
    const at=s=>4*(Math.round(x+s*dx)+w*Math.round(y+s*dy));
    const peak=k=>Math.max(p[k],p[k+1],p[k+2]);
    const color=k=>peak(k)-Math.min(p[k],p[k+1],p[k+2]);
    let best=32,offset;
    for(let s=Math.round(from*depth);s<to*depth;s++){
     const near=at(s-4),far=at(s-10);
     // The strip must also stand out from its own paper. A book spine
     // or ruled line on uniformly coloured paper has no such onset.
     if(Math.min(color(near),color(far))<Math.max(20,color(at(s-32))+12))continue;
     const drop=Math.min(peak(near),peak(far))-peak(at(s));
     if(drop>best){best=drop;offset=s}
    }
    if(offset)samples.push([t,offset]);
   }
   return samples.length>=14&&fitSide(samples,len,false)?.best>=14;
  }
  return band(.78,1)&&band(.25,.63);
 });
}
function shortSide(pts){
 return Math.min(...pts.map(({x,y},i)=>Math.hypot(x-pts[(i+1)%4].x,y-pts[(i+1)%4].y)));
}
// Check the same paper at two scales. Comparing strokes at the preview
// coordinates catches a different note even when its outline is identical.
function confirmSmallPaper(image,corners,check){
 const {pixels,w,h}=paperThumbnail(image);
 const evidence=inspectPaper(pixels.data,w,h,check.corners);
 if(!evidence.pattern)return {reason:evidence.reason};
 let dot=0,a=0,b=0;
 for(let j=0;j<evidence.pattern.length;j++){
  const x=evidence.pattern[j],y=check.pattern[j];
  dot+=x*y;a+=x*x;b+=y*y;
 }
 if(dot<.88*Math.sqrt(a*b))return {reason:'纸面发生变化，请重新点选'};
 const pts=Object.values(corners),short=shortSide(pts);
 if(short<125)return {reason:'小字可能不清，请靠近纸张'};
 // Read just the selected region and a thin rim from the original exposure.
 const pad=24;
 const left=Math.max(0,Math.floor(Math.min(...pts.map(q=>q.x)))-pad);
 const top=Math.max(0,Math.floor(Math.min(...pts.map(q=>q.y)))-pad);
 const width=canvas.width=Math.min(image.width,Math.ceil(Math.max(...pts.map(q=>q.x)))+pad)-left;
 const height=canvas.height=Math.min(image.height,Math.ceil(Math.max(...pts.map(q=>q.y)))+pad)-top;
 ctx.drawImage(image,-left,-top);
 const p=ctx.getImageData(0,0,width,height).data;
 const box=Object.fromEntries(Object.entries(corners).map(([k,{x,y}])=>[k,{x:x-left,y:y-top}]));
 const band=Math.min(14,Math.round(short*.055));
 const fitted=fitPaperEdges({corners:box,success:true,confidence:1},p,width,height,false,band,true).corners;
 const q=Object.values(fitted);
 const hits=paperSupport(fitted,p,width,height);
 if(paperGap(q,p,width,true))return {reason:'框内可能有多张纸，请分开后重选'};
 if(shortSide(q)<128||hits[0]<18||hits[1]<20||q.some((u,i)=>{
  const [x,y]=check.corners[i];
  return Math.hypot(u.x+left-x*image.width,u.y+top-y*image.height)>Math.max(.08*short,Math.min(.12*short,18));
 }))return {reason:'小纸张边缘不清，请靠近或按快门'};
 // Check for real strokes away from the border, even on a blank card with a dark rim.
 const detail=inspectPaper(p,width,height,points(fitted,{width,height}),1,true);
 if(detail.reason)return detail;
 for(const point of q){point.x+=left;point.y+=top}
 return {corners:fitted};
}
window.inspectFrame=async function(jpeg,id,unused,focus,sourceSide){
 const reply=data=>post({...data,id});
 try{
  const image=await decode(jpeg);
  const w=canvas.width=image.width,h=canvas.height=image.height;
  ctx.drawImage(image,0,0);
  const p=ctx.getImageData(0,0,w,h).data;
  let lit=0;
  for(let i=1;i<p.length;i+=64)if(p[i]>85||p[i-1]>=128||p[i+1]>=128)lit++;
  if(lit<w*h/320)return reply({reason:'光线太暗，请打开补光'});
  const scene={auto:true};
  let c=focus?await pickPaper(image,focus,scene):await findPaper(image,scene);
  if(scene.choices)return reply({choices:scene.choices.map(q=>points(q,image)),reason:'有多张纸，轻点要扫描的那张'});
  if(!focus&&(noteBoard(p,w,h,false,scene.printed)||noteBoard(p,w,h,true)))return reply({reason:'画面中有多张纸，请点选要扫的纸'});
  if(scene.partial)return reply({reason:'可能只选中一栏，请手动拍并检查整页'});
  if(!c&&focus)return reply({reason:'未找到所选纸边，请点纸面留白处'});
  if(!c)return reply({reason:'对准纸张，也可直接按快门'});
  let corners=points(c,image);
  const area=Math.abs(corners.reduce((sum,[x,y],i)=>{
   const [a,b]=corners[(i+1)%4];return sum+x*b-y*a;
  },0))/2;
  // Keep the outline visible while framing or focusing. Only a clear, fully
  // visible page supplies capture corners to the automatic shutter.
  let hits=paperSupport(c,p,w,h);
  // Check both ends along a tighter contour before accepting a close page.
  let verified=false;
  const gap=paperMargin(corners,image);
  const close=!focus&&gap<7&&gap>=1.5&&area>.55&&!Object.values(c).some(q=>q.bend!=null||q.extension);
  if(close&&hits[0]>=21&&exposedMargin(c,p,w,h)){
   const fit=fitPaperEdges({success:true,confidence:1,corners:c},p,w,h,false,6).corners;
   const q=points(fit,image),votes=paperSupport(fit,p,w,h);
   if(votes[0]>=22&&paperMargin(q,image)>=1.4&&visibleTips(fit,p,w,h)&&exposedMargin(fit,p,w,h)){
    c=fit;corners=q;hits=votes;verified=true;
   }
  }
  const small=!!focus&&area<.19;
  if(area<.19){
   // Smaller subjects need both a readable short side and four clear edges.
   const pts=Object.values(c);
   const shortest=shortSide(pts);
   const clearNote=shortest>=100&&hits[0]>=19;
   if((area<.08&&!clearNote)||shortest<85||hits[0]<12){
    const pixels=shortest*Math.min(2400,sourceSide||2400)/Math.max(w,h);
    if(!small||shortest<32||pixels<125||hits[0]<17||hits[1]<20)
     return reply({guide:corners,reason:'请靠近纸张'});
   }
  }
  if((hits[0]<6||hits[1]<12)&&!spreadCorners(c,p,w,h))return reply({guide:corners,reason:'纸边不清，请调整角度'});
  // Permit a narrow margin only with four independently supported edges.
  const margin=paperMargin(corners,image),tight=margin<7;
  const layered=close&&margin>=3&&area>.7&&hits[0]<20&&hits[1]>=22&&
   exposedMargin(c,p,w,h,true)&&paperRim(c,p,w,h);
  if(close&&hits[0]>=18&&hits[1]===23&&
    (margin>=3?paperSupport(c,p,w,h,'near')[1]>=22:margin>=2&&hits[0]>=20&&paperSupport(c,p,w,h,'near')[0]===23)&&
    visibleTips(c,p,w,h)&&exposedMargin(c,p,w,h))verified=true;
  const uncertain=tight&&!verified&&(margin<1.8||hits[0]<(margin<4?21:20)||!visibleTips(c,p,w,h));
  if(!layered&&(uncertain||margin<40&&!exposedMargin(c,p,w,h,false,scene.pale)))
   return reply({guide:corners,edgeHold:!focus&&(tight?hits[0]>=19:Object.values(c).filter(({x,y})=>Math.min(x,y,w-1-x,h-1-y)<15).length===1),reason:'请后移，让四角都入镜'});
  if((small&&!visibleTips(c,p,w,h,true))||blocked(p,w,h,corners))return reply({guide:corners,reason:'纸边可能被挡住，请移开遮挡物'});
  if(stackedTickets(Object.values(c),p,w))return reply({reason:focus?'请分开票据后重选':'框内可能有多张票据，请点选要扫的那张'});
  if(focus&&paperGap(Object.values(c),p,w))return reply({guide:corners,reason:'框内可能有多张纸，请分开后重选'});
  if(focus&&doubleBorder(Object.values(c),p,w,h))
   return reply({guide:corners,reason:'检测到双层边框，请按快门确认范围'});
  if(!scene.pair&&splitsSheet(Object.values(c),p,w,h)&&!(focus&&(noteBoard(p,w,h)||noteBoard(p,w,h,true))))
   return reply({guide:corners,reason:focus?'所选区域可能不完整，请检查纸边':'纸面可能不完整，请后移或点选纸张'});
  const quality=inspectPaper(p,w,h,corners,1,false,!focus&&hits[0]>=20&&(margin>=15||margin>=7&&paperSupport(c,p,w,h,'near')[0]>=20));
  // A tilted frame needs stronger edge and sharpness evidence than a stationary one.
  // Close glossy notes can have sharp edges but soft ink. Track these
  // only on a fully confirmed rim, with an extra cross-frame ink check.
  if(tight&&!focus&&hits[0]>=22&&quality.sharp>.75&&paperSupport(c,p,w,h,'near')[0]>=17)quality.rim=true;
  if(hits[0]<18||quality.sharp<=1)quality.sharp=0;
  if(small&&!quality.reason)quality.small=true;
  if(tight||small)quality.tight=true;
  reply(quality.reason?{...quality,guide:corners}:quality);
 }catch{reply({error:true})}
};
// Confirm the full image agrees with the preview before saving without a review.
window.scanPage=async function(jpeg,id,request,focus){
 try{
  const image=await decode(jpeg);
  const preview=request.small?request.corners:request;
  let corners=focus?await pickPaper(image,focus):await findPaper(image,{auto:true});
  const tight=paperMargin(preview,image)<7,actual=corners&&points(corners,image);
  if(!actual)return post({id,review:true});
  const margin=paperMargin(actual,image);
  const recheck=tight?margin<3:touchesFrame(corners,image);
  if(margin<1||actual.some(([x,y],i)=>Math.hypot(x-preview[i][0],y-preview[i][1])>(tight||recheck ? .012 : .035)))
   return post({id,review:true});
  // Preview compression can move a corner by a few pixels. Check both
  // adjoining edges again on the original exposure before a close crop.
  if(recheck){
   const {w,h,pixels:{data:p}}=paperThumbnail(image);
   const box=scaledPaper(corners,image,w,h);
   if(paperSupport(box,p,w,h)[0]<21||!visibleTips(box,p,w,h))return post({id,review:true});
  }
  if(request.small){
   const confirmed=confirmSmallPaper(image,corners,request);
   if(!confirmed.corners)return post({id,review:true,reason:confirmed.reason});
   corners=confirmed.corners;
  }
  // At close range the detected edge may follow the printed border.
  // Preserve a narrow safety margin on the long axis of a nearly full page.
  const full=tight && actual.every(([x,y])=>Math.min(x,1-x)<.055 && Math.min(y,1-y)<.045);
  if(full&&!request.small){
   for(const q of Object.values(corners)){
    const axis=image.height>=image.width?'y':'x',size=axis==='y'?image.height:image.width;
    q[axis]=Math.max(0,Math.min(size-1,q[axis]+(q[axis]<size/2?-.009:.009)*size));
   }
  }else insetPaper(corners);
  if(!focus&&protectPaper(image,corners))return post({id,review:true,reason:'边缘可能有字，请检查裁边'});
  const adjustments={corners,filter:3,rotation:0,autoCrop:true,cropRisk:false,sourceSize:[image.width,image.height]};
  if(request.edit)return post({id,small:true,adjustments});
  const out=await cropPaper(image,corners);
  if(out===image)return post({id,review:true});
  const g=out.getContext('2d');
  const frame=g.getImageData(0,0,out.width,out.height);
  documentInk(frame,false,false);
  g.putImageData(frame,0,0);
  const data=out.toDataURL('image/jpeg',.92).split(',')[1];
  out.width=out.height=1;
  post({id,data,small:request.small,adjustments});
 }catch{post({id,review:true})}
};
post({ready:true});
</script>`;
