// Signature labels are layout cues. Never substitute recognized names for strokes.
module.exports = function signatures({width:w,height:h,data},fields) {
  const regions=[];
  const add=(l,t,r,b,pad,rightLimit=w)=>{
    const box=[Math.max(0,l-pad)/w,Math.max(0,t-pad)/h,Math.min(rightLimit,r+pad)/w,Math.min(h,b+pad)/h];
    // Keep same-height pairs together, including the space between the two parties.
    for(const other of regions){
      const overlap=Math.min(box[3],other[3])-Math.max(box[1],other[1]);
      if(overlap<.55*Math.min(box[3]-box[1],other[3]-other[1]))continue;
      if(box[0]>other[2]+.3||other[0]>box[2]+.3)continue;
      for(let j=0;j<4;j++)other[j]=(j<2?Math.min:Math.max)(box[j],other[j]);
      return;
    }
    regions.push(box);
  };
  const label=/^(?:[甲乙丙丁]方)?(?:公司|单位|经办人|经手人|负责人|签收人|收货人|[委受]托人|[授受]权代表人?|[借贷收付]款人|[承出]租人|保证人|担保人|申请人|(?:委托|法定)?代理人|法定代表人|法人代表|当事人|代表|见证人|审核人|家长|监护人|学生|老师|教师|患者)?(?:本人)?[(（]?(?:签字|签名|签章|盖章|签收|签署)(?:[或及、和/(（]?(?:盖章|签字|签名|签章))?[人栏]?[)）]?[:：]?/;
  for(const field of fields){
    const text=field.text.replace(/\s/g,'');
    const key=label.exec(text)?.[0];
    if(!key)continue;
    const tail=text.slice(key.length);
    if(tail&&(!/[:：)）]$/.test(key)||tail.length>10||/[，。；！？]|必须|请用|请使用|须知|生效|注意|不得|要求/.test(tail)))continue;
    const [left,top,right,bottom]=field.box;
    const x=left*w,y=(top+bottom)*h/2,d=(right-left)*w;
    // OCR may group a scribble into the same box as the printed label. The first
    // character boundaries still estimate the true text size on an oversized line.
    const stops=field.stops||[];
    const em=Math.min(w*.05,(bottom-top)*h,stops[1] ? d*(stops[1]-stops[0])/10000 : w*.032);
    if(em<6)continue;
    const edge=stops[key.length-1] || (stops[key.length-2]||0)+10000*em/d;
    const start=Math.round(Math.min(right*w,x+d*edge/10000)+em*.18);
    let rightLimit=w;
    let end=Math.min(w-1,start+Math.min(12*em,w*.4)),lo=Math.max(1,y-2*em),hi=Math.min(h-1,y+4.5*em);
    for(const other of fields){
      if(field===other)continue;
      const [a,b,c,e]=other.box;
      if(c*w<x||a*w>end)continue;
      const cy=(b+e)*h/2;
      if(Math.abs(cy-y)<em && a*w>start && (label.test(other.text)||/日期|时间|年|电话|地址|[:：]/.test(other.text)||other.text.length>8)){
        rightLimit=a*w-1;
        end=rightLimit-3;
      }
      if(cy<y-em)lo=Math.max(lo,e*h+1);
      if(cy>y+em&&(label.test(other.text)||other.text.length>5||/日期|时间|[:：]/.test(other.text)))hi=Math.min(hi,b*h-1);
    }
    // An empty rule produces edges on just a few scanlines. Require real ink
    // spanning a substantial height and width on the right or directly below.
    let l=end,r=0,t=hi,b=0,n=0;
    const step=Math.max(1,Math.round(em/15));
    for(let j=Math.ceil(lo)+step;j<hi-step;j++){
      for(let i=start;i<end;i++){
        const p=(j*w+i)*4;
        if(Math.max(data[p+1+step*w*4],data[p+1-step*w*4])-data[p+1]<55)continue;
        l=Math.min(l,i);r=Math.max(r,i);t=Math.min(t,j);b=Math.max(b,j);n++;
      }
    }
    if(b-t<.48*em||r-l<.65*em||n<.09*em*em)continue;
    // Keep padding out of a neighbouring date or contact field.
    add(x,Math.min(t,top*h),Math.max(right*w,r),Math.max(b,bottom*h),.22*em,rightLimit);
  }

  // A seal can hide its label. Require an actual red ring, not just red text.
  const size=Math.max(2,Math.round(Math.max(w,h)/360)),stride=Math.ceil(w/size)+2;
  const red=new Set();
  const isRed=i=>data[i]>115 && data[i]-Math.max(data[i+1],data[i+2])>62;
  for(let y=0;y<h;y+=2)for(let x=0;x<w;x+=2){
    const i=(y*w+x)*4;
    if(isRed(i))
      red.add((1+Math.floor(y/size))*stride+1+Math.floor(x/size));
  }
  const neighbors=[1,-1,stride,-stride,stride+1,stride-1,-stride+1,-stride-1];
  for(const first of red){
    const part=[first];red.delete(first);
    let l=w,t=h,r=0,b=0;
    for(const p of part){
      const x=p%stride-1,y=Math.floor(p/stride)-1;
      l=Math.min(x,l);r=Math.max(x,r);t=Math.min(y,t);b=Math.max(y,b);
      for(const off of neighbors)if(red.delete(p+off))part.push(p+off);
    }
    const dx=r-l,dy=b-t;
    if(dx*size<w*.055||dx*size>w*.4||dy<dx*.75||dy>dx*1.35)continue;
    const around=new Set();
    for(const p of part){
      const a=(2*(p%stride-1)-l-r)/dx,c=(2*(Math.floor(p/stride)-1)-t-b)/dy;
      if(Math.abs(Math.hypot(a,c)-1)<.12)around.add(Math.floor((Math.atan2(c,a)/Math.PI+1)*8)%16);
    }
    if(around.size<15)continue;
    // A solid sticky note also covers the entire ring. Verify dense candidates
    // on pixels since coarse cells can fill the gaps of a genuine small seal.
    if(part.length>.85*(dx+1)*(dy+1)){
      let count=0,total=0;
      for(let y=t*size;y<Math.min(h,(b+1)*size);y+=2)
        for(let x=l*size;x<Math.min(w,(r+1)*size);x+=2){
          total++;
          if(isRed(4*(y*w+x)))count++;
        }
      if(count>total*Math.PI/4)continue;
    }
    // A printed legend touching the seal can disappear from the text detector.
    // Keep adjacent ink if there is no separate OCR field on this side.
    let left=l*size;
    const top=t*size,bottom=(b+1)*size,limit=Math.max(0,left-1.7*dx*size);
    if(!fields.some(({box:[x,y,u,v]})=>x*w<left&&u*w>limit&&y*h<bottom&&v*h>top)){
      for(let x=left-1;x>limit;x--)for(let y=top;y<Math.min(h,bottom);y++){
        const k=(y*w+x)*4;
        if(data[k+1]<104){left=x;break}
      }
    }
    add(left,top,(r+1)*size,bottom,size*1.5);
  }
  return regions;
};
