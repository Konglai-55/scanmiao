// The camera, editor and original-colour OCR must agree on the exact page.
module.exports = `
// Extend the perspective crop far enough to include the arch, then
// straighten it in strips. Manual crops carry only x/y and skip this step.
async function straightenPaper(image,corners,axis){
 const pts=Object.values(corners);
 const [a,b]=axis?[pts[3].bend,pts[1].bend]:[pts[0].bend,pts[2].bend];
 const pad=Math.max(0,-a)+.008,end=Math.max(0,-b)+.008;
 const expanded=Object.fromEntries(Object.entries(corners).map(([key,{x,y}],i)=>{
  const other=pts[i^(axis?1:3)],d=(axis?(i===0||i===3):i<2)?pad:end;
  return [key,{x:x+(x-other.x)*d,y:y+(y-other.y)*d}];
 }));
 const source=await cropPaper(image,expanded);
 const out=document.createElement('canvas'),ctx=out.getContext('2d');
 const step=(axis?source.width:source.height)/(1+pad+end);
 const span=axis?source.height:source.width,len=Math.round(step);
 out.width=axis?len:span;out.height=axis?span:len;
 for(let i=0;i<span;i++){
  const t=(i+.5)/span,k=4*t*(1-t);
  const start=(pad+a*k)*step,size=(1-(a+b)*k)*step;
  if(axis)ctx.drawImage(source,start,i,size,1,0,i,len,1);
  else ctx.drawImage(source,i,start,1,size,i,0,1,len);
 }
 source.width=source.height=1;
 return out;
}
async function cropPaper(image,corners){
 if(corners.topLeft.bend!=null&&corners.bottomRight.bend!=null)return straightenPaper(image,corners,0);
 if(corners.topRight.bend!=null&&corners.bottomLeft.bend!=null)return straightenPaper(image,corners,1);
 const w=image.width-1,h=image.height-1;
 const full=[[0,0],[w,0],[w,h],[0,h]];
 if(['topLeft','topRight','bottomRight','bottomLeft'].every((key,i)=>
   Math.hypot(corners[key].x-full[i][0],corners[key].y-full[i][1])<2))return image;
 // A fitted corner may lie just outside the picture. Keep its direction for
 // the perspective transform so that clamping the handles cannot cut off ink.
 const bounds=Object.entries(corners);
 if(bounds.some(([,p])=>p.extension)){
  corners=Object.fromEntries(bounds.map(([key,p])=>{
   const [dx,dy]=p.extension||[0,0];
   if(Math.abs(dx)>w*.1||Math.abs(dy)>h*.1)throw Error('Invalid extension');
   return [key,{x:p.x+dx,y:p.y+dy}];
  }));
 }
 const result=await scanic.extractDocument(image,corners,{output:'canvas'});
 if(!result.success || !result.output)throw Error('Crop failed');
 return result.output;
}
function drawPaper(source,target,rotation){
 const w=source.width,h=source.height;
 target.width=rotation%2?h:w;target.height=rotation%2?w:h;
 const ctx=target.getContext('2d',{willReadFrequently:true});
 ctx.save();ctx.translate(target.width/2,target.height/2);
 ctx.rotate(Math.PI*rotation/2);ctx.drawImage(source,-w/2,-h/2);ctx.restore();
 return ctx;
}

function intersect(lines){
 const corners={};
 for(const [i,name] of ['topLeft','topRight','bottomRight','bottomLeft'].entries()){
  const a=lines[i],b=lines[(i+3)%4];
  const t=((b.x-a.x)*b.dy-(b.y-a.y)*b.dx)/(a.dx*b.dy-a.dy*b.dx);
  corners[name]={x:a.x+a.dx*t,y:a.y+a.dy*t};
 }
 return corners;
}

function cutsWriting(a,b,p,w,h,minimum=6){
 // A ruled box or one leaf of an open notebook can form a convincing
 // rectangle. Keep the full frame if writing continues on matching paper
 // beyond the proposed edge. Test short cross-sections on the thumbnail.
 const dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);
 let writing=0;
 for(let j=1;j<32;j++){
  const x=a.x+dx*j/32,y=a.y+dy*j/32;
  const sample=t=>{
   const u=Math.round(x-dy*t/len),v=Math.round(y+dx*t/len);
   return u>=0&&u<w&&v>=0&&v<h?p[4*(v*w+u)+1]:0;
  };
  const paper=Math.max(sample(7),sample(11),sample(15));
  if(paper<125)continue;
  for(let d=10;d<=38;d++){
   const before=sample(-d+3),after=sample(-d-3);
   if(Math.abs(Math.max(before,after)-paper)<22&&Math.min(before,after)-sample(-d)>23){
    writing++;
    break;
   }
  }
 }
 return writing>=minimum;
}

// A close-up may show only one or two real edges. Unobserved sides stay
// on the frame so they cannot be mistaken for automatic shutter corners.
function partialPaper(p,w,h,img){
 let sides=0;
 const lines=[];
 for(const [x,y,dx,dy,len,depth] of [
  [0,0,1,0,w,h],[w-1,0,0,1,h,w],
  [w-1,h-1,-1,0,w,h],[0,h-1,0,-1,h,w]
 ]){
  const step=4*(dx*w-dy),votes=[],rim=[];
  const ray=j=>4*(y*w+x+Math.round(j*len/48)*(dy*w+dx));
  // Keep one sustained change per ray. A pen stroke darkens only a thin strip.
  for(let j=1;j<48;j++){
   const start=ray(j);
   // Narrow dark slivers may only be a few pixels wide at preview size.
   let border=0;
   while(border<depth*.012&&p[start+border*step+1]>232)border++;
   let t=border;
   while(t<depth*.035&&p[start+t*step+1]<(border?155:105))t++;
   if(t>=border+2&&t<depth*.035&&p[start+(t+1)*step+1]>130&&p[start+(t+3)*step+1]>130)rim.push([j/48,t]);
   let peak=0,at=0;
   for(let d=3;d<depth*.36;d++){
    const k=start+d*step;
    const i=k+2*step,a=k+6*step,o=k-2*step,b=k-Math.min(d,7)*step;
    if(p[i+1]<105||p[a+1]<95)continue;
    const light=Math.min(p[i+1],p[a+1])-Math.max(p[o+1],p[b+1]);
    const dark=Math.min(p[o+1],p[b+1])-Math.max(p[i+1],p[a+1]);
    const color=Math.min(Math.abs(p[o]-p[o+2]),Math.abs(p[b]-p[b+2]))-Math.abs(p[i]-p[i+2]);
    const score=Math.max(light,d<depth*.1?dark*.72:0,color*1.4)/(1+d/depth);
    if(score>13&&score>peak){peak=score;at=d}
   }
   if(peak)votes.push([j/48,at]);
  }
  let best=0,k=0,m=0;
  for(const [s,u] of votes)for(const [t,v] of votes){
   if(t-s<.33)continue;
   const rise=(v-u)/(t-s),base=u-s*rise;
   if(Math.abs(rise)>.2*len||Math.min(base,base+rise)<-depth*.04)continue;
   let count=0;
   for(const [q,d] of votes)if(Math.abs(d-base-q*rise)<2.7)count++;
   if(count>best){best=count;k=base;m=rise}
  }

  if((best<20&&!(best>=16&&k+m*.5<depth*.09))||k+m*.5<5)k=m=0;
  else{
   let sx=0,sy=0,xx=0,xy=0,n=0;
   for(const [t,d] of votes)if(Math.abs(d-k-t*m)<2.7){
    n++;sx+=t;sy+=d;xx+=t*t;xy+=t*d;
   }
   m=(n*xy-sx*sy)/(n*xx-sx*sx);
   k=(sy-m*sx)/n-3;

   const lift=end=>{
    let pad=0;
    for(const [t,d] of votes){
     const gap=k+m*t-d;
     if(Math.abs(t-end)<.24&&gap>0&&gap<12)pad=Math.max(pad,gap+2);
    }
    return pad;
   };
   const l=lift(0),r=lift(1);
   k-=l;m+=l-r;
   if(k+m*.5<3&&Math.max(k,k+m)<8)k=m=0;
   // A table rule in a full-bleed page can win many votes. For a deep
   // cut require the outer band to stay darker well beyond the line.
   if(k+m*.5>depth*.10){
    let support=0;
    for(let j=1;j<48;j++){
     const start=ray(j);
     const d=Math.round(k+m*j/48),at=start+d*step+1;
     if(d>=12&&Math.max(p[at+6*step],p[at+10*step])-Math.max(p[at-5*step],p[at-12*step],p[at-Math.round(d*.5)*step])>25)support++;
    }
    if(support<21)k=m=0;
   }
  }
  if(k||m)k-=2;
  if(!k&&!m&&rim.length>=31){
   const median=points=>points.sort((a,b)=>a-b)[Math.floor(points.length/2)];
   const first=rim.filter(([t])=>t<.5).map(([,d])=>d);
   const last=rim.filter(([t])=>t>=.5).map(([,d])=>d);
   m=2*(median(last)-median(first));k=median(first)-m*.25-1;
   if(k+.5*m<2||rim.filter(([t,d])=>Math.abs(d-1-k-m*t)<3).length<29)k=m=0;
  }
  const edge={x:x-dy*k,y:y+dx*k,dx:dx-dy*m/len,dy:dy+dx*m/len};
  if(k||m){
   // Reject just this side if there is ink beyond it, not the other edges.
   const end={x:edge.x+edge.dx*(len-1),y:edge.y+edge.dy*(len-1)};
   if(cutsWriting(edge,end,p,w,h)){lines.push({x,y,dx,dy});continue}
   sides++;
  }
  lines.push(edge);
 }
 if(!sides)return null;
 const corners=intersect(lines);
 for(const point of Object.values(corners)){
  point.x=Math.max(0,Math.min(1,point.x/(w-1)))*(img.width-1);
  point.y=Math.max(0,Math.min(1,point.y/(h-1)))*(img.height-1);
 }
 return {corners,sides};
}

function touchesFrame(corners,img){
 return Object.values(corners).some(({x,y})=>
   Math.min(x,img.width-1-x)<img.width*.01||Math.min(y,img.height-1-y)<img.height*.01);
}

function paperThumbnail(img){
 const scale=Math.min(1,600/Math.max(img.width,img.height));
 const c=document.createElement('canvas'),ctx=c.getContext('2d',{willReadFrequently:true});
 const w=c.width=Math.round(img.width*scale),h=c.height=Math.round(img.height*scale);
 ctx.drawImage(img,0,0,w,h);
 return {c,ctx,w,h,pixels:ctx.getImageData(0,0,w,h)};
}

function originalCorners(chosen,img,w,h){
 if(!chosen)return null;
 for(const point of Object.values(chosen)){
  point.x*=img.width/w;point.y*=img.height/h;
 }
 return chosen;
}

// Group paper-coloured patches with locally consistent colour. Work on a
// sparse grid, then verify each quadrilateral against the original pixels.
function paperChoices(p,w,h,diagonal=false){
 const step=Math.max(1,Math.ceil(Math.max(w,h)/220));
 const cols=Math.ceil(w/step)+2,n=cols*(Math.ceil(h/step)+2);
 const grid=new Int32Array(n),queue=new Uint16Array(n);
 const offsets=[1,-1,cols,-cols],found=[];
 // Two gradient tolerances and a saturation mask for notes on neutral walls.
 for(const mode of diagonal?['bright']:[28,'saturated',15,'pastel']){
  const pastel=mode==='pastel',solid=diagonal||pastel||mode==='saturated';
  for(let y=0,j=cols+1;y<h;y+=step,j+=2)for(let x=0;x<w;x+=step,j++){
   const k=(x+y*w)*4;
   const peak=Math.max(p[k],p[k+1],p[k+2]);
   const colour=!solid||(pastel?p[k+1]-p[k+2]>=10&&p[k+1]>=p[k]-14:
    peak-Math.min(p[k],p[k+1],p[k+2])>=24);
   grid[j]=(diagonal?Math.max(p[k],p[k+2])>145:peak>=82&&colour)?k:0;
  }
  for(let i=cols;i<n-cols;i++)if(grid[i]){
   let len=1;
   queue[0]=i;
   for(let k=0;k<len;k++){
    const at=queue[k];
    grid[at]=0;
    const u=4*step*((at%cols-1)+w*(Math.floor(at/cols)-1));
    for(const d of offsets){
     const v=grid[at+d];
     if(v&&(solid||Math.abs(p[u]-p[v])<=mode&&Math.abs(p[u+1]-p[v+1])<=mode&&Math.abs(p[u+2]-p[v+2])<=mode)){
      grid[at+d]=0;queue[len++]=at+d;
     }
    }
   }
   if(len<n*.005||len>n*.65)continue;
   // For a rotated sheet the diagonal extrema may land on the same
   // corner. Use the top, right, bottom and left of the bright region.
   if(diagonal){
    if(len<n*.09)continue;
    const pts=[];
    for(let j=0;j<len;j++){
     const x=(queue[j]%cols-1)*step,y=(Math.floor(queue[j]/cols)-1)*step;
     if(!j||y<pts[0].y)pts[0]={x,y};
     if(!j||x>pts[1].x)pts[1]={x,y};
     if(!j||y>pts[2].y)pts[2]={x,y};
     if(!j||x<pts[3].x)pts[3]={x,y};
    }
    const fit=straightSheet(pts,p,w,h);
    if(fit&&containsPoint(fit,w/2,h/2)&&paperSupport(fit,p,w,h,'near')[0]>=19)return [fit];
    continue;
   }
   let low=Infinity,high=-Infinity,left=Infinity,right=-Infinity,tl,tr,br,bl;
   for(let k=0;k<len;k++){
    const x=(queue[k]%cols-1)*step,y=(Math.floor(queue[k]/cols)-1)*step;
    if(x+y<low){low=x+y;tl={x,y}}
    if(x-y>right){right=x-y;tr={x,y}}
    if(x+y>high){high=x+y;br={x,y}}
    if(x-y<left){left=x-y;bl={x,y}}
   }
   const quad={topLeft:tl,topRight:tr,bottomRight:br,bottomLeft:bl},pts=Object.values(quad);
   const area=((br.x-tl.x)*(bl.y-tr.y)-(bl.x-tr.x)*(br.y-tl.y))/2;
   const fill=len*step*step/area;
   if(area<w*h*.008||fill<.47||fill>1.25)continue;
   if(pts.some((a,j)=>{
    const b=pts[(j+1)%4],c=pts[(j+2)%4],dx=b.x-a.x,dy=b.y-a.y;
    return Math.min(a.x,a.y,w-a.x,h-a.y)<3||Math.hypot(dx,dy)<29||
     (dx*(c.y-b.y)-dy*(c.x-b.x))<.55*area;
   }))continue;
   const corners=fitPaperEdges({success:true,confidence:1,corners:quad},p,w,h,false,9,true).corners;
   const fixed=Object.values(corners);
   if(fixed.some((a,j)=>{
    const b=fixed[(j+1)%4],c=fixed[(j+2)%4];
    return (b.x-a.x)*(c.y-b.y)-(b.y-a.y)*(c.x-b.x)<.35*area;
   }))continue;
   const hits=paperSupport(corners,p,w,h);
   if(hits[0]<9||hits[1]<14)continue;
   const sideLengths=pts.map((a,i)=>Math.hypot(a.x-pts[(i+1)%4].x,a.y-pts[(i+1)%4].y));
   if(Math.max(...sideLengths)>2.8*Math.min(...sideLengths))continue;
   if(fixed.some(a=>Math.min(a.x,a.y,w-a.x,h-a.y)<2))continue;
   const x=(tl.x+tr.x+br.x+bl.x)/4,y=(tl.y+tr.y+br.y+bl.y)/4;
   // Reject printed borders where paper colour resumes outside the line.
   const support=fixed.map((a,j,ps)=>{
    const b=ps[(j+1)%4],dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);
    let good=0;
    for(let k=1;k<16;k++){
     const sample=d=>4*(Math.max(0,Math.min(h-1,Math.round(a.y+dy*k/16+dx*d/len)))*w+
      Math.max(0,Math.min(w-1,Math.round(a.x+dx*k/16-dy*d/len))));
     const u=sample(-4),v=sample(4),z=sample(-9);
     for(let c=0;c<3;c++){
      const contrast=p[v+c]-p[u+c];
      if(Math.abs(contrast)>(pastel?10:19)&&Math.sign(contrast)*(p[v+c]-p[z+c])>(pastel?9:15)){good++;break}
     }
    }
    return good;
   }).sort((a,b)=>a-b);
   if(support[0]<4||support[1]<7||support[2]<10)continue;
   if(found.some(q=>Math.hypot(x-q.x,y-q.y)<.5*Math.sqrt(Math.max(area,q.area))))continue;
   // Ignore clipped reflections and featureless lights.
   if(fixed.every(a=>{
    const k=4*(Math.round((a.y+y)/2)*w+Math.round((a.x+x)/2));
    return Math.min(p[k],p[k+1],p[k+2])>247;
   }))continue;
   const near=fixed.some(a=>Math.min(a.x,a.y,w-a.x,h-a.y)<5);
   if(near&&(hits[0]<20||fixed.some((a,i)=>{
    const b=fixed[(i+1)%4];
    return Math.min(Math.max(a.x,b.x),Math.max(a.y,b.y),w-Math.min(a.x,b.x),h-Math.min(a.y,b.y))<=step*2;
   })))continue;
   found.push({corners,x,y,area});
  }
 }
 found.sort((a,b)=>b.area-a.area);
 if(found.length<2||found[0].area>3*found[1].area&&found.length<4)return [];
 return found.filter(q=>q.area*6>=found[1].area).slice(0,16).map(q=>q.corners);
}

// A white rim around pink printing can be separated from a wood background by its blue-green difference.
function roseTicket(p,w,h,[u,v]){
 const x=Math.round(u*w),y=Math.round(v*h);
 if(Math.min(x,y,w-x,h-y)<16)return;
 let pink=0;
 for(let j=y-12;j<=y+12;j++)for(let i=x-12;i<=x+12;i++){
  const k=4*(j*w+i),g=p[k+1];
  if(g>85&&p[k]-g>7&&p[k]+p[k+2]-2*g>10)pink++;
 }
 if(pink<200)return;
 const mask=new Uint8Array(p.length),cool=i=>p[i+2]-p[i+1]>=-5;
 for(let i=12*w;i<p.length-12*w;i+=4)if(p[i+1]>55&&cool(i)&&cool(i-12)&&cool(i+12)&&cool(i-12*w)&&cool(i+12*w))mask[i]=mask[i+1]=mask[i+2]=255;
 for(let j=y-5;j<=y+5;j++)mask.fill(255,4*(j*w+x-5),4*(j*w+x+6));
 const out=paperAt(mask,w,h,[u,v],'white');
 if(!out)return;
 for(const [i,a] of Object.values(out).entries()){a.x+=i===1||i===2?3:-3;a.y+=i<2?-3:3}
 if(Object.values(out).every(a=>Math.min(a.x,w-a.x,a.y,h-a.y)>1)&&paperSupport(out,p,w,h)[0]>=10)return out;
}

// A stack of blue slips may have only a narrow bright seam above the top slip.
function ticketAt(p,w,h,[u,v]){
 const x=Math.round(w*u),y=Math.round(h*v);
 if(Math.min(x,w-x,y,h-y)<16)return;
 const pink=roseTicket(p,w,h,[u,v]);if(pink)return pink;
 const blue=k=>p[4*k+2]-p[4*k]>18&&p[4*k+1]-p[4*k]>15;
 function width(y,dir){
  let last=x;
  for(let j=x;j>0&&j<w-1&&Math.abs(last-j)<18;j+=dir)if(blue(y*w+j))last=j;
  return last;
 }
 const rim=dir=>[-8,-4,0,4,8].map(d=>width(y+d,dir)).sort((a,b)=>a-b)[2];
 const l=rim(-1),r=rim(1),m=Math.round((l+r)/2),len=r-l;
 if(len<130||len>.8*w)return;
 function edge(bottom,base){
  let best=0,out;
  for(let slope=-24;slope<=24;slope++){
   if(base&&Math.abs(slope/48-base[1])>.15)continue;
   const offsets=[];
   for(let i=-16;i<=16;i++){
    const a=Math.round(i*len/48);
    offsets.push(a+Math.round(a*slope/48)*w);
   }
   for(let z=bottom?y+10:Math.max(6,base[0]-Math.round(len*.72));z<(bottom?Math.min(h-6,y+len):Math.min(y-7,base[0]-len*.38));z++){
    let n=0;
    for(const d of offsets){
     const k=4*(z*w+m+d)+1;
     const a=p[k]-p[k+2*w*4],b=p[k]-p[k-3*w*4];
     n+=bottom?(a>25?1:0):(a>5&&b>4?1:0);
    }
    if(n>best){best=n;out=[z,slope/48,n]}
   }
  }
  return out;
 }
 const b=edge(true);
 if(!b||b[2]<24)return;
 const a=edge(false,b);
 if(!a||a[2]<20)return;

 function side(start,dir){
  let best=0,line;
  for(let z=start-40;z<=start+40;z+=1)for(let k=-20;k<=20;k++){
   const slope=k/48;
   let n=0;
   for(let j=2;j<=30;j++){
    const yt=a[0]+a[1]*(start-m),yb=b[0]+b[1]*(start-m);
    const v=Math.round(yt+(yb-yt)*j/32),u=Math.round(z+slope*(v-(a[0]+b[0])/2));
    if(u<4||u>=w-4||v<0||v>=h)continue;
    const i=(v*w+u)*4;
    if(p[i+dir*8+1]-p[i-dir*4+1]>17)n++;
   }
   const score=Math.min(18,n)+dir*(z-start)*.15; if(n>=14&&score>best){best=score;line={x:z,y:(a[0]+b[0])/2,dx:slope,dy:1}}
  }
  return line;
 }
 const left=side(l,1),right=side(r,-1);
 if(!left||!right)return;
 const q=intersect([{x:m,y:a[0],dx:1,dy:a[1]},right,{x:m,y:b[0],dx:1,dy:b[1]},left]);
 const pts=Object.values(q);
 if(pts[2].x-pts[3].x<len*.85||pts[1].x-pts[0].x<len*.75)return;
 if(pts.every((a,i)=>{
  const b=pts[(i+1)%4];
  return Math.min(a.x,w-a.x,a.y,h-a.y)>=4&&(b.x-a.x)*(y-a.y)>(b.y-a.y)*(x-a.x);
 }))return q;
}
function containsPoint(c,x,y){
 return Object.values(c).every((a,i,pts)=>{
  const b=pts[(i+1)%4];
  return (b.x-a.x)*(y-a.y)>=(b.y-a.y)*(x-a.x);
 });
}

// When two sheets overlap at one end, their outer contour can look like
// one sheet. Trace a tapering opening from the desk into that contour.
function splitPair(c,p,w,h){
 const pts=Object.values(c),keys=Object.keys(c);
 for(let i=0;i<4;i++){
  const [a,b,e,d]=pts.slice(i).concat(pts.slice(0,i));
  const len=Math.hypot(b.x-a.x,b.y-a.y),depth=Math.hypot(d.x-a.x,d.y-a.y);
  if(len<130||depth<105)continue;
  const at=(s,t)=>({
   x:(a.x+(b.x-a.x)*t)*(1-s)+(d.x+(e.x-d.x)*t)*s,
   y:(a.y+(b.y-a.y)*t)*(1-s)+(d.y+(e.y-d.y)*t)*s
  });
  const peak=(s,u)=>{
   const {x,y}=at(s,u/len);
   if(x<0||y<0||x>=w-1||y>=h-1)return 255;
   const k=4*(Math.round(x)+w*Math.round(y));
   return Math.max(p[k],p[k+1],p[k+2]);
  };
  const start=10/depth;
  let edge=0;
  for(let j=Math.ceil(.22*len);j<len*.78;j++){
   if(peak(start,j)>=95){edge=0;continue}
   if(!edge)edge=j;
   if(j-edge<4||j-edge>.08*len||peak(start,j+1)<95)continue;
   // The gap must open onto the background. An internal rule or table
   // border typically ends in a bright paper margin.
   const mid=(edge+j)/2;
   if([0,4,8,-6].some(k=>peak(k/depth,mid)>100))continue;
   const low=[],high=[],reach=.44;
   let center=mid;
   for(let m=0;m<=22;m++){
    const s=start+reach*m/22;
    const dark=u=>peak(s,u)<105;
    let l=Math.round(center);
    if(!dark(l))l+=dark(l-1)?-1:1;
    if(!dark(l))break;
    let r=l;
    while(l>edge-18&&dark(l-1))l--;
    while(r<j+18&&dark(r+1))r++;
    if(r-l>j-edge+3||Math.abs((l+r)/2-center)>3)break;
    center=(l+r)/2;
    if(peak(s,l-3)>135&&peak(s,r+3)>135){
     low.push([m/22,l-.5]);high.push([m/22,r+.5]);
    }
   }
   if(low.length<13)continue;
   const x=fitSide(low,len,false),y=fitSide(high,len,false);
   if(!x||!y)continue;
   const gap=y.shift-x.shift,shrink=(x.slope-y.slope)/reach;
   if(shrink<6||gap/shrink<.27||gap/shrink>1.05)continue;
   const along=(s,line)=>at(s,(line.shift+line.slope*(s-start)/reach)/len);
   const build=points=>Object.fromEntries(keys.map((key,j)=>[key,{...points[(j+4-i)%4]}]));
   return [build([a,along(0,x),along(1,x),d]),build([along(0,y),b,e,along(1,y)])];
  }
 }
}
// A perforation or a table rule can cross the full width of one page.
// Split regularly spaced tickets only when several copies of the printed
// layout also agree on where the ink falls.
function ticketStrip(c,p,w,h){
 const pts=Object.values(c);
 if(pts.some(({x,y})=>Math.min(x,y,w-x,h-y)<4))return;
 for(const axis of [0,1]){
  const [a,b,e,d]=pts.slice(axis).concat(pts.slice(0,axis));
  const len=Math.hypot(b.x-a.x,b.y-a.y),depth=Math.hypot(d.x-a.x,d.y-a.y);
  if(len<180||depth<100)continue;
  const at=(x,y)=>({
   x:(a.x+(b.x-a.x)*x)*(1-y)+(d.x+(e.x-d.x)*x)*y,
   y:(a.y+(b.y-a.y)*x)*(1-y)+(d.y+(e.y-d.y)*x)*y
  });
  const index=(x,y)=>{
   const t=at(x,y);
   return 4*(Math.round(t.x)+w*Math.round(t.y));
  };
  for(let n=2;n<=Math.min(7,len/65);n++){
   let borders=0;
   for(let i=1;i<n;i++){
    let hits=0;
    const levels=[];
    for(let j=1;j<24;j++){
     const sample=t=>index(i/n+t/len,j/24);
     const l=sample(-9),r=sample(9);
     if(n===2){
      let dark=0,floor=255;
      const light=Math.min(p[l+1],p[r+1]);
      for(let z=-6;z<=6;z++){
       const level=p[sample(z)+1];
       if(light-level>70)dark++;
       floor=Math.min(floor,level);
      }
      if(dark>=2&&dark<=6){levels.push(floor);hits++}
     }else{
      const delta=k=>p[l+k]-p[r+k];
      if(Math.max(delta(0),delta(1),delta(2))-Math.min(delta(0),delta(1),delta(2))>42)hits++;
     }
    }
    if(hits<18)break;
    // Ink in a printed rule is much more uniform than the desk visible in a gap.
    if(n===2){
     levels.sort((a,b)=>a-b);
     const mid=levels[levels.length>>1];
     if(mid>100||levels.filter(v=>Math.abs(v-mid)>=4).length<levels.length*.4)break;
    }
    borders++;
   }
   if(borders!==n-1)continue;
   const pattern=i=>{
    const v=new Float32Array(256);
    for(let y=1;y<63;y++)for(let x=1;x<63;x++){
     const k=index((i+x/64)/n,y/64)+1;
     v[(y>>2)*16+(x>>2)]+=Math.max(0,Math.max(p[k-8],p[k+8],p[k-w*8],p[k+w*8])-p[k]-20);
    }
    return v;
   };
   const first=pattern(0);
   let matches=0;
   for(let i=1;i<n;i++){
    const next=pattern(i);
    let dot=0,l=0,r=0;
    for(let j=0;j<256;j++){
     dot+=first[j]*next[j];l+=first[j]**2;r+=next[j]**2;
    }
    if(dot>.62*Math.sqrt(l*r))matches++;
   }
   if(matches<Math.ceil((n-1)*.66))continue;
   return Array.from({length:n},(_,i)=>{
    const q=[at(i/n,0),at((i+1)/n,0),at((i+1)/n,1),at(i/n,1)];
    if(axis)q.unshift(q.pop());
    const corners=Object.fromEntries(Object.keys(c).map((k,j)=>[k,q[j]]));
    return n===2?corners:fitPaperEdges({corners,success:true,confidence:1},p,w,h,false,11,true).corners;
   });
  }
 }
}
async function pickPaper(img,focus,scene){
 const thumb=paperThumbnail(img);
 const {pixels,w,h}=thumb;
 const p=pixels.data;
 const choices=paperChoices(p,w,h);
 let sheet;
 if(!choices.length){
  const whole=await singlePaper(img,thumb,true);
  sheet=whole&&scaledPaper(whole,img,w,h);
  const strip=sheet&&ticketStrip(sheet,p,w,h);
  if(strip){
   if(scene)scene.pair=true;
   return originalCorners(strip.find(c=>containsPoint(c,focus[0]*w,focus[1]*h)),img,w,h);
  }
 }
 const hit=choices.find(c=>containsPoint(c,focus[0]*w,focus[1]*h));
 const local=selectedPaper(p,w,h,focus);
 let chosen=local;
 if(hit){
  // Small patches can separate even when adjacent sticky notes touch.
  const pts=Object.values(hit);
  const span=Math.hypot(pts[2].x-pts[0].x,pts[2].y-pts[0].y);
  if(!local||span<180&&paperSupport(hit,p,w,h)[0]>=20&&paperSupport(local,p,w,h)[0]<16)chosen=hit;
 }else if(!local){
  chosen=ticketAt(p,w,h,focus);
 }
 const pair=chosen&&splitPair(chosen,p,w,h);
 if(pair){
  const matches=pair.filter(c=>containsPoint(c,focus[0]*w,focus[1]*h));
  if(matches.length!==1)return null;
  chosen=matches[0];
  if(scene)scene.pair=true;
 }else if(chosen){
  // A colour patch may cover only one printed panel. Never enlarge a
  // selection across other candidates or silently save a narrow column.
  if(sheet&&thumb.score>=.95){
   const pts=Object.values(chosen);
   if(paperArea(pts)*2<paperArea(thumb.prediction)&&pts.every(q=>containsPoint(thumb.prediction,q.x,q.y))){
    if(scene)scene.partial=true;
    return null;
   }
   const outer=await recoverSides(thumb,sheet)||sheet;
   const rim=Object.values(outer);
   if(containsPoint(outer,focus[0]*w,focus[1]*h)&&paperSupport(outer,p,w,h)[0]>=21&&
      pts.filter((q,i)=>Math.hypot(q.x-thumb.prediction[i].x,q.y-thumb.prediction[i].y)<18).length>=3&&
      rim.every((q,i)=>Math.hypot(q.x-thumb.prediction[i].x,q.y-thumb.prediction[i].y)<14)&&
      paperArea(rim)>=.96*paperArea(pts))chosen=outer;
  }else if(local===chosen){
   chosen=printBorder(p,w,h,choices,local)||chosen;
  }
 }
 return originalCorners(chosen,img,w,h);
}

// An explicit tap may fall on writing, a fold, or a binding.
function selectedPaper(p,w,h,focus){
 const selection={};
 const first=paperAt(p,w,h,focus,null,selection);
 function geometry(c){
  const pts=Object.values(c);
  let area=0,gap=Infinity;
  for(const [i,a] of pts.entries()){
   const b=pts[(i+1)%4],dx=b.x-a.x,dy=b.y-a.y;
   area+=a.x*b.y-a.y*b.x;
   gap=Math.min(gap,((focus[1]*h-a.y)*dx-(focus[0]*w-a.x)*dy)/Math.hypot(dx,dy));
  }
  return {area:area/2,margin:gap/Math.sqrt(area/2)};
 }
 const old=first&&geometry(first),seam=old&&old.margin<.07;
 if(first&&!seam&&selection.strong)return first;
 // Find nearby uninked paper, retaining the actual tap for containment.
 const sx=Math.round((w-1)*focus[0]),sy=Math.round((h-1)*focus[1]);
 const patch=[];
 for(let y=sy-24;y<=sy+24;y+=2)for(let x=sx-24;x<=sx+24;x+=2){
  if(x<=1||y<=1||x>=w-1||y>=h-1)continue;
  const k=y*w+x,r=p[4*k],g=p[4*k+1],b=p[4*k+2];
  patch.push([k,2*Math.max(r,g,b)-Math.min(r,g,b)]);
 }
 patch.sort((a,b)=>a[1]-b[1]);
 if(!seam&&patch.length)for(const pos of [Math.floor(patch.length*.9),patch.length-1]){
  const q=paperAt(p,w,h,focus,null,{seed:patch[pos][0]});
  if(!q)continue;
  const {area}=geometry(q);
  // Do not jump from a tiny printed mark to a different, much larger panel.
  if(old&&area>12*old.area)continue;
  if(paperSupport(q,p,w,h)[0]<19){
   if(old&&area<.75*old.area)continue;
   // An edge alongside the frame may have little background to sample.
   const points=Object.values(q);
   if(!old&&!points.some((a,i)=>{
    const b=points[(i+1)%4];
    return Math.max(a.x,b.x)<12||Math.min(a.x,b.x)>w-12||
           Math.max(a.y,b.y)<12||Math.min(a.y,b.y)>h-12;
   }))continue;
  }
  return q;
 }
 if(first&&!seam&&paperSupport(first,p,w,h)[0]>=15)return first;
 const next=paperRegion(p,w,h,focus,seam?'spread':'fold');
 if(!next)return first||paperAt(p,w,h,focus,'pale');
 const {area,margin}=geometry(next);
 if(margin<=.15)return first;
 const hits=paperSupport(next,p,w,h);
 if(seam)return hits[0]>=18&&area>1.5*old.area&&area<2.8*old.area?next:first;
 return area>.32*w*h&&hits[0]>=10&&hits[2]>=19&&(!old||area>1.15*old.area)?next:first;
}

function paperRegion(p,w,h,focus,mode){
 const r=mode==='spread'?3:1;
 let q=p;
 for(const step of [4,w*4]){
  const a=q.slice();
  for(let y=r;y<h-r;y++)for(let x=r;x<w-r;x++){
   const i=4*(x+y*w);
   for(let j=i;j<i+3;j++){
    let sum=q[j];
    for(let k=1;k<=r;k++)sum+=q[j-k*step]+q[j+k*step];
    a[j]=sum/(1+2*r);
   }
  }
  q=a;
 }
 return paperAt(q,w,h,focus,mode);
}

// For a white sheet on a light desk, boost the red/blue and green/blue
// differences. Average over 7x7 to suppress chroma noise in JPEG previews.
function paleRegion(p,w,h){
 const a=new Int32Array(w*h);
 for(let y=0,i=0;y<h;y++){
  let s=0;
  for(let x=0;x<w;x++,i++){
   const j=4*i;
   s+=p[j+1]+4*(p[j]-p[j+2])+2*(p[j+1]-p[j+2]);
   a[i]=s+(y?a[i-w]:0);
  }
 }
 const q=new Float32Array(w*h);
 for(let y=4;y<h-3;y++)for(let x=4;x<w-3;x++){
  const k=(y+3)*w+x+3;
  q[y*w+x]=(a[k]-a[k-7]-a[k-7*w]+a[k-7*w-7])/49;
 }
 return q;
}

// Grow a patch of the paper colour around the selected point. Sampling
// nearby light pixels keeps a pen stroke at the tap from becoming the seed.
function paperAt(p,w,h,[u,v],mode,selection){
 const sx=Math.round((w-1)*u),sy=Math.round((h-1)*v);
 if(!(sx>=5&&sy>=5&&sx<w-5&&sy<h-5))return null;
 const pale=mode==='pale'&&paleRegion(p,w,h);
 const sample=selection?.seed;
 let seed=sample;
 if(seed==null){
  const patch=[];
  for(let y=sy-5;y<=sy+5;y++)for(let x=sx-5;x<=sx+5;x++)patch.push(y*w+x);
  patch.sort((a,b)=>pale?pale[a]-pale[b]:p[4*a+1]-p[4*b+1]);
  seed=patch[92];
 }
 const r=p[seed*4],g=p[seed*4+1],b=p[seed*4+2];
 if(Math.max(r,g,b)<90)return null;
 const mask=new Uint8Array(4*w*h),queue=new Int32Array(w*h);
 const shade=pale&&Math.round(pale[seed]);
 const chromatic=mode==='white'||mode==='fold';
 let best=null,score=0;
 for(const radius of mode?[28]:[18,34,60]){
  mask.fill(0);
  let n=0;
  const add=k=>{
   if(mask[k*4])return;
   mask[k*4]=1;
   const x=p[4*k]-r,y=p[4*k+1]-g,z=p[4*k+2]-b;
   const range=Math.max(x,y,z)-Math.min(x,y,z);
   const tint=mode==='white'?p[4*k]-p[4*k+2]:x-z;
   const match=pale?Math.abs(pale[k]-shade)<18:
     chromatic?Math.abs(tint)<radius&&p[4*k+1]>55:range<radius&&Math.abs(x+y+z)<radius*5;
   if(match){queue[n++]=k;mask[k*4+2]=255}
  };
  const corners=Array(4).fill(null),cost=Array(4).fill(Infinity);
  add(seed);
  for(let i=0;i<n;i++){
   const k=queue[i],x=k%w,y=(k/w)|0;
   if(!x||!y||x===w-1||y===h-1)continue;
   if(x+y<cost[0]){cost[0]=x+y;corners[0]={x,y}}
   if(y-x<cost[1]){cost[1]=y-x;corners[1]={x,y}}
   if(-x-y<cost[2]){cost[2]=-x-y;corners[2]={x,y}}
   if(x-y<cost[3]){cost[3]=x-y;corners[3]={x,y}}
   add(k-1);add(k+1);add(k-w);add(k+w);
  }
  if(n<410||n>w*h*.88||corners.some(a=>!a||Math.min(a.x,a.y,w-1-a.x,h-1-a.y)<2))continue;
  // When a tilted page maps adjacent diagonal extrema to the same
  // corner, seed the four lines from left/top/right/bottom instead.
  const tilted=n>w*h*.06&&corners.some(({x,y},i)=>{
   const b=corners[(i+1)%4];
   return (x-b.x)**2+(y-b.y)**2<n/9;
  });
  if(tilted){
   for(let i=0;i<n;i++){
    const x=queue[i]%w,y=(queue[i]/w)|0;
    if(x<corners[0].x)corners[0]={x,y};
    if(y<corners[1].y)corners[1]={x,y};
    if(x>corners[2].x)corners[2]={x,y};
    if(y>corners[3].y)corners[3]={x,y};
   }
   const start=corners.reduce((a,b)=>a.x+a.y<=b.x+b.y?a:b);
   corners.push(...corners.splice(0,corners.indexOf(start)));
  }
  const [topLeft,topRight,bottomRight,bottomLeft]=corners;
  const initial={topLeft,topRight,bottomRight,bottomLeft};
  const edge=Math.min(44,Math.max(5,Math.round(Math.sqrt(n)*.18)));
  const fit=chromatic?{corners:initial}:fitPaperEdges({success:true,confidence:1,corners:initial},tilted&&!pale?p:mask,w,h,false,edge);
  const pts=Object.values(fit.corners);
  if(tilted){
   if(pts.some(({x,y})=>x< -1||y< -1||x>w||y>h))continue;
   for(const a of pts){a.x=Math.max(0,Math.min(w-1,a.x));a.y=Math.max(0,Math.min(h-1,a.y))}
  }else if(!pts.every(({x,y})=>x>1&&y>1&&x<w-2&&y<h-2))continue;
  let area=0,valid=true;
  for(let i=0;i<4;i++){
   const a=pts[i],c=pts[(i+1)%4],dx=c.x-a.x,dy=c.y-a.y,len=Math.hypot(dx,dy);
   const next=pts[(i+2)%4];
   if(len<18||(sy-a.y)*dx-(sx-a.x)*dy<len*2||dx*(next.y-c.y)<=dy*(next.x-c.x))valid=false;
   area+=a.x*c.y-a.y*c.x;
  }
  area/=2;
  const fill=n/area;
  if(!valid||fill<.55||fill>1.25)continue;
  const hits=paperSupport(pts,p,w,h);
  // A pale page may differ from the desk by only a few chroma levels.
  // Check all four sides of the grown region before accepting weak contrast.
  if(pale){
   if(area<.08*w*h||fill<.8||fill>1.08||hits[3]>=12||paperSupport(pts,mask,w,h)[0]<11)continue;
   // Require consistent inward brightening on three sides in the original.
   // Camera readiness still uses ordinary two-distance contrast.
   const light=paperSupport(pts,p,w,h,'light');
   if(light[0]<7||light[1]<20)continue;
   return fit.corners;
  }
  if(tilted&&(hits[0]<20||fill<.7||fill>1.1))continue;
  if(sample!=null){
   if(hits[0]<8||hits[1]<20||paperSupport(pts,mask,w,h)[0]<5)continue;
  }else if(chromatic?fill<.73||fill>1.06:hits[0]<10||hits[1]<15)continue;
  const strength=hits[0]+hits[1]+10*Math.min(fill,1);
  if(strength>score){
   score=strength;
   best=fit.corners;
   if(selection&&!sample)selection.strong=hits[1]>=20&&paperSupport(pts,mask,w,h)[1]>=10;
  }
 }
 return best;
}

// A loose outline can straddle two sheets. Require the local patch to
// agree on one complete end of the outline and have four distinct edges.
// If both pages qualify, leave the choice to the user.
function splitRegion(pts,p,w,h){
 let result;
 for(const t of [.25,.75]){
  const mid=k=>((pts[0][k]+pts[3][k])*(1-t)+(pts[1][k]+pts[2][k])*t)/2;
  const side=paperAt(p,w,h,[mid('x')/w,mid('y')/h]);
  if(!side||paperSupport(side,p,w,h)[0]<20)continue;
  const gap=Object.values(side).map((a,i)=>Math.hypot(a.x-pts[i].x,a.y-pts[i].y));
  if(t>.5)gap.push(...gap.splice(0,2));
  if(Math.min(gap[1],gap[2])<60||Math.max(gap[0],gap[3])>22)continue;
  if(result)return null;
  result=side;
 }
 return result;
}

// On a pale folded sheet the crease may outscore the edge in brightness.
// Use colour to recover the outer corners, only near an existing outline.
function foldedRegion(pts,p,w,h){
 const area=q=>q.reduce((sum,a,i)=>sum+a.x*q[(i+1)%4].y-a.y*q[(i+1)%4].x,0)/2;
 const size=area(pts);
 if(size<w*h*.34)return;
 const focus=['x','y'].map((k,i)=>pts.reduce((s,a)=>s+a[k],0)/4/(i?h:w));
 const patch=paperRegion(p,w,h,focus,'white');
 if(!patch)return;
 const q=Object.values(patch),ratio=area(q)/size;
 if(ratio<1.015||ratio>1.13)return;
 const gaps=q.map((a,i)=>Math.hypot(a.x-pts[i].x,a.y-pts[i].y)).sort((a,b)=>a-b);
 if(gaps[1]>20||gaps[2]>28||gaps[3]<18||gaps[3]>55)return;
 const hits=paperSupport(q,p,w,h);
 if(hits[0]>=10&&hits[2]>=19)return patch;
}

// With strong perspective a single corner can drift towards the binding.
// Check the unmodified contour and blue channel against the other three.
function steepPage(pts,p,w,h,traces){
 const len=pts.map((a,i)=>Math.hypot(a.x-pts[(i+1)%4].x,a.y-pts[(i+1)%4].y));
 // Under pronounced perspective a shadow near the short side can pull
 // one corner inwards. Verify all four lines close to the fitted edge.
 if(Math.min(...len)>.3*Math.min(w,h)&&len.some((d,i)=>d>1.65*len[(i+2)%4])){
  const before=paperSupport(pts,p,w,h,'near')[0];
  if(before<19){
   const {corners}=fitPaperEdges({success:true,corners:pts,confidence:1},p,w,h,false,28);
   if(paperSupport(corners,p,w,h,'near')[0]>=21)return corners;
  }
 }
 if(len[2]<1.35*len[0]||len[0]<w*.35||Math.min(len[1],len[3])<.34*h)return;
 for(const alt of traces){
  const q=Object.values(alt);
  const gap=q.map((a,i)=>Math.hypot(a.x-pts[i].x,a.y-pts[i].y)).sort((a,b)=>a-b);
  if(gap[2]<=16&&gap[3]>=18&&gap[3]<=50&&paperSupport(q,p,w,h)[0]>=18)return alt;
 }
}

// A ticket and its caption can form one outline. Look for a gap across
// nearly the entire width. Require an independent colour pass to end at
// the gap and preserve the top two corners before shortening the frame.
async function separatedPaper(pts,p,w,h,c,ctx){
 const [a,b,e,d]=pts;
 if(Math.min(b.x-a.x,e.x-d.x)<w*.55||Math.min(e.y-b.y,d.y-a.y)<h*.55)return;
 for(let t=.52;t<.91;t+=.01){
  const row=(v,k)=>(1-v)*(a[k]+(d[k]-a[k])*t)+v*(b[k]+(e[k]-b[k])*t);
  let count=0;
  for(let j=1;j<20;j++){
   const x=Math.round(row(j/20,'x')),y=Math.round(row(j/20,'y'));
   if(y<24||y>=h-24)continue;
   const level=offset=>p[4*((y+offset)*w+x)+1];
   if(Math.min(level(-24),level(24))-Math.max(level(-4),level(4))>32)count++;
  }
  if(count<16)continue;
  const tone=ctx.createImageData(w,h);
  for(let i=0;i<p.length;i+=4){
   tone.data[i]=tone.data[i+1]=tone.data[i+2]=128+10*(p[i]-p[i+1]);
   tone.data[i+3]=255;
  }
  ctx.putImageData(tone,0,0);
  const alt=await window.cornerNet(c).catch(()=>null);
  if(!alt||alt.score<.95||paperSupport(alt.corners,p,w,h)[0]<18)return;
  const q=Object.values(alt.corners);
  if([0,1].every(k=>Math.hypot(q[k].x-pts[k].x,q[k].y-pts[k].y)<16&&
    Math.hypot(q[3-k].x-row(k,'x'),q[3-k].y-row(k,'y'))<32))return alt.corners;
  return;
 }
}

// Search for a straight edge supported by 31 cross-sections, allowing
// the two endpoints to shift by different amounts.
function edgeShift(field,radius,step,limit=radius,slope=Infinity){
 const stride=2*radius+1;
 let best=0,off=0,end=0,initial=0;
 for(let s=-radius;s<=radius;s+=step)for(let t=-limit;t<=limit;t+=step){
  if(Math.abs(t-s)>slope)continue;
  let sum=0;
  for(let j=1;j<32;j++)sum+=field[(j-1)*stride+radius+Math.round(s+(t-s)*j/32)];
  if(Math.max(Math.abs(s),Math.abs(t))<=3)initial=Math.max(initial,sum);
  const score=slope===Infinity?sum:sum-.4*(Math.abs(s)+Math.abs(t));
  if(score>best){best=score;off=s;end=t}
 }
 return {best,off,end,initial};
}

// Perforations on a ticket can pull both corners towards its printed area.
// Use the wider end as reference and require two parallel colour transitions.
function parallelMargins(traces,p,w,h){
 for(const seed of traces){
  const hits=paperSupport(seed,p,w,h);
  if(hits[1]>16||hits[2]<20)continue;
  const points=Object.values(seed);
  for(let i=0;i<4;i++){
   const [a,b,c,d]=points.slice(i).concat(points.slice(0,i));
   const width=Math.hypot(c.x-d.x,c.y-d.y),dx=(c.x-d.x)/width,dy=(c.y-d.y)/width;
   const along=(u,v)=>(v.x-u.x)*dx+(v.y-u.y)*dy;
   const depth=(u,v)=>(u.x-v.x)*dy+(v.y-u.y)*dx;
   if(width<Math.min(w,h)*.55||along(a,b)>width*.88||Math.abs(depth(a,b))>width*.12||
      Math.min(depth(a,d),depth(b,c))<Math.min(w,h)*.4)continue;
   const radius=Math.min(64,Math.round(width*.15)),stride=2*radius+1;
   function side(u,v,sign){
    const length=depth(u,v),field=new Int8Array(31*stride);
    const at=(s,t)=>({x:v.x+dx*s+dy*t,y:v.y+dy*s-dx*t});
    for(let j=1;j<32;j++){
     const t=length*(1-j/32);
     const tint=s=>{
      const {x,y}=at(s,t),a=Math.round(x),b=Math.round(y);
      if(a<0||b<0||a>=w||b>=h)return NaN;
      const k=4*(b*w+a);
      return p[k]-p[k+2];
     };
     for(let k=-radius;k<=radius;k++)
      field[(j-1)*stride+radius+k]=Math.max(-12,Math.min(12,sign*(tint(k+5)-tint(k-5))));
    }
    const {best,off,end}=edgeShift(field,radius,2,Math.round(radius/3));
    if(best>=31*6)return [at(off,length),at(end,0)];
   }
   const left=side(a,d,-1),right=left&&side(b,c,1);
   if(!right)continue;
   const q=[left[0],right[0],right[1],left[1]];
   if(along(q[0],a)<width*.06||along(b,q[1])<width*.06||
      Math.abs(along(q[0],q[1])-width)>width*.06||paperSupport(q,p,w,h)[2]<20)continue;
   if(q.some(({x,y})=>Math.min(x,w-x,y,h-y)<2))continue;
   const [topLeft,topRight,bottomRight,bottomLeft]=q.slice(4-i).concat(q.slice(0,4-i));
   return {topLeft,topRight,bottomRight,bottomLeft};
  }
 }
}

// On stacked sheets the model can mix edges from two leaves. Keep well-supported
// sides and look for a coherent change in paper shade along the remaining ones.
// When the paper is warmer than the background, search a narrow band
// for the same red-blue transition on all four sides.
function layeredPaper(pts,p,w,h,warm=false){
 if(warm&&pts.some(({x,y})=>Math.min(x,w-x,y,h-y)<18))return;
 const lines=[],step=warm?1:2;
 let anchors=0,pulled=false;
 for(const [i,a] of pts.entries()){
  const b=pts[(i+1)%4],dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy),nx=-dy/len,ny=dx/len;
  if(len<(warm?145:130))return;
  const radius=warm?12:Math.min(90,Math.round(len/4)),stride=2*radius+1;
  const field=new Int16Array(31*stride);
  const g=new Int16Array(stride+14),tint=new Int16Array(stride+14);
  for(let j=1;j<32;j++){
   const x=a.x+dx*j/32,y=a.y+dy*j/32;
   for(let k=0;k<g.length;k++){
    const d=k-radius-7,u=Math.round(x+nx*d),v=Math.round(y+ny*d);
    if(u<0||v<0||u>=w||v>=h){g[k]=-1;continue}
    const idx=4*(v*w+u);
    g[k]=p[idx+1];
    tint[k]=p[idx]-p[idx+2];
   }
   for(let d=0;d<stride;d++){
    if(warm){
     field[(j-1)*stride+d]=Math.min(14,tint[d+12]-tint[d+2]);
     continue;
    }
    if(g[d]<0||g[d+14]<0)continue;
    const hue=tint[d+10]-tint[d+4],color=tint[d+14]-tint[d];
    const near=g[d+10]-g[d+4],far=g[d+14]-g[d];
    const chroma=hue*color>0?Math.min(Math.abs(hue),Math.abs(color))*2:0;
    const luminance=near*far>0?Math.min(Math.abs(near),Math.abs(far)):0;
    field[(j-1)*stride+d]=Math.min(26,Math.max(chroma,luminance));
   }
  }
  let {best,off,end,initial}=edgeShift(field,radius,step,radius,warm?Infinity:len*.15);
  if(warm){
   if(best<31*7)return;
   off*=.6;end*=.6;
  }else{
   if(best<31*20)return;
   if(initial>31*20){off=end=0;anchors++}
   if(Math.min(off,end)>len*.08)pulled=true;
  }
  lines.push({x:a.x+nx*off,y:a.y+ny*off,dx:dx+nx*(end-off),dy:dy+ny*(end-off)});
 }
 if(!warm&&(!pulled||anchors<2))return;
 const corners=intersect(lines),q=Object.values(corners);
 for(const [i,a] of q.entries()){
  const b=q[(i+1)%4],c=q[(i+2)%4];
  if(Math.min(a.x,a.y,w-a.x,h-a.y)<4||
     (b.x-a.x)*(c.y-b.y)-(b.y-a.y)*(c.x-b.x)<w*h*.03)return;
 }
 if(warm||paperSupport(corners,p,w,h)[0]>=16)return corners;
}

function scaledPaper(c,img,w,h){
 return Object.fromEntries(Object.entries(c).map(([k,q])=>[k,{...q,x:q.x*w/img.width,y:q.y*h/img.height}]));
}
// A bound workbook can show a narrow roll of the previous page.
// Follow the gradual fall into the binding and the sharp rise out of it.
// Require a continuous seam along one side and keep a sliver of padding.
function bindingEdge(corners,p,w){
 const pts=Object.values(corners);
 for(let i=0;i<4;i++){
  const [a,b,c,d]=pts.map((_,j)=>pts[(i+j)%4]);
  if(Math.hypot(a.x-d.x,a.y-d.y)<140)continue;
  const offsets=[];
  for(let j=2;j<=24;j++){
   const t=j/26,x=a.x+(d.x-a.x)*t,y=a.y+(d.y-a.y)*t;
   const dx=b.x+(c.x-b.x)*t-x,dy=b.y+(c.y-b.y)*t-y,len=Math.hypot(dx,dy);
   const sample=k=>p[4*(Math.round(x+dx*k/len)+w*Math.round(y+dy*k/len))+1];
   let best=26,offset;
   for(let k=8;k<Math.min(42,len*.16);k++){
    const high=Math.min(sample(k+2),sample(k+4)),rim=sample(k-8),mid=sample(k-4),dark=sample(k);
    if(high<150||rim<135||rim-mid<10||rim-dark<25||high-mid<14)continue;
    if(high-dark>best){best=high-dark;offset=(k+1)/len}
   }
   if(offset)offsets.push(offset);
  }
  if(offsets.length<16)continue;
  const median=offsets.sort((x,y)=>x-y)[offsets.length>>1];
  if(median<.055||median>.13||offsets.filter(v=>Math.abs(v-median)<.018).length<16)continue;
  for(const [from,to] of [[a,b],[d,c]])for(const key of ['x','y'])from[key]+=(to[key]-from[key])*(median-.009);
  return true;
 }
}
// A printed frame can look like the paper outline. Confirm a colour step
// against a consistent background on all four sides before expanding.
function outerSheet(box,p,w,h){
 const pts=Object.values(box),lines=[];
 if(pts.some(q=>q.bend||q.extension))return;
 const diff=(a,b)=>Math.max(Math.abs(p[a]-p[b]),Math.abs(p[a+1]-p[b+1]),Math.abs(p[a+2]-p[b+2]));
 for(const [i,a] of pts.entries()){
  const b=pts[(i+1)%4],dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy),nx=-dy/len,ny=dx/len;
  if(len<140)return;
  const samples=[];
  for(let j=1;j<24;j++){
   const t=j/24,x=a.x+dx*t,y=a.y+dy*t;
   const at=d=>{
    const u=Math.round(x+nx*d),v=Math.round(y+ny*d);
    return u>=0&&u<w&&v>=0&&v<h?4*(v*w+u):NaN;
   };
   for(let d=-22;d<=6;d++){
    const out=at(d-2);
    if(diff(out,at(d+2))>=50&&diff(out,at(d-5))<30&&diff(out,at(d+6))>=40){
     samples.push([t,d+1]);break;
    }
   }
  }
  const fit=fitSide(samples,len,false);
  if(!fit||fit.best<18)return;
  const {shift,slope}=fit;
  if(Math.max(shift,shift+slope)>4||Math.min(shift,shift+slope)<-24)return;
  lines.push({x:a.x+nx*shift,y:a.y+ny*shift,dx:dx+nx*slope,dy:dy+ny*slope,start:shift,end:shift+slope});
 }
 if(!lines.some((q,i)=>q.start<-7&&lines[(i+3)%4].end<-7))return;
 const outer=Object.values(intersect(lines));
 if(outer.some(({x,y})=>Math.min(x,y,w-1-x,h-1-y)<-3))return;
 // A bowed edge can cross the frame when extrapolated. Measure the
 // first paper pixel near the tip; no visible background means no margin.
 for(const [i,q] of pts.entries())for(const k of ['x','y']){
  const u=outer[i][k],limit=(k==='x'?w:h)-1;
  if(u>=0&&u<=limit){q[k]=u;continue}
  const edge=u<0?0:limit,dir=u<0?1:-1;
  const other=k==='x'?'y':'x',v=Math.round(outer[i][other]),end=(k==='x'?h:w)-1;
  let margin=0;
  for(const step of [4,6,8,10]){
   const t=v+(v<end/2?step:-step);
   const at=d=>4*(k==='x'?t*w+edge+dir*d:(edge+dir*d)*w+t);
   if(diff(at(0),at(6))<50){margin=0;break}
   let d=1;
   while(d<6&&diff(at(d),at(6))>18)d++;
   margin+=d/4;
  }
  q[k]=edge+dir*margin;
 }
 return true;
}

// The strongest local gradient is often a printed rule. Match a
// continuous colour step at two distances along the entire boundary.
function straightSheet(corners,p,w,h,pale=false,dim=false){
 const pts=Object.values(corners),lines=[],band=dim?30:24,width=band*2+1,grid=new Float32Array(width*23);
 for(const [i,a] of pts.entries()){
  const b=pts[(i+1)%4],dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy),nx=-dy/len,ny=dx/len;
  if(len<110)return;
  for(let j=1;j<=23;j++){
   const x=a.x+dx*j/24,y=a.y+dy*j/24;
   const at=d=>{
    const u=Math.round(x+d*nx),v=Math.round(y+d*ny);
    return u>=0&&u<w&&v>=0&&v<h?4*(u+v*w):NaN;
   };
   for(let d=-band;d<=band;d++){
    const f=at(d-5),l=at(d-2),r=at(d+2),g=at(d+5);
    let value=0;
    for(let k=0;k<3;k++){
     const sign=Math.sign(p[r+k]-p[l+k]);
     const contrast=Math.min(Math.abs(p[r+k]-p[l+k]),sign*(p[g+k]-p[f+k]));
     if(contrast>10&&(pale?sign>0&&p[r+k]>=115&&p[g+k]>=115:Math.max(p[l+k],p[r+k])>=60))value=Math.max(value,Math.min(35,contrast));
    }
    grid[(j-1)*width+d+band]=value;
   }
  }
  let best=0,start,end,hits=0;
  for(let s=-band;s<=band;s++)for(let t=-band;t<=band;t++){
   if(Math.abs(t-s)>len*.15)continue;
   let score=0,n=0;
   for(let j=1;j<=23;j++){
    const value=grid[(j-1)*width+band+s+Math.round((t-s)*j/24)];
    score+=value;if(value)n++;
   }
   score=(score+15*n)/(1+.003*(Math.abs(s)+Math.abs(t)));
   if(score>best){best=score;start=s;end=t;hits=n}
  }
  if(hits<(dim?9:13))return;
  lines.push({x:a.x+nx*start,y:a.y+ny*start,dx:dx+nx*(end-start),dy:dy+ny*(end-start)});
 }
 const fitted=intersect(lines);
 if(!Object.values(fitted).every(({x,y},i)=>Math.hypot(x-pts[i].x,y-pts[i].y)<33&&Math.min(x,y,w-1-x,h-1-y)>=(dim?7:3)))return;
 const votes=paperSupport(fitted,p,w,h);
 if(votes[0]>=(dim?17:18)&&votes[1]>=21&&paperSupport(fitted,p,w,h,'near')[1]>=(dim?9:14))return fitted;
}
// The corner model can lock onto handwriting or the spine on one side.
// Only retry weak contours, and always score the result on the original pixels.
async function turnedSheet({w,h,c,ctx,pixels},turn){
 ctx.putImageData(pixels,0,0);
 const rot=document.createElement('canvas');
 drawPaper(c,rot,turn);
 const alt=await window.cornerNet(rot).catch(()=>null);
 if(!alt||alt.score<.995)return;
 const points=Object.values(alt.corners);
 return points.map((_,i)=>{
  const {x,y}=points[(i+turn)%4];
  return turn===2?{x:w-x,y:h-y}:turn===1?{x:y,y:h-x}:{x:w-y,y:x};
 });
}
function unevenSides(pts,ratio){
 return pts.some((a,i)=>{
  const b=pts[(i+1)%4],d=pts[(i+3)%4],q=pts[(i+2)%4];
  return Math.hypot(a.x-b.x,a.y-b.y)>ratio*Math.hypot(d.x-q.x,d.y-q.y);
 });
}
async function recheckOutline(thumb,pts,close){
 const {w,h,pixels:{data:p},prediction}=thumb;
 const alt=await turnedSheet(thumb,close?1:2);
 const inside=q=>q.every(({x,y})=>Math.min(x,y,w-1-x,h-1-y)>6);
 if(!alt||!inside(alt))return;
 const shifts=alt.map(({x,y},i)=>Math.hypot(x-prediction[i].x,y-prediction[i].y));
 if(Math.max(...shifts)>55||shifts.filter(d=>d<18).length<2)return;
 if(!close){
  // A patterned background can pull just one corner away from a card.
  if(paperSupport(alt,p,w,h)[0]<21)return;
  const fit=straightSheet(alt,p,w,h);
  if(fit&&paperSupport(fit,p,w,h,'near')[0]>=16&&Object.values(fit).filter(({x,y},i)=>
    Math.hypot(x-pts[i].x,y-pts[i].y)<10).length===3)return fit;
  return;
 }
 let best=alt;
 if(paperSupport(alt,p,w,h)[0]<17){
  // On a nearly white desk two rotations must agree on the whole outline.
  const other=await turnedSheet(thumb,2);
  if(!other||!inside(other)||other.some(({x,y},i)=>Math.hypot(x-alt[i].x,y-alt[i].y)>=12))return;
  best=other.map(({x,y},i)=>({x:(x+alt[i].x)/2,y:(y+alt[i].y)/2}));
  const votes=paperSupport(best,p,w,h);
  if(votes[0]<12||votes[2]<19||votes[0]<=paperSupport(pts,p,w,h)[0])return;
 }
 const [topLeft,topRight,bottomRight,bottomLeft]=best;
 const corners={topLeft,topRight,bottomRight,bottomLeft};
 const fit=fitPaperEdges({corners,success:true,confidence:1},p,w,h,false,9,true).corners;
 const local=Object.values(fit).every(({x,y},i)=>Math.hypot(x-best[i].x,y-best[i].y)<10);
 return local&&inside(Object.values(fit))&&paperSupport(fit,p,w,h)[0]>paperSupport(best,p,w,h)[0]?fit:corners;
}
async function recoverSides(thumb,single){
 const {w,h,pixels:{data:p},prediction}=thumb;
 const pts=Object.values(single||prediction);
 if(pts.some(q=>q.bend!=null||q.extension))return;
 const votes=paperSupport(pts,p,w,h),near=paperSupport(pts,p,w,h,'near');
 const [a,b,c,d]=pts;
 const area=Math.abs((c.x-a.x)*(d.y-b.y)-(c.y-a.y)*(d.x-b.x))/2;
 if(thumb.score>=.95&&near[0]<10){
  // Keep a curled page with two clearly localised sides. A second model
  // pass can prefer the rectangular text block inside the paper.
  const close=area>w*h*.55&&votes[0]<16&&(near[2]<10||votes[0]<8);
  if(close||votes[0]<22&&unevenSides(pts,1.14)){
   const checked=await recheckOutline(thumb,pts,close);
   if(checked)return checked;
  }
 }
 if(pts.some(q=>q.seam))return;
 if(area<w*h*.19&&thumb.score>=.995&&near[0]<12){
  const [tilted]=paperChoices(p,w,h,true);
  if(tilted)return tilted;
 }
 if(single&&(near[2]<12||near[3]<20||votes[0]>=20&&(near[0]>=10||pts.every(({x,y})=>Math.min(x,y,w-1-x,h-1-y)>=16))))return;
 if(single&&h>w&&area>w*h*.42&&votes[0]<20&&near[0]<10&&unevenSides(pts,1.2)){
  const alt=await turnedSheet(thumb,3);
  const wider=alt&&straightSheet(alt,p,w,h);
  if(wider&&paperSupport(wider,p,w,h,'near')[0]>=16&&Object.values(wider).filter(({x,y},i)=>
    Math.hypot(x-pts[i].x,y-pts[i].y)<14).length===3&&pts.every(({x,y})=>
    containsPoint(wider,x*.95+w*.025,y*.95+h*.025)))return wider;
 }
 const fit=straightSheet(pts,p,w,h,near[1]<7&&!single);
 if(!single)return fit;
 // Don't displace a supported outline onto a stronger line inside
 // the page. Require both a sharper boundary and agreement with the
 // independently predicted sheet, except for tiny local adjustments.
 if(fit){
  const next=paperSupport(fit,p,w,h),fine=paperSupport(fit,p,w,h,'near');
  const close=Object.values(fit).every(({x,y},i)=>Math.hypot(x-pts[i].x,y-pts[i].y)<7);
  if((close||votes[0]<16&&pts.some(({x,y})=>Math.min(x,y,w-1-x,h-1-y)<7))&&fine[0]>=20&&next[0]>=votes[0])return fit;
  if(votes[0]<20&&next[0]>=votes[0]+2&&fine[1]>=20&&Object.values(fit).every(({x,y},i)=>
    Math.hypot(x-prediction[i].x,y-prediction[i].y)<26))return fit;
 }
 if(votes[0]<14){
  const alt=straightSheet(prediction,p,w,h);
  if(alt&&paperSupport(alt,p,w,h,'near')[0]>=18)return alt;
 }
}

// On pale desks, even under uneven light, a page can have a continuous
// change of tint where neither brightness nor individual corners are clear.
function paleBorder(p,w,h,guide){
 const lines=[],tint=i=>p[i]-p[i+2];
 for(const [x,y,dx,dy,len,depth] of [
  [0,0,1,0,w,h],[w-1,0,0,1,h,w],[w-1,h-1,-1,0,w,h],[0,h-1,0,-1,h,w]
 ]){
  const samples=[],step=4*(dx*w-dy);
  for(let j=3;j<=29;j++){
   const t=j/32,base=4*(y*w+x+Math.round(t*(len-1))*(dy*w+dx));
   let best=0,d=0;
   for(let k=3;k<depth*.125;k++){
    const a=base+k*step,l=a-3*step,r=a+3*step,v=a+7*step,u=a-Math.min(k,7)*step;
    const color=Math.min(tint(l),tint(u))-Math.max(tint(r),tint(v));
    const light=Math.abs(p[l+1]-p[r+1]);
    const edge=Math.min(1,Math.max(color/6,light/32));
    const score=edge/(1+.018*k);
    if(edge>=.7&&score>best){best=score;d=k}
   }
   if(best)samples.push([t,d]);
  }
  const fit=fitSide(samples,len-1,true);
  if(!fit||fit.best<14)return;
  const d=fit.shift+1,m=fit.slope/(len-1);
  lines.push({x:x-dy*d,y:y+dx*d,dx:dx-dy*m,dy:dy+dx*m});
 }
 const c=intersect(lines);
 const pts=Object.values(c);
 if(pts.every(({x,y})=>Math.min(x,y,w-1-x,h-1-y)>=7)&&
    pts.filter(({x,y},i)=>Math.hypot(x-guide[i].x,y-guide[i].y)<20).length>=2&&
    paperSupport(c,p,w,h)[0]>=10)return c;
}

function paperArea([a,b,c,d]){
 return Math.abs((c.x-a.x)*(d.y-b.y)-(c.y-a.y)*(d.x-b.x))/2;
}
// A saturated print can stop at a pale rim or a contrasting binding strip.
// Trace the outside transition along at least three edges, never infer a hidden side.
function printBorder(p,w,h,others,selected){
 const chroma=r=>Math.max(p[r],p[r+1],p[r+2])-Math.min(p[r],p[r+1],p[r+2]);
 let ink=0;
 for(let x=-12;x<=12;x+=6)for(let y=-12;y<=12;y+=6)
  if(chroma(4*(Math.round(w/2)+x+w*(Math.round(h/2)+y)))>48)ink++;
 if(!selected&&ink<10)return;
 const panel=selected||selectedPaper(p,w,h,[.5,.5]);
 if(!panel)return;
 const pts=Object.values(panel);
 if(pts.some(({x,y})=>Math.min(x,w-x,y,h-y)<36))return;
 if(paperSupport(pts,p,w,h)[0]<21||paperSupport(pts,p,w,h,'near')[0]<16)return;
 const size=paperArea(pts);
 if(size<.105*w*h||size>.65*w*h)return;
 for(const q of others){
  if(Object.values(q).every((v,i)=>Math.hypot(v.x-pts[i].x,v.y-pts[i].y)<10))continue;
  if(paperArea(Object.values(q))>size*.23||paperSupport(q,p,w,h,'near')[0]>=18)return;
 }
 const diff=(r,s)=>Math.max(Math.abs(p[r]-p[s]),Math.abs(p[r+1]-p[s+1]),Math.abs(p[r+2]-p[s+2]));
 let borders=0;
 const lines=[];
 for(const [i,a] of pts.entries()){
  const b=pts[(i+1)%4],dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy),nx=dy/len,ny=-dx/len;
  if(len<95)return;
  const samples=[],strip=[];
  let colored=0,rim=0;
  for(let j=1;j<=23;j++){
   const t=j/24,x=a.x+t*dx,y=a.y+t*dy;
   const at=d=>4*(Math.round(x+d*nx)+w*Math.round(y+d*ny));
   if(chroma(at(-5))>48)colored++;
   const base=at(6);
   if(chroma(base)>26||p[base+1]<135)continue;
   rim++;
   for(let d=8;d<=28;d++){
    if(diff(base,at(d))<17||diff(base,at(d+1))<16||diff(base,at(d+2))<16)continue;
    samples.push([t,d]);
    if(p[at(d+2)+1]<80&&p[at(d+5)+1]<80){
     for(let k=d+5;k<=32;k++)if(p[at(k)+1]>100&&p[at(k+1)+1]>100){strip.push([t,k]);break}
    }
    break;
   }
  }
  if(colored<17)return;
  let shift=1,slope=0;
  if(rim>=18){
   const fit=fitSide(strip,len,false)||fitSide(samples,len,false);
   if(!fit)return;
   shift=fit.shift;slope=fit.slope;borders++;
  }else if(rim>=15)return;
  lines.push({x:a.x+nx*shift,y:a.y+ny*shift,dx:dx+nx*slope,dy:dy+ny*slope});
 }
 if(borders<3)return;
 const out=intersect(lines);
 if(Object.values(out).some(({x,y})=>!(Math.min(x,y,w-1-x,h-1-y)>8)))return;
 if(paperSupport(out,p,w,h)[0]>=19&&paperSupport(out,p,w,h,'near')[0]>=15&&!splitPair(out,p,w,h)&&!ticketStrip(out,p,w,h))return out;
}
async function findPaper(img,scene){
 const thumb=paperThumbnail(img);
 let single=await singlePaper(img,thumb);
 const {w,h,pixels}=thumb;
 if(single){
  const box=scaledPaper(single,img,w,h);
  if(bindingEdge(box,pixels.data,w)||outerSheet(box,pixels.data,w,h))single=originalCorners(box,img,w,h);
 }
 if(thumb.prediction){
  const fit=await recoverSides(thumb,single&&scaledPaper(single,img,w,h));
  if(fit)single=originalCorners(fit,img,w,h);
 }
 // A brightly coloured note on a lined page can lose one corner to a
 // ruled line. Three matching corners and four sharp colour steps let
 // the patch under the centre recover it without guessing between pages.
 if(!single&&thumb.score>.995){
  const p=pixels.data,patch=selectedPaper(p,w,h,[.5,.5]);
  if(patch&&paperSupport(patch,p,w,h)[0]>=22&&paperSupport(patch,p,w,h,'near')[0]>=20&&
    Object.values(patch).filter(({x,y},i)=>Math.hypot(x-thumb.prediction[i].x,y-thumb.prediction[i].y)<12).length>=3)
   single=originalCorners(patch,img,w,h);
 }
 if(!scene)return single;
 if(scene.auto&&thumb.score>.95&&thumb.prediction.filter(({x,y})=>
   Math.min(x,w-x)<.2*w&&Math.min(y,h-y)<.15*h).length>=3){
  const box=single&&scaledPaper(single,img,w,h),p=pixels.data;
  if(!box||paperSupport(box,p,w,h)[0]<6){
   const better=paleBorder(p,w,h,thumb.prediction);
   if(better){single=originalCorners(better,img,w,h);scene.pale=true}
  }
 }
 if(scene.auto&&single&&thumb.score>.95){
  const box=scaledPaper(single,img,w,h),pts=Object.values(box),p=pixels.data;
  if(pts.every(q=>Math.min(q.x,q.y,w-1-q.x,h-1-q.y)>24&&!q.seam&&q.bend==null&&!q.extension)){
   const near=paperSupport(box,p,w,h,'near'),votes=paperSupport(box,p,w,h);
   // A coloured inset may compete with the actual perimeter. Refit on
   // the light side of the boundary only with evidence on all four edges.
   if(votes[0]>=21&&near[0]>=16&&near[0]<23){
    const fit=fitPaperEdges({success:true,confidence:1,corners:box},p,w,h,false,12).corners;
    if(paperSupport(fit,p,w,h,'near')[0]===23&&paperSupport(fit,p,w,h)[0]===23)
     single=originalCorners(fit,img,w,h);
   }else if(votes[0]>=18&&near[0]<10&&Math.max(img.width,img.height)>600){
    // With glare, use a continuous colour step on the original exposure.
    // scanPage still requires agreement with the small JPEG preview.
    const fit=straightSheet(box,p,w,h);
    if(fit&&paperSupport(fit,p,w,h,'near')[0]>=16&&Object.values(fit).every(({x,y},i)=>Math.hypot(x-pts[i].x,y-pts[i].y)<=16))
     single=originalCorners(fit,img,w,h);
   }
  }
 }
 if(single){
  const box=scaledPaper(single,img,w,h);
  const pair=splitPair(box,pixels.data,w,h)||ticketStrip(box,pixels.data,w,h);
  if(pair){
   scene.choices=pair.map(c=>originalCorners(c,img,w,h));
   return null;
  }
 }
 const choices=paperChoices(pixels.data,w,h);
 const area=paperArea;
 if(!thumb.prediction&&(!single||touchesFrame(single,img))){
  const border=printBorder(pixels.data,w,h,choices);
  if(border){scene.printed=true;return originalCorners(border,img,w,h)}
 }
 // Only retry an absent or frame-wide result. A shaded note on a
 // patterned desk can lose one side, while the other side is well located.
 if(thumb.uncertain&&(!single||Object.values(single).every(({x,y})=>
   Math.min(x,y,img.width-1-x,img.height-1-y)<2*Math.max(img.width,img.height)/600))){
  const p=pixels.data,patch=selectedPaper(p,w,h,[.5,.5]);
  if(patch&&paperSupport(patch,p,w,h)[0]>=22&&paperSupport(patch,p,w,h,'near')[0]>=15){
   const pts=Object.values(patch),guide=Object.values(thumb.uncertain);
   const match=pts.map(({x,y},i)=>Math.hypot(x-guide[i].x,y-guide[i].y)<25);
   // Ignore only two tiny fragments without four clear edges.
   const debris=choices.length===2&&choices.every(c=>area(Object.values(c))<w*h*.03&&paperSupport(c,p,w,h)[0]<21);
   if((!choices.length||debris)&&area(pts)>w*h*.19&&pts.every(({x,y})=>Math.min(x,y,w-1-x,h-1-y)>15)&&
      match.some((v,i)=>v&&match[(i+1)%4])&&!splitPair(patch,p,w,h)&&!ticketStrip(patch,p,w,h))
    return originalCorners(patch,img,w,h);
  }
 }
 if(!choices.length)return single;
 // Two facing pages can form one clear, complete spread. Printed panels
 // inside a single sheet also need to stay together.
 if(single){
  const outline=Object.values(single).map(({x,y})=>({x:x*w/img.width,y:y*h/img.height}));
  // A clear gap between two sheets can look like the spine of an open book.
  // Compare facing edge midpoints to the smaller sheet's width in either orientation.
  const coverage=choices.reduce((n,c)=>n+area(Object.values(c)),0)/area(outline);
  const pair=choices.length===2&&coverage>.42&&[0,1].some(axis=>{
   const box=c=>{
    const p=Object.values(c);
    const mid=(i,j)=>(p[i][axis?'y':'x']+p[j][axis?'y':'x'])/2;
    return axis?[mid(0,1),mid(2,3)]:[mid(0,3),mid(1,2)];
   };
   const [left,right]=choices.slice().sort((s,t)=>box(s)[0]-box(t)[0]);
   const a=box(left),b=box(right),gap=b[0]-a[1];
   if(gap>.17*Math.min(a[1]-a[0],b[1]-b[0]))return true;
   if(gap<4)return false;
   // A narrow but continuously dark strip separates white pages. A binding
   // has interruptions, and a shadow at a crease usually fades on one side.
   const line=(c,i,j,t)=>Object.values(c)[i][axis?'x':'y']*(1-t)+Object.values(c)[j][axis?'x':'y']*t;
   let dark=0;
   for(let j=1;j<=15;j++){
    const t=j/16,pos=axis?line(left,3,2,t):line(left,1,2,t);
    const level=d=>{
     const u=Math.round((a[1]+b[0])/2+d),v=Math.round(pos);
     return pixels.data[4*(axis?u*w+v:v*w+u)+1];
    };
    if(Math.min(level(-gap/2-5),level(gap/2+5))-level(0)>60)dark++;
   }
   return dark>=13;
  });
  const separate=pair||choices.length>=3&&choices.every((c,i)=>{
   const {topLeft:a,bottomRight:b}=c;
   return !choices.some((q,j)=>i!==j&&containsPoint(q,(a.x+b.x)/2,(a.y+b.y)/2));
  });
  const minHits=paperSupport(outline,pixels.data,w,h)[0];
  // A patterned desk can generate a few weak fragments beside a strong
  // document. Never suppress a second well defined piece of paper.
  if(scene.auto&&choices.length===2&&coverage<.25&&minHits>=20&&thumb.score>.995&&containsPoint(outline,w/2,h/2)&&
     paperSupport(outline,pixels.data,w,h,'near')[0]>=20&&choices.every(q=>
      area(Object.values(q))<w*h*.03&&paperSupport(q,pixels.data,w,h)[0]<20))return single;
  // Coloured ticket panels sharing the outer edges tile the same sheet.
  if(choices.length>=3&&coverage>.88&&coverage<1.04&&minHits>=20){
   const cx=(outline[0].x+outline[2].x)/2,cy=(outline[0].y+outline[2].y)/2;
   if(choices.every(c=>Object.values(c).every(({x,y})=>
    containsPoint(outline,x+.03*(cx-x),y+.03*(cy-y)))))return single;
  }
  if(!separate&&(minHits>=20||!touchesFrame(single,img)&&(minHits>=13||spreadCorners(outline,pixels.data,w,h)))&&choices.every(c=>{
   const {topLeft:a,bottomRight:b}=c;
   return containsPoint(outline,(a.x+b.x)/2,(a.y+b.y)/2);
  }))return single;
 }
 scene.choices=choices.map(c=>originalCorners(c,img,w,h));
 return null;
}

// Check for a coherent bow on opposite edges before replacing a failed
// full-frame contour. A straight cut can shave off an entire line of text.
function curvedSheet(c,p,w,h,{binding,refit,outward,tint}={}){
 const pts=Object.values(c);
 if(pts.some(({x,y})=>Math.min(x,y,w-x,h-y)<6))return;
 function arch(i){
  const a=pts[i],b=pts[(i+1)%4],d=pts[(i+3)%4],e=pts[(i+2)%4];
  const len=Math.hypot(b.x-a.x,b.y-a.y);
  if(len<180)return;
  const votes=[];
  for(let j=2;j<=30;j++){
   const t=j/32,x=a.x+(b.x-a.x)*t,y=a.y+(b.y-a.y)*t;
   const dx=d.x+(e.x-d.x)*t-x,dy=d.y+(e.y-d.y)*t-y;
   const dep=Math.hypot(dx,dy);
   const level=u=>{
    const i=Math.round(x+u*dx/dep),j=Math.round(y+u*dy/dep);
    if(i<0||j<0||i>=w||j>=h)return NaN;
    const k=4*(j*w+i);
    return tint?p[k+2]-p[k]:p[k+1];
   };
   let best=tint?5:outward?24:45,offset;
   const limit=Math.min(26,Math.floor(dep*.095));
   for(let u=-limit;u<=limit;u++){
    const r=tint?5:2;
    const bright=Math.min(level(u+r),level(u+r+2));
    const score=bright-Math.max(level(u-r),level(u-r-2));
    if((tint||bright>=(outward?84:160))&&score>best){best=score;offset=u}
   }
   if(offset!=null)votes.push([offset,4*t*(1-t)*dep,t]);
  }
  if(refit){
   let best;
   for(let i=-18;i<=8;i+=2){
    const bend=i/500;
    const samples=votes.map(([v,r,t])=>[t,v-r*bend]);
    const fit=fitSide(samples,len,false);
    if(!fit||fit.best<18)continue;
    const start=fit.shift,end=start+fit.slope;
    const loss=samples.reduce((s,[t,u])=>s+Math.min(3,Math.abs(u-start-t*fit.slope)),0)
        +.12*(Math.abs(start)+Math.abs(end));
    if(!best||loss<best.loss)best={start,end,bend,loss};
   }
   return best;
  }
  const median=votes.map(([v,s])=>v/s).sort((a,b)=>a-b)[votes.length>>1];
  if(votes.filter(([v,s])=>Math.abs(v-s*median)<(tint?5:3)).length>=(tint?17:16))return median;
 }
 // A bowed page can fill the frame. Fitting straight lines through it
 // may push the corners outside the image. Recover both outer arcs.
 if(refit){
  const edges=pts.map((_,i)=>arch(i));
  const i=[0,1].find(j=>edges[j]?.bend<=-.008&&edges[j+2]?.bend<=-.008);
  if(i==null||edges.filter(Boolean).length<3)return;
  const page=intersect(pts.map((a,j)=>{
   const b=pts[(j+1)%4],dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);
   const {start=0,end=0}=edges[j]||{};
   return {x:a.x-dy*start/len,y:a.y+dx*start/len,dx:dx-dy*(end-start)/len,dy:dy+dx*(end-start)/len};
  }));
  const next=Object.values(page);
  next[i].bend=edges[i].bend;
  next[i+2].bend=edges[i+2].bend;
  if(next.every(({x,y},j)=>Math.min(x,y,w-1-x,h-1-y)>=1&&Math.hypot(x-pts[j].x,y-pts[j].y)<20))return page;
  return;
 }
 if(binding!=null){
  const opposite=(binding+2)%4,rise=arch(opposite);
  if(rise>.012&&rise<.055){
   pts[opposite].bend=rise;
   pts[binding].bend=0;
   return c;
  }
  return;
 }
 for(let i=0;i<2;i++){
  const a=arch(i),b=arch(i+2);
  if(outward){
   // Both sides of a curled page can bow away from its centre.
   if(a<-.012&&b<-.012&&Math.min(a,b)>-.055){
    const page=Object.fromEntries(Object.entries(c).map(([k,v])=>[k,{...v}]));
    const edges=Object.values(page);
    edges[i].bend=a;edges[i+2].bend=b;
    const votes=paperSupport(edges,p,w,h);
    if(tint?votes[0]>=8&&votes[1]>=16&&votes[2]>=21:votes[0]>=10&&votes[1]>=22)return page;
   }
   continue;
  }
  if(a*b<0&&Math.min(Math.abs(a),Math.abs(b))>.019&&Math.max(Math.abs(a),Math.abs(b))<.085){
   pts[i].bend=a;pts[i+2].bend=b;
   return c;
  }
 }
}
// A fold between two similar pages can have almost no colour step.
// Require a continuous valley, with paper extending out to the frame.
// An isolated ruled line inside a sheet should still show desk beyond it.
function openPage(corners,p,w,h,votes){
 const pts=Object.values(corners);
 if(votes[1]<11||votes[2]<19)return;
 for(let i=0;i<4;i++){
  const [a,b,c,d]=pts.map((_,j)=>pts[(i+j)%4]);
  const side=q=>[q.y,w-1-q.x,h-1-q.y,q.x][i];
  const length=Math.hypot(b.x-a.x,b.y-a.y);
  if(length<210||Math.max(side(a),side(b))>64)continue;
  const samples=[];
  for(let j=1;j<24;j++){
   const t=j/24,x=a.x+(b.x-a.x)*t,y=a.y+(b.y-a.y)*t;
   const dx=d.x+(c.x-d.x)*t-x,dy=d.y+(c.y-d.y)*t-y,len=Math.hypot(dx,dy);
   const sample=k=>{
    const u=Math.round(x+dx*k/len),v=Math.round(y+dy*k/len);
    return u>=0&&u<w&&v>=0&&v<h?p[4*(u+v*w)+1]:NaN;
   };
   const end=[Math.round(x),w-1+w*Math.round(y),w*(h-1)+Math.round(x),w*Math.round(y)][i];
   if(p[end*4+1]<110)continue;
   let best=votes[1]===23?4:7,at;
   for(let k=-7;k<=Math.min(48,len*.16);k++){
    const u=sample(k-5),v=sample(k+5),base=sample(k);
    if(Math.min(u,v)<125||Math.abs(u-v)>34)continue;
    const dip=Math.min(u,v)-base;
    if(dip>best){best=dip;at=k}
   }
   if(at!=null)samples.push([t,at]);
  }
  const fit=fitSide(samples,length,false);
  if(!fit||fit.best<16)continue;
  const shift=(u,v,k)=>{
   const scale=k/Math.hypot(v.x-u.x,v.y-u.y);
   return {x:u.x+(v.x-u.x)*scale,y:u.y+(v.y-u.y)*scale};
  };
  pts[i]=shift(a,d,fit.shift);
  pts[i].seam=fit.best;
  pts[(i+1)%4]=shift(b,c,fit.shift+fit.slope);
  return Object.fromEntries(Object.keys(corners).map((k,j)=>[k,pts[j]]));
 }
}
// A spiral has repeated dark loops across most of the bound edge.
// Fit that edge locally, leaving the unbound corners to the model.
function spiralPage(c,p,w,h){
 const pts=Object.values(c);
 for(let i=0;i<4;i++){
  const a=pts[i],b=pts[(i+1)%4],dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);
  if(len<190)continue;
  const gaps=[];
  let last,ink=false;
  for(let j=0;j<len;j++){
   const x=Math.round(a.x+dx*j/len),y=Math.round(a.y+dy*j/len);
   const dark=p[(x+y*w)*4+1]<90;
   if(dark&&!ink){
    if(last!=null)gaps.push(j-last);
    last=j;
   }
   ink=dark;
  }
  if(gaps.length<12)continue;
  const pitch=gaps.sort((a,b)=>a-b)[gaps.length>>1];
  const regular=gaps.filter(g=>Math.abs(g-pitch)<pitch*.22);
  if(pitch<8||regular.length<12||regular.length*pitch<len*.65)continue;
  const fit=fitPaperEdges({success:true,corners:c,confidence:1},p,w,h,false,8).corners;
  const page=Object.fromEntries(Object.keys(c).map((k,j)=>[k,j===i||j===(i+1)%4?fit[k]:c[k]]));
  return curvedSheet(page,p,w,h,{binding:i})||page;
 }
}

async function singlePaper(img,thumb,forStrip=false){
 const {c,ctx,pixels,w,h}=thumb;
 const p=pixels.data;
 // locatePaper sometimes reuses the canvas for the blue channel.
 const net=window.cornerNet&&await window.cornerNet(c).catch(()=>null);
 if(net?.score>=.75){thumb.prediction=Object.values(net.corners).map(({x,y})=>({x,y}));thumb.score=net.score;}
 const traces=[];
 const original=await findClassicPaper(img,c,ctx,p,w,h,traces);
 if(!net)return original;
 const scaled=original&&Object.values(original).map(({x,y})=>({x:x*w/img.width,y:y*h/img.height}));
 if(net.score>=.95&&(!original||touchesFrame(original,img))&&paperSupport(net.corners,p,w,h)[1]>=19){
  const curved=curvedSheet(net.corners,p,w,h);
  if(curved)return originalCorners(curved,img,w,h);
 }
 if(!forStrip&&net.score>.995&&paperSupport(net.corners,p,w,h)[1]<17&&
    (!scaled||paperSupport(scaled,p,w,h)[0]<22)){
  const bowed=curvedSheet(net.corners,p,w,h,{outward:true});
  if(bowed)return originalCorners(bowed,img,w,h);
  // In shadow the desk can be as bright as a curled notebook. Confirm
  // both arcs by colour when the two straight edges stay sharp.
  if(paperSupport(net.corners,p,w,h,'near')[2]>=18){
   const page=curvedSheet(net.corners,p,w,h,{outward:true,tint:true});
   if(page)return originalCorners(page,img,w,h);
  }
 }
 const guide=fitGuide(net,p,w,h,scaled);
 let chosen=await guidedPaper(guide,pixels,scaled,forStrip).catch(()=>null);
 // A sheet on a larger board may score poorly. Trust a colour region
 // only when it independently confirms all four predicted boundaries.
 if(!chosen&&net.score<.95&&paperSupport(net.corners,p,w,h)[0]>=18){
  const patch=paperAt(p,w,h,[.5,.5]);
  const pts=Object.values(net.corners);
  if(patch&&paperSupport(patch,p,w,h)[0]>=18&&Object.values(patch).every(({x,y},i)=>
    Math.hypot(x-pts[i].x,y-pts[i].y)<18&&Math.hypot(x-pts[(i+1)%4].x,y-pts[(i+1)%4].y)>60))chosen=patch;
 }
 if(!chosen&&(!original||touchesFrame(original,img))){
  // The ordinary contour pass excludes small stationery. Retry on the
  // unmodified thumbnail only when no complete sheet survived.
  ctx.putImageData(pixels,0,0);
  const note=await scanic.scanDocument(c,{maxProcessingDimension:600,
   minDocumentCoverageRatio:.025,applyDilation:false}).catch(()=>null);
  if(note?.success)chosen=smallNote(note.corners,p,w,h);
 }
 // In a busy scene the contour may be the whole table. Try the region
 // under the centre only if the model and the contour lack a usable edge.
 if(!chosen&&net.score>=.95&&paperSupport(net.corners,p,w,h)[1]<10&&
    (!scaled||paperSupport(scaled,p,w,h)[1]<10)){
  // The centre can fall in the gap between a document and a caption.
  const patch=paperAt(p,w,h,[.5,.5])||(!original&&paperAt(p,w,h,[.5,.36]));
  if(patch&&paperSupport(patch,p,w,h)[1]>=21){
   const points=Object.values(patch);
   const area=points.reduce((s,a,i)=>s+a.x*points[(i+1)%4].y-a.y*points[(i+1)%4].x,0);
   // One edge can overlap another sheet. Multiple crossings suggest
   // a printed box within the same sheet; leave it for manual review.
   if(area>w*h*.32&&points.filter((a,i)=>cutsWriting(a,points[(i+1)%4],p,w,h)).length<=1)chosen=patch;
  }
 }
 // Refit a tentative outline only when no reliable full contour backed
 // it up. Leave a fully supported edge or a complete contour alone.
 if(chosen&&(!scaled||touchesFrame(original,img)||net.score<.95)){
  const strength=paperSupport(chosen,p,w,h)[0];
  if(strength>=14&&strength<23){
   const fit=fitPaperEdges({success:true,confidence:1,corners:chosen},p,w,h,false,10).corners;
   if(Object.values(fit).every(({x,y})=>x>=0&&y>=0&&x<w&&y<h)&&
      paperSupport(fit,p,w,h)[0]>=strength)chosen=fit;
  }
 }
 if(net.score<.95||!scaled||paperSupport(scaled,p,w,h)[0]<20)
  chosen=closePage(net.corners,p,w,h)||chosen;
 const contour=chosen||scaled;
 if(net.score>=.95){
  const pts=contour&&Object.values(contour),hits=pts&&paperSupport(pts,p,w,h);
  let region;
  if(!hits||hits[1]<20)region=splitRegion(Object.values(net.corners),p,w,h);
  if(!region&&pts&&hits[0]<20&&hits[1]<=21)region=foldedRegion(pts,p,w,h);
  // If an inner contour disagrees with the model, check the original
  // contour candidates for one supported by both the model and the edges.
  if(!region&&pts){
   const expected=Object.values(net.corners);
   const agrees=(a,d)=>a.every(({x,y},i)=>Math.hypot(x-expected[i].x,y-expected[i].y)<d);
   if(!agrees(pts,32)){
    const match=traces.find(c=>agrees(Object.values(c),12)&&paperSupport(c,p,w,h)[0]>=21);
    if(match)region=fitPaperEdges({corners:match,success:true,confidence:1},p,w,h,false,10).corners;
   }
  }
  if(!region&&chosen&&!forStrip&&hits[0]>=20&&pts.some(({x,y})=>Math.min(x,y,w-1-x,h-1-y)<15)&&
     paperSupport(pts,p,w,h,'near')[0]<18){
   const fit=fitPaperEdges({success:true,confidence:1,corners:chosen},p,w,h,false,6).corners;
   if(paperSupport(fit,p,w,h,'near')[0]>=22)region=fit;
  }
  if(!region&&pts)region=steepPage(pts,p,w,h,traces);
  if(!region&&pts&&hits[0]<18)region=await separatedPaper(pts,p,w,h,c,ctx);
  if(!region&&!scaled&&pts&&hits[0]<18){
   const lengths=pts.map((a,i)=>Math.hypot(a.x-pts[(i+1)%4].x,a.y-pts[(i+1)%4].y));
   if(lengths.every((l,i)=>l<1.2*lengths[(i+2)%4]))region=layeredPaper(pts,p,w,h,true);
  }
  if(!region&&(!hits||hits[0]<13))region=parallelMargins(traces,p,w,h);
  if(!region&&!scaled){
   const votes=paperSupport(net.corners,p,w,h);
   if(votes[0]<18&&votes[2]>=20)region=layeredPaper(Object.values(net.corners),p,w,h);
  }
  if(region)return originalCorners(region,img,w,h);
  // A shaded edge may only give a few close-range votes. Recheck
  // all four sides from the model before trusting a rule or binding.
  if(!forStrip&&net.score>.99&&hits&&hits[1]>=20&&pts.every(q=>!q.bend&&!q.extension)){
   const near=paperSupport(pts,p,w,h,'near');
   if(near[0]<5&&(hits[0]<18||near[1]<12)){
    const fit=straightSheet(thumb.prediction,p,w,h,false,true);
    const fine=fit&&paperSupport(fit,p,w,h,'near')[0];
    // A new, hard edge on all four sides is often an inset printed box.
    if(fit&&fine<10&&(paperSupport(fit,p,w,h)[0]>=hits[0]+3||fine>=near[0]+2))
     return originalCorners(fit,img,w,h);
   }
  }
  if(!forStrip&&net.score>=.995&&guide!==net&&paperSupport(guide.corners,p,w,h)[0]>=20&&
     Object.values(guide.corners).some(({x,y})=>Math.min(x,y,w-1-x,h-1-y)<1)){
   const page=curvedSheet(net.corners,p,w,h,{refit:true});
   if(page)return originalCorners(page,img,w,h);
  }
  if(!forStrip&&net.score>=.995&&(!hits||hits[0]<20)){
   const support=paperSupport(net.corners,p,w,h);
   const page=support[0]>=18?spiralPage(net.corners,p,w,h):openPage(net.corners,p,w,h,support);
   if(page)return originalCorners(page,img,w,h);
  }
 }
 if(!forStrip&&!chosen&&net.score<.95)thumb.uncertain=net.corners;
 if(!contour&&net.score<.95)return originalCorners(paperAt(p,w,h,[.5,.5],'pale'),img,w,h);
 const book=contour&&spreadCorners(contour,p,w,h);
 if(book)chosen=book;
 else if(contour)chosen=refineEnd(contour,p,w,h)||chosen;
 return originalCorners(chosen,img,w,h)||original;
}

// Count consistent colour changes across each side, at two distances.
// Use the weakest sides to reject internal text boxes and desk shadows.
function paperSupport(corners,p,w,h,mode){
 const points=Object.values(corners);
 const hits=points.map((a,i)=>{
  if(a.seam)return a.seam;
  const b=points[(i+1)%4],dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);
  let count=0;
  const prev=points[(i+3)%4],rise=a.bend?a.bend*Math.hypot(prev.x-a.x,prev.y-a.y):0;
  for(let j=2;j<=24;j++){
   const t=j/26,offset=4*t*(1-t)*rise;
   const x=a.x+dx*t-dy*offset/len,y=a.y+dy*t+dx*offset/len;
   const pixel=d=>4*(Math.min(h-1,Math.max(0,Math.round(y+dx*d/len)))*w+
    Math.min(w-1,Math.max(0,Math.round(x-dy*d/len))));
   if(mode==='light'){
    const inside=p[pixel(9)+1],outside=p[pixel(-9)+1];
    if(outside>100&&inside-outside>=3&&inside-outside<=38)count++;
    continue;
   }
   const contrast=d=>{
    const u=pixel(d),v=pixel(-d);
    return Math.max(Math.abs(p[u]-p[v]),Math.abs(p[u+1]-p[v+1]),Math.abs(p[u+2]-p[v+2]));
   };
   if(mode==='near'?contrast(2)>20&&contrast(4)>20:contrast(6)>10&&contrast(10)>10)count++;
  }
  return count;
 });
 return hits.sort((a,b)=>a-b);
}

async function guidedPaper(net,pixels,classic,forStrip,retry=true){
 const {data:p,width:w,height:h}=pixels;
 if(!net||net.score<.95)return null;
 const pts=Object.values(net.corners);
 let area=0;
 for(let i=0;i<4;i++){
  const a=pts[i],b=pts[(i+1)%4],c=pts[(i+2)%4];
  area+=a.x*b.y-a.y*b.x;
  if(Math.min(a.x,a.y,w-1-a.x,h-1-a.y)<2||
   (b.x-a.x)*(c.y-b.y)-(b.y-a.y)*(c.x-b.x)<w*h*.009)return null;
 }
 area/=2*w*h;
 if(area<.025||area>.82)return null;
 const hits=paperSupport(pts,p,w,h);
 // A small sheet can occupy just a few cells of the model input. Retry
 // once with more detail, accepting only a stronger four-sided outline.
 if(retry&&area<.09&&hits[0]<12){
  const x=pts.reduce((s,q)=>s+q.x,0)/4,y=pts.reduce((s,q)=>s+q.y,0)/4;
  const scale=Math.max(.42,Math.min(.88,3.3*Math.max(...pts.map(q=>Math.max(Math.abs(q.x-x)/w,Math.abs(q.y-y)/h)))));
  const crop=document.createElement('canvas');
  crop.width=Math.round(w*scale);crop.height=Math.round(h*scale);
  const left=Math.round(Math.max(0,Math.min(w-crop.width,x-crop.width/2)));
  const top=Math.round(Math.max(0,Math.min(h-crop.height,y-crop.height/2)));
  crop.getContext('2d').putImageData(pixels,-left,-top);
  const close=await window.cornerNet(crop);
  if(close&&close.score>=.95){
   for(const q of Object.values(close.corners)){q.x+=left;q.y+=top}
   const better=paperSupport(close.corners,p,w,h);
   if(better[0]>=12)return guidedPaper(close,pixels,classic,forStrip,false);
  }
 }
 if(hits[0]<(area<.2?4:8)||hits[1]<13)return null;
 const prior=classic&&paperSupport(classic,p,w,h);
 const clipped=classic&&classic.some(q=>Math.min(q.x,q.y,w-q.x,h-q.y)<2);
 if(prior&&prior[0]>=11&&!(clipped&&net.score>.995&&hits[1]>=16)){
  const delta=Math.max(...classic.map((a,i)=>Math.hypot(pts[i].x-a.x,pts[i].y-a.y)));
  if(delta<8||(prior[0]>=hits[0]&&prior[1]>=hits[1]+4))return null;
  // Averaging can pull a supported paper edge onto the sheet underneath.
  // For a strip, keep the shared outline balanced before dividing its width.
  if(!forStrip&&delta<20&&hits[0]>=19)return net.corners;
  if(delta<20){
   for(const [i,a] of pts.entries()){
    a.x=(a.x+classic[i].x)*.5;
    a.y=(a.y+classic[i].y)*.5;
   }
  }else if(prior[0]>hits[0]+3)return null;
 }
 // Patterns on a busy wall can resemble writing beyond the sheet.
 const clear=net.score>.995&&area<.8&&(!classic||clipped)&&hits[0]>=12;
 if(!clear&&hits[0]<14&&pts.some((a,i)=>cutsWriting(a,pts[(i+1)%4],p,w,h)))return null;
 return net.corners;
}

async function findClassicPaper(img,c,ctx,p,w,h,traces){
 const full=await locatePaper(img,c,ctx,p,w,h,traces);
 if(Math.min(w,h)<150||full&&!touchesFrame(full,img))return full;
 const partial=partialPaper(p,w,h,img);
 if(!partial)return full;
 if(!full)return partial.corners;
 // When a page fills the frame, a notebook rule can close an open side.
 // Only override a near-frame contour if a whole side differs substantially.
 if(partial.sides<2)return full;
 const from=Object.values(full),to=Object.values(partial.corners);
 for(let i=0;i<4;i++){
  const axis=i%2?'x':'y',size=i%2?img.width:img.height;
  const shift=j=>(to[j][axis]-from[j][axis])*(i===0||i===3?-1:1)/size;
  const a=shift(i),b=shift((i+1)%4);
  if(Math.min(a,b)>.06||partial.sides===4&&Math.max(a,b)<-.08)return partial.corners;
 }
 return full;
}

// Estimate a line from agreeing edge samples along one side of the sheet.
function fitSide(samples,len,outer,close=false){
 let best=0,shift=0,slope=0;
 for(const [s,u] of samples)for(const [t,v] of samples){
  if(t-s<(outer ? .37 : .48))continue;
  const m=(v-u)/(t-s),k=u-s*m;
  if(Math.abs(m)>len*.18||close&&Math.min(k,k+m)<0)continue;
  let count=0;
  for(const [x,y] of samples)if(Math.abs(y-k-m*x)<2.6)count++;
  if(count>best){best=count;shift=k;slope=m}
 }
 // A cropped side can use fewer votes. Close-ups need all four sides.
 const partial=outer&&best>=10&&Math.min(shift,shift+slope)<-2;
 if(close?best<20:best<13&&!partial)return;
 let sx=0,sy=0,xx=0,xy=0,n=0;
 for(const [x,y] of samples)if(Math.abs(y-shift-slope*x)<2.6){
  sx+=x;sy+=y;xx+=x*x;xy+=x*y;n++;
 }
 slope=(n*xy-sx*sy)/(n*xx-sx*sx);
 return {shift:(sy-slope*sx)/n,slope,best};
}

// A close-up can lose the last few pixels around the page at model resolution.
// Search inwards from the photo edges, capping contrast so ink cannot outvote
// a narrow, but persistent, transition between the paper and the table.
function closePage(guide,p,w,h){
 const pts=Object.values(guide),short=Math.min(w,h);
 if(short<150||pts.some(({x,y})=>Math.min(x,w-x)>w*.22||Math.min(y,h-y)>h*.22))return;
 const contrast=(a,b)=>Math.max(Math.abs(p[a]-p[b]),Math.abs(p[a+1]-p[b+1]),Math.abs(p[a+2]-p[b+2]));
 const lines=[];
 for(const [x,y,dx,dy,len,depth] of [
  [0,0,1,0,w,h],[w-1,0,0,1,h,w],[w-1,h-1,-1,0,w,h],[0,h-1,0,-1,h,w]
 ]){
  const step=4*(dx*w-dy),samples=[];
  for(let j=2;j<=30;j++){
   const t=j/32,first=4*(y*w+x+Math.round(t*(len-1))*(dy*w+dx));
   let best=0,at=0;
   for(let d=2;d<depth*.16;d++){
    const k=first+d*step;
    const diff=Math.min(contrast(k-2*step,k+2*step),contrast(k-Math.min(d,6)*step,k+5*step));
    const value=Math.min(diff,40)/(1+d*.1);
    if(diff>=16&&value>best){best=value;at=d}
   }
   if(at)samples.push([t,at]);
  }
  const fit=fitSide(samples,len-1,true,true);
  if(!fit)return;
  const d=fit.shift+1,m=fit.slope/(len-1);
  lines.push({x:x-dy*d,y:y+dx*d,dx:dx-dy*m,dy:dy+dx*m});
 }
 const corners=intersect(lines);
 if(Object.values(corners).every(({x,y},i)=>x>=0&&y>=0&&x<w&&y<h&&
    Math.hypot(x-pts[i].x,y-pts[i].y)<short*.12)&&paperSupport(corners,p,w,h)[0]>=16)return corners;
}

// A bowed edge may line up at mid-page but miss one corner. Only move
// an endpoint with weak contrast and a consistent nearby paper edge.
function refineEnd(corners,p,w,h){
 const pts=Object.values(corners);
 const close=pts.some(({x,y})=>Math.min(x,y,w-1-x,h-1-y)<18);
 if(close&&(pts.some(q=>q.bend!=null||q.seam||q.extension)||paperSupport(pts,p,w,h,'near')[0]<18))return;
 let moved=false;
 for(let i=0;i<4;i++)for(const sign of [1,-1]){
  const a=pts[i],b=pts[(i+sign+4)%4],dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);
  if(len<(close?270:120))continue;
  const nx=-sign*dy/len,ny=sign*dx/len;
  const offsets=[];
  let contrast=0;
  for(let j=0;j<6;j++){
   const t=close?(j+1)/100:(j+2)/60;
   const x=a.x+dx*t,y=a.y+dy*t;
   const px=d=>{
    const u=Math.round(x+nx*d),v=Math.round(y+ny*d);
    return u>=0&&u<w&&v>=0&&v<h?p[4*(u+w*v)+1]:NaN;
   };
   contrast+=Math.abs(px(2)-px(-2));
   if(!close&&contrast>=90)break;
   let best=close?45:25,peak;
   for(let d=-15;d<=(close?2:15);d++){
    const inside=Math.min(px(d+1),px(d+3));
    if(inside<(close?90:120))continue;
    const rise=inside-Math.max(px(d-1),px(d-(close?2:3)));
    if(rise>best){best=rise;peak=d}
   }
   if(peak==null)break;
   offsets.push(peak);
  }
  if(offsets.length!==6)continue;
  // Extrapolate the six evenly spaced offsets back to the corner.
  const slope=offsets.reduce((s,n,j)=>s+n*(j-2.5),0)/17.5;
  const d=offsets.reduce((s,n)=>s+n,0)/6-slope*(close?3.5:4.5);
  // Close-up paper tips can curl out beyond the fitted straight edge.
  // Follow only a short, smooth outward bend and keep a visible margin.
  if(close){
   if(d<-6&&d>=-13&&slope>.55&&offsets.every((v,j)=>Math.abs(v-d-(j+1)*slope)<2)){
    const x=a.x+nx*d*.45,y=a.y+ny*d*.45;
    if(Math.min(x,y,w-1-x,h-1-y)>7){pts[i]={x,y};moved=true}
   }
   continue;
  }
  if(Math.abs(d)<9||Math.abs(d)>16||offsets.some((v,j)=>Math.abs(v-d-(j+2)*slope)>2))continue;
  if(moved)return;
  const step=6*Math.sign(d);
  pts[i]={x:a.x+nx*step,y:a.y+ny*step};
  moved=true;
 }
 if(moved){
  const [topLeft,topRight,bottomRight,bottomLeft]=pts;
  return {topLeft,topRight,bottomRight,bottomLeft};
 }
}

// A dark line of handwriting or a desk corner can pull one corner off the page.
// Fit each paper edge to a consensus of light-to-dark transitions along its length.
function fitPaperEdges(r,p,w,h,outer=false,band=0,colour=false){
 const chroma=i=>Math.abs(p[i]-p[i+2]);
 if(!r?.success||!r.corners||r.confidence<.55)return r;
 const pts=Object.values(r.corners),radius=band||Math.round(Math.min(w,h)*(outer ? .18 : .115));
 let fitted=0;
 const lines=pts.map((a,i)=>{
  const b=pts[(i+1)%4],dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);
  const nx=-dy/len,ny=dx/len;
  const samples=[];
  for(let j=1;j<24;j++){
   const t=j/24,x=a.x+t*dx,y=a.y+t*dy;
   let peak=0,at=0;
   for(let d=outer?2:-radius;d<=radius;d++){
    const u=x+nx*d,v=y+ny*d;
    if(u<2||u>=w-2.5||v<2||v>=h-2.5)continue;
    const inside=4*(Math.round(v+ny*2)*w+Math.round(u+nx*2));
    const outside=4*(Math.round(v-ny*2)*w+Math.round(u-nx*2));
    if(outer){
     // On a pale desk brightness can match the paper. Check the colour
     // change as well, across a wide enough band to reject thin pen strokes.
     const far=4*(Math.round(y+ny*Math.max(0,d-7))*w+Math.round(x+nx*Math.max(0,d-7)));
     const more=4*(Math.round(v+ny*6)*w+Math.round(u+nx*6));
     if(p[inside+1]<100)continue;
     const color=Math.min(chroma(outside),chroma(far))-chroma(inside);
     const light=Math.min(p[inside+1],p[more+1])-Math.max(p[outside+1],p[far+1]);
     const value=Math.max(color/12,light/40)/(1+d*.04);
     if((color>=8||light>18)&&value>peak){peak=value;at=d}
     continue;
    }
    const diff=colour?Math.max(Math.abs(p[inside]-p[outside]),Math.abs(p[inside+1]-p[outside+1]),Math.abs(p[inside+2]-p[outside+2])):
     (p[inside+1]-p[outside+1]+2*(p[inside+2]-p[outside+2]))/3;
    const value=diff/(1+Math.abs(d)*.035);
    if(diff>23&&value>peak){peak=value;at=d}
   }
   if(peak)samples.push([t,at]);
  }
  const fit=fitSide(samples,len,outer);
  let shift=0,slope=0;
  if(fit){
   shift=fit.shift;slope=fit.slope;
   if(outer&&Math.max(shift,shift+slope)<.05*Math.min(w,h)&&Math.min(shift,shift+slope)>=0){
    // A curled sheet can rise towards its corners. Keep the outermost
    // coherent end samples rather than cutting the first line of text.
    const lift=end=>{
     let pad=2;
     for(const [t,d] of samples){
      const diff=shift+slope*t-d;
      if(Math.abs(t-end)<.19&&diff>0&&diff<16)pad=Math.max(pad,diff+2);
     }
     return pad;
    };
    const left=lift(0),right=lift(1);
    shift-=left;
    slope+=left-right;
   }
   if(outer&&Math.min(shift,shift+slope)<-2){
    shift-=2;
   }
   if(fit.best>12)fitted++;
  }
  return {x:a.x+nx*shift,y:a.y+ny*shift,dx:dx+nx*slope,dy:dy+ny*slope};
 });
 if(fitted<(band?2:3))return outer?null:r;
 const corners=intersect(lines);
 if(!Object.values(corners).every(({x,y},i)=>Math.hypot(x-pts[i].x,y-pts[i].y)<radius*1.35))return outer?null:r;
 return {...r,corners};
}

// Refit a weak model outline within a narrow band. Wide searches tend to
// latch onto the table underneath a small page or onto ink in the margin.
function fitGuide(net,p,w,h,prior){
 if(!net||net.score<.95)return net;
 const hits=paperSupport(net.corners,p,w,h);
 if(hits[0]>=19||hits[2]<16||(prior&&paperSupport(prior,p,w,h)[0]>=15))return net;
 const fit=fitPaperEdges({success:true,confidence:net.score,corners:net.corners},p,w,h,false,hits[0]<10?20:12).corners;
 const better=paperSupport(fit,p,w,h);
 if(better[0]>=hits[0]+4&&better[1]>=hits[1]-2)return {...net,corners:fit};
 return net;
}

function smallNote(c,p,w,h){
 if(!c)return null;
 const pts=Object.values(c);
 let area=0;
 for(const [i,a] of pts.entries()){
  const b=pts[(i+1)%4];
  if(Math.min(a.x,a.y,w-a.x,h-a.y)<10||Math.hypot(a.x-b.x,a.y-b.y)<60)return null;
  area+=a.x*b.y-a.y*b.x;
 }
 area/=2*w*h;
 if(area<.026||area>.165||paperSupport(pts,p,w,h)[0]<17)return null;
 // A box drawn on a sheet also has four edges. Require a bright
 // interior and a sustained transition across the surrounding margin.
 for(const [i,a] of pts.entries()){
  const b=pts[(i+1)%4],dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);
  let bright=0;
  for(let j=1;j<=16;j++){
   const sample=d=>p[4*(Math.round(a.y+dy*j/17+dx*d/len)*w+Math.round(a.x+dx*j/17-dy*d/len))+1];
   if(sample(7)>110&&sample(7)>sample(-7)+24)bright++;
  }
  if(bright<9)return null;
 }
 return c;
}

// The top edge of a spread dips into the binding. A straight line through
// the middle cuts the outer corners and a book cover looks like a larger page.
function spreadCorners(corners,p,w,h){
 const [a,b,c,d]=Object.values(corners),width=b.x-a.x;
 if(width<w*.55||c.x-d.x<w*.55||Math.min(d.y-a.y,c.y-b.y)<h*.4||
    Math.abs(b.y-a.y)>width*.2||width<h*.8)return null;
 const paper=(x,y)=>p[4*(y*w+x)+1]>105;
 function rim(x,base,dir,range){
  x=Math.round(x);
  if(x<1||x>=w-1)return null;
  for(let t=-12;t<=range;t++){
   const y=Math.round(base+t*dir);
   if(y<2||y>=h-2)continue;
   if(paper(x,y)&&paper(x,y+dir)&&paper(x,y+2*dir))return y;
  }
  return null;
 }
 const depth=[];
 for(let j=1;j<20;j++){
  const t=j/20,y=a.y+(b.y-a.y)*t;
  const at=rim(a.x+width*t,y,1,h*.19);
  if(at===null)return null;
  depth.push(at-y);
 }
 const dip=Math.max(...depth.slice(7,12));
 if(depth.filter(v=>v>dip*.58).length<4||dip<Math.max(...depth.slice(0,3),...depth.slice(-3),0)+h*.035||
    depth.filter((v,i)=>i&&Math.abs(v-depth[i-1])>h*.042).length>1)return null;
 function side(top,bottom,sign){
  let best=Infinity,point;
  for(let i=-4;i<width*.09;i++){
   const x=Math.round(top.x)+i*sign;
   const y=rim(x,top.y,1,16);
   if(y!==null&&y+i*.08<best){best=y+i*.08;point={x,y}}
  }
  if(!point)return null;
  if(Math.abs(point.x-top.x)<width*.02)point.x=top.x;
  const x=bottom.x+(point.x-top.x)*(c.x-d.x)/width;
  const y=rim(x+sign*7,bottom.y,-1,18);
  if(y===null||Math.min(x,w-1-x)<1)return null;
  return [point,{x,y}];
 }
 const l=side(a,d,1),r=side(b,c,-1);
 if(!l||!r)return null;
 return {topLeft:l[0],topRight:r[0],bottomRight:r[1],bottomLeft:l[1]};
}

async function locatePaper(img,c,ctx,p,w,h,traces){
 const detect=async applyDilation=>{
  const r=await scanic.scanDocument(c,{maxProcessingDimension:600,
   minDocumentCoverageRatio:.16,applyDilation}).catch(()=>null);
  if(traces&&r?.success&&r.confidence>=.55)traces.push(r.corners);
  return r;
 };

 // When no reliable contour closes, look for four long colour steps.
 // Score just 31 cross sections per side, never a full-resolution Hough map.
 function recover(){
  const lines=[];
  const contrast=(a,b)=>Math.max(Math.abs(p[a]-p[b]),Math.abs(p[a+1]-p[b+1]),Math.abs(p[a+2]-p[b+2]));
  for(const [x,y,dx,dy,len,depth] of [[0,0,1,0,w,h],[w-1,0,0,1,h,w],
    [w-1,h-1,-1,0,w,h],[0,h-1,0,-1,h,w]]){
   const step=4*(dx*w-dy),limit=Math.round(depth*.6);
   const edges=new Uint8Array(32*limit);
   for(let j=1;j<32;j++){
    const start=4*(y*w+x+Math.round(j*len/32)*(dy*w+dx));
    for(let d=4;d<limit-1;d++){
     const i=start+d*step,u=i+2*step,v=i-2*step,a=i+7*step,b=i-Math.min(7,d)*step;
     if(p[u+1]<45||p[a+1]<45)continue;
     // A page margin stays smooth on the inside of the step, even when the
     // desk has a repeating grain or a cast shadow makes the paper darker.
     const strength=Math.min(contrast(u,v),contrast(a,b));
     if(strength<5)continue;
     const smooth=Math.max(contrast(a,u),contrast(a,i+11*step));
     if(strength<6&&smooth>3)continue;
     const texture=Math.max(smooth,contrast(a,i+4*step));
     if(texture>Math.max(6,Math.min(10,strength*.4)))continue;
     const k=j*limit+d;
     edges[k-1]=edges[k]=edges[k+1]=1;
    }
   }
   // Only observed edges vote. This leaves room to search slopes up to
   // 0.8 (about 39 degrees) without walking the whole image per slope.
   let best=0,base=0,slope=0;
   const marks=Array.from({length:32},()=>[]),counts=new Uint8Array(depth);
   for(let k=limit;k<edges.length;k++)if(edges[k])marks[Math.floor(k/limit)].push(k%limit);
   for(let rise=-Math.floor(len/5);rise<=len/5;rise++){
    const m=rise/8;
    counts.fill(0);
    for(let j=1;j<32;j++){
     const offset=Math.round((j-16)*m);
     for(const d of marks[j])if(d>=offset&&d-offset<depth)counts[d-offset]++;
    }
    for(let center=5;center<depth*.46;center+=2){
     let sum=counts[center];
     // Prefer an outer page edge to a strong horizontal rule within the text.
     sum/=1+center*2/depth;
     if(sum>best){best=sum;base=center;slope=m}
    }
   }
   const marksOnSide=[];
   let n=0,sx=0,sy=0,xx=0,xy=0;
   for(let j=1;j<32;j++){
    const pos=Math.round(base+(j-16)*slope);
    if(pos<0||pos>=limit||!edges[j*limit+pos])continue;
    let left=pos,right=pos;
    while(left>0&&pos-left<5&&edges[j*limit+left-1])left--;
    while(right<limit-1&&right-pos<5&&edges[j*limit+right+1])right++;
    const t=j*len/32,at=(left+right)/2;
    marksOnSide.push(dx?x+dx*t:y+dy*t);
    n++;sx+=t;sy+=at;xx+=t*t;xy+=at*t;
   }
   if(n<10)return null;
   const m=(n*xy-sx*sy)/(n*xx-sx*sx),k=(sy-sx*m)/n;
   lines.push({x:x-dy*k,y:y+dx*k,dx:dx-dy*m,dy:dy+dx*m,marksOnSide,gap:len/32});
  }
  const corners=intersect(lines),pts=Object.values(corners);
  let area=0,confidence=0;
  for(const [i,a] of pts.entries()){
   const b=pts[(i+1)%4];
   // Count only samples between the corners, along the sampling axis.
   // A desk pattern continuing beyond the page cannot add support.
   const {marksOnSide,gap}=lines[i],axis=i%2?'y':'x';
   const l=Math.min(a[axis],b[axis]),r=Math.max(a[axis],b[axis]);
   if(!(a.x>=0&&a.y>=0&&a.x<w&&a.y<h)||r-l<.18*Math.min(w,h))return null;
   const support=marksOnSide.filter(t=>t>=l-gap/2&&t<=r+gap/2).length*gap/(r-l);
   if(support<.51)return null;
   confidence+=Math.min(1,support);
   area+=a.x*b.y-b.x*a.y;
  }
  return area>.33*w*h&&confidence>2.7?corners:null;
 }

 // Score all four sides against the actual photograph, so a line of text or
 // the border of a table cannot silently take the place of the whole page.
 function score(r){
  if(!r?.success || !r.corners || r.confidence<.55)return 0;
  const pts=Object.values(r.corners);
  let area=0,edge=0;
  for(let i=0;i<4;i++){
   const a=pts[i],b=pts[(i+1)%4],dx=b.x-a.x,dy=b.y-a.y;
   const len=Math.hypot(dx,dy);
   if(len<.18*Math.min(w,h))return 0;
   area+=a.x*b.y-b.x*a.y;
   let hits=0;
   for(let j=1;j<16;j++){
    const x=a.x+dx*j/16,y=a.y+dy*j/16;
    const offset=t=>4*(Math.round(y+dx*t/len)*w+Math.round(x-dy*t/len));
    if(x<6||x>=w-6||y<6||y>=h-6)continue;
    const u=offset(5),v=offset(-5);
    if(Math.max(Math.abs(p[u]-p[v]),Math.abs(p[u+1]-p[v+1]),Math.abs(p[u+2]-p[v+2]))>24)hits++;
   }
   edge+=Math.min(1,hits/11);
  }
  const coverage=area/(2*w*h);
  if(coverage<.165 || edge<1.55)return 0;
  // Full-bleed text or rules can form a small contour against the frame.
  if(coverage<.65&&pts.filter(({x,y})=>Math.min(x,w-1-x,y,h-1-y)<=2).length>=3)return 0;
  return r.confidence+edge*.19;
 }
 let best=fitPaperEdges(await detect(false),p,w,h),rank=score(best);
 if(rank<1.58){
  const blue=ctx.createImageData(w,h);
  for(let i=0;i<p.length;i+=4){
   blue.data[i]=blue.data[i+1]=blue.data[i+2]=p[i+2];
   blue.data[i+3]=255;
  }
  ctx.putImageData(blue,0,0);
  const other=fitPaperEdges(await detect(true),p,w,h),next=score(other);
  if(next>rank){best=other;rank=next}
 }
 if(rank<1.58&&Math.min(w,h)>=150){
  const corners=recover();
  if(corners){best={corners};rank=1}
 }
 if(!rank){
  // A sheet reaching the picture border need not have a closed contour.
  // Fit inward from the frame and require a consensus on at least three sides.
  if(Math.min(w,h)<150)return null;
  const frame={
   topLeft:{x:0,y:0},topRight:{x:w-1,y:0},bottomRight:{x:w-1,y:h-1},bottomLeft:{x:0,y:h-1}
  };
  best=fitPaperEdges({success:true,confidence:1,corners:frame},p,w,h,true);
  if(!best||Object.entries(best.corners).every(([k,p])=>Math.hypot(p.x-frame[k].x,p.y-frame[k].y)<6))return null;
 }
 const corners=best.corners;
 const pts=Object.values(corners);
 if(pts.some((a,i)=>cutsWriting(a,pts[(i+1)%4],p,w,h)))return null;
 for(const point of Object.values(corners)){
  const x=point.x*img.width/w,y=point.y*img.height/h;
  point.x=Math.min(img.width-1,Math.max(0,x));
  point.y=Math.min(img.height-1,Math.max(0,y));
  if(!rank){
   const extend=(d,n)=>Math.abs(d)>n*.008?d+Math.sign(d)*n*.01:0;
   const dx=extend(x-point.x,img.width),dy=extend(y-point.y,img.height);
   if(Math.abs(dx)>img.width*.08||Math.abs(dy)>img.height*.08)return null;
   if(dx||dy)point.extension=[dx,dy];
  }
 }
 // When a sloping edge runs out of the photo, the clamped corner tilts
 // the cut inwards. Leave a small margin on that side for marginal notes.
 for(const [a,b,axis,end] of [
  [pts[0],pts[1],'y',0],[pts[1],pts[2],'x',img.width-1],
  [pts[2],pts[3],'y',img.height-1],[pts[3],pts[0],'x',0]
 ]){
  if(a.extension||b.extension)continue;
  const size=axis==='x'?img.width:img.height;
  const gap=Math.max(Math.abs(a[axis]-end),Math.abs(b[axis]-end));
  if(Math.min(Math.abs(a[axis]-end),Math.abs(b[axis]-end))>1||gap<size*.02||gap>size*.15)continue;
  for(const p of [a,b])p[axis]+=Math.sign(end-p[axis])*Math.min(size*.018,Math.abs(end-p[axis]));
 }
 return corners;
}

// An open notebook can fill the frame before any closed page contour
// appears. Fit only sustained light steps. Missing sides stay on the frame.
function visibleRim(p,w,h){
 const lines=[];
 let reliable=0;
 for(const [x,y,dx,dy,len,depth] of [
  [0,0,1,0,w,h],[w-1,0,0,1,h,w],
  [w-1,h-1,-1,0,w,h],[0,h-1,0,-1,h,w]
 ]){
  const step=4*(dx*w-dy),samples=[];
  for(let j=1;j<48;j++){
   const t=j/48,first=4*(y*w+x+Math.round(t*(len-1))*(dy*w+dx));
   let best=0,at=0;
   for(let d=2;d<depth*.32;d++){
    const k=first+d*step+1;
    const diff=Math.min(p[k+step],p[k+3*step],p[k+6*step])-Math.max(p[k-2*step],p[k-Math.min(d,6)*step]);
    const value=diff/(1+d*.04);
    if(diff>15&&p[k+2*step]>100&&value>best){best=value;at=d}
   }
   if(at)samples.push([t,at]);
  }
  const fit=fitSide(samples,len-1,true);
  if(fit?.best>=20)reliable++;
  const use=fit?.best>=13;
  const d=use?fit.shift-2:0,m=use?fit.slope/(len-1):0;
  lines.push({x:x-dy*d,y:y+dx*d,dx:dx-dy*m,dy:dy+dx*m});
 }
 if(reliable<3)return;
 const rim=intersect(lines);
 for(const a of Object.values(rim)){
  if(Math.min(a.x/w,a.y/h,1-a.x/w,1-a.y/h)<-.06)return;
 }
 return rim;
}

function protectPaper(img,corners){
 if(Object.values(corners).some(q=>q.bend!=null||q.seam||q.extension))return false;
 const {w,h,pixels:{data:p}}=paperThumbnail(img);
 if(Math.min(w,h)<150)return false;
 const box=scaledPaper(corners,img,w,h);
 const hits=paperSupport(box,p,w,h),near=paperSupport(box,p,w,h,'near');
 if(hits[0]>=16||near[0]>=10)return false;
 const original=Object.values(box),[a,b,c,d]=original;
 const area=Math.abs((c.x-a.x)*(d.y-b.y)-(c.y-a.y)*(d.x-b.x))/2;
 // A partial close-up can be improved without moving a clean, confirmed page.
 let next=box,risk=false;
 if(area>.58*w*h){
  const fit=visibleRim(p,w,h);
  if(fit){
   const v=paperSupport(fit,p,w,h),fine=paperSupport(fit,p,w,h,'near');
   const close=Object.values(fit).filter(({x,y},i)=>Math.hypot(x-original[i].x,y-original[i].y)<28).length;
   if(v[2]>=21&&fine[1]>=12&&fine[1]>near[1]&&(close>=2||area>.9*w*h)){next=fit;risk=true}
  }
 }
 // Require several strokes crossing the line on paper of matching tone.
 const pts=Object.values(next);
 // Clamping one extrapolated corner can tilt the edge back into the
 // writing. If both ends hug the rim, keep that strip of the photo.
 if(next!==box)for(const [a,b,axis,end] of [
  [pts[0],pts[1],'y',0],[pts[1],pts[2],'x',w-1],
  [pts[2],pts[3],'y',h-1],[pts[3],pts[0],'x',0]
 ]){
  const size=axis==='x'?w:h,sign=end?1:-1;
  const left=(a[axis]-end)*sign,right=(b[axis]-end)*sign;
  if(Math.max(left,right)>size*.02&&Math.min(left,right)>-size*.05)a[axis]=b[axis]=end;
 }
 for(const a of pts){a.x=Math.max(0,Math.min(w-1,a.x));a.y=Math.max(0,Math.min(h-1,a.y))}
 for(let i=0;i<4;i++){
  const a=pts[i],b=pts[(i+1)%4],dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);
  let same=0,cross=0,prev=0,step=0;
  for(let j=4;j<len-4;j++){
   const x=a.x+dx*j/len,y=a.y+dy*j/len;
   const at=(t,r=0)=>{
    const u=Math.round(x+(dx*r-dy*t)/len),v=Math.round(y+(dy*r+dx*t)/len);
    return u>=0&&v>=0&&u<w&&v<h?p[4*(v*w+u)+1]:NaN;
   };
   if(Math.abs(at(7)-at(-7))>22&&Math.abs(at(10)-at(-10))>22)step++;
   const paper=t=>Math.max(at(t,-2),at(t,2),at(2*t,-2),at(2*t,2));
   const l=paper(2),r=paper(-2);
   if(!(Math.abs(l-r)<22&&Math.min(l,r)>85))continue;
   same++;
   const dark=Math.min(l,r)-Math.max(28,l*.19);
   if(Math.min(at(-1),at(0),at(1))<dark&&Math.min(at(-1),at(-3),at(-5))<dark&&Math.min(at(1),at(3),at(5))<dark&&j-prev>4){cross++;prev=j}
  }
  // Reject narrow rules at the edge and keep the other sides unchanged.
  if(step<len*.2&&same>len*.7&&cross>=4){
   const axis=i%2?'x':'y',limit=i===0||i===3?0:(i===1?w:h)-1;
   a[axis]=b[axis]=limit;risk=true;
  }
 }
 if(risk)for(const key of Object.keys(next)){
  corners[key].x=next[key].x*(img.width-1)/(w-1);
  corners[key].y=next[key].y*(img.height-1)/(h-1);
 }
 return risk;
}

function insetPaper(automatic){
  if(automatic){
   const points=Object.values(automatic);
   for(const axis of ['x','y']){
    const center=points.reduce((total,p)=>total+p[axis],0)/4;
    for(const p of points)p[axis]+=(center-p[axis])*.004;
   }
  }
  return automatic;
}

` + require('./ink');
