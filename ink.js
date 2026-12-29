module.exports = `
// A negative setting suppresses paper texture. A positive one reveals
// weaker strokes. Allow pencil in the default de-shadow preview.
function inkTone(binary,faint,strength){
 const n=strength/100;
 if(binary)return ink=>ink>.235-n*.13?0:255;
 const cut=faint ? .019-n*(n<0 ? .09 : .016) : .048-n*(n<0 ? .19 : .038);
 const slope=faint?920+n*370:425+n*(n<0?125:370);
 return ink=>255-(ink-cut)*slope;
}
// A pen stroke has lighter paper on both sides. A shadow edge usually has
// light on just one side. Sample across four directions and multiple widths.
function documentInk({width:w,height:h,data:p},binary,faint,strength=0,levels){
 const tone=inkTone(binary,faint,strength);
 const gray=new Uint8Array(w*h);
 for(let i=0;i<gray.length;i++){
  const k=i*4;
  gray[i]=(p[k]+2*p[k+1]+p[k+2])>>2;
 }
 const r=Math.max(2,Math.round(Math.min(w,h)/300));
 // Dark print alone should not change the whole page. Look for dim paper
 // extending in all four directions, well away from the desk and binding.
 let dim=0;
 const stride=5*r,m=12*r;
 for(let y=m;y<h-m&&dim<36;y+=stride)for(let x=m;x<w-m;x+=stride){
  const i=y*w+x;
  if(gray[i]<24||gray[i]>84)continue;
  if(Math.max(gray[i-m],gray[i+m],gray[i-m*w],gray[i+m*w])<91&&
     Math.min(gray[i-m],gray[i+m],gray[i-m*w],gray[i+m*w])>22)dim++;
 }
 const shaded=dim>=36;
 // Estimate the paper tint from light, nearly neutral samples. A colour
 // relative to this tint can be faint even when its luminance matches paper.
 const color=!binary&&!faint;
 // Under mixed lighting the shadow itself may have a different hue.
 const tile=32*r,cols=Math.ceil(w/tile),rows=Math.ceil(h/tile);
 const map=color?new Float32Array(cols*rows*4):null;
 let red=0,blue=0,green=0,vivid=0,total=0;
 if(color){
  for(let y=r;y<h;y+=2*r)for(let x=r;x<w;x+=2*r){
   const i=y*w+x,k=4*i;
   const high=Math.max(p[k],p[k+1],p[k+2]),span=high-Math.min(p[k],p[k+1],p[k+2]);
   total++;
   if(span>high*.35)vivid++;
   else if(gray[i]>76){
    const j=(Math.floor(y/tile)*cols+Math.floor(x/tile))*4;
    map[j]+=p[k]-p[k+1];map[j+1]+=p[k+2]-p[k+1];
    map[j+2]+=(p[k]-p[k+2])**2;map[j+3]++;
   }
   if(gray[i]<145||span>42)continue;
   red+=p[k];green+=p[k+1];blue+=p[k+2];
  }
  red=green?red/green:1;blue=green?blue/green:1;
  for(let j=0;j<map.length;j+=4){
   const n=map[j+3]||1;
   map[j]/=n;map[j+1]/=n;
   // Don't treat a variety of colours in a drawing as one paper colour.
   const variance=map[j+2]/n-(map[j]-map[j+1])**2;
   map[j+2]=Math.max(0,Math.min(1,n/50,(210-variance)/85));
  }
 }
 // Keep solid dark print and table headings, except where dark desk or
 // bindings run in from the edge of the photo.
 const edge=new Uint8Array(w*h);
 function mark(i,stride,length){
  for(let j=0;j<length && gray[i]<90;j++,i+=stride)edge[i]=1;
 }
 for(let x=0;x<w;x++){mark(x,w,h);mark((h-1)*w+x,-w,h)}
 for(let y=0;y<h;y++){mark(y*w,1,w);mark((y+1)*w-1,-1,w)}
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  const i=y*w+x, k=i*4;
  let paper=gray[i];
  for(let d=r;d<=(color?4:2)*r;d*=2){
   const left=Math.max(0,x-d),right=Math.min(w-1,x+d);
   const up=Math.max(0,y-d)*w,down=Math.min(h-1,y+d)*w;
   paper=Math.max(paper,
    Math.min(gray[y*w+left],gray[y*w+right]),
    Math.min(gray[up+x],gray[down+x]),
    Math.min(gray[up+left],gray[down+right]),
    Math.min(gray[up+right],gray[down+left]));
  }
  // Keep saturated pen and stamp colours in de-shadow mode.
  const high=Math.max(p[k],p[k+1],p[k+2]);
  const span=high-Math.min(p[k],p[k+1],p[k+2]);
  if(!binary&&(!edge[i]||color)&&span>high*.43+12)continue;
  // Coloured artwork, including dark captions touching an edge, should
  // not be interpreted as a shadow on an otherwise white sheet.
  if(color&&vivid>total*.15&&(span>high*.26||gray[i]<72))continue;
  if(color&&!edge[i]&&high>80){
   const a=p[k]-p[k+1]*red,b=p[k+2]-p[k+1]*blue;
   let tint=Math.max(a,b,0)-Math.min(a,b,0)-high*.065-4;
   // Interpolate between tile centres so a colour cast fades smoothly.
   if(tint>0&&span<high*.36){
    const u=Math.max(0,x/tile-.5),v=Math.max(0,y/tile-.5),col=u|0,row=v|0;
    const dx=u-col,dy=v-row,t=(row*cols+col)*4,tx=col+1<cols?4:0,ty=row+1<rows?4*cols:0;
    const local=j=>(1-dy)*(map[t+j]*(1-dx)+map[t+tx+j]*dx)
      +dy*(map[t+ty+j]*(1-dx)+map[t+ty+tx+j]*dx);
    const dr=p[k]-p[k+1]-local(0),db=p[k+2]-p[k+1]-local(1);
    const residual=Math.max(dr,db,0)-Math.min(dr,db,0)-high*.067-5;
    tint-=Math.max(0,tint-residual)*local(2);
   }
   if(tint>0){
    // Fade the fringe of pastel strokes without lifting darker outlines.
    const weight=Math.min(1,Math.max(tint/12,(paper-gray[i])/60));
    for(let j=k;j<k+3;j++)p[j]=255-(255-p[j])*weight;
    continue;
   }
  }
  let solid=edge[i]?0:(92-gray[i])/80;
  if(shaded&&gray[i]<92){
   // A rounded shadow corner may have light on both sides of a diagonal.
   // Require evidence across an axis too before keeping a broad dark fill.
   const step=23*r,left=Math.max(0,x-step),right=Math.min(w-1,x+step);
   const up=Math.max(0,y-step)*w,down=Math.min(h-1,y+step)*w;
   const axis=Math.max(Math.min(gray[y*w+left],gray[y*w+right]),Math.min(gray[up+x],gray[down+x]));
   const diagonal=Math.max(Math.min(gray[up+left],gray[down+right]),Math.min(gray[up+right],gray[down+left]));
   const light=Math.max(65,paper,Math.min(axis,diagonal));
   const border=edge[i]&&Math.min(x,y,w-x-1,h-y-1)<6*r;
   solid=border?0:(Math.min(92,light*.43)-gray[i])/Math.min(80,light*.39);
  }
  let ink=Math.max((paper-gray[i])/Math.max(shaded?32:72,paper),solid);
  // Recover faint ridges only where the weak stroke continues along its axis.
  // A flat patch or a single light-to-shadow transition fails the two-sided test.
  if(color && ink>.024 && ink<.15 && x>2*r && x<w-2*r && y>2*r && y<h-2*r){
   for(const step of [1,w,w+1,w-1]){
    const side=(step===1?w:step===w?1:step===w+1?w-1:w+1)*2*r;
    const ridge=j=>Math.min(gray[j-side],gray[j+side])-gray[j];
    if(ridge(i)>5 && ridge(i-step)>4 && ridge(i+step)>4){
     ink+=Math.min(.055,(ink-.024)*2,(.15-ink)*.7);
     break;
    }
   }
  }
  if(levels&&ink>0)levels[i]=Math.min(65535,Math.round(ink*65535));
  p[k]=p[k+1]=p[k+2]=tone(ink);
 }
}
`;
