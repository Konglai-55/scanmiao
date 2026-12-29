// Signed columns often have a shared heading and separate role labels.
// Suggest the ink under each label only when a row of roles and real strokes agree.
module.exports = function signatureColumns({width:w,height:h,data},fields) {
 const roles=[],headers=[];
 for(const {text,box} of fields){
  const s=text.replace(/[\s:：]/g,'');
  if(/^(?:签批|签署|签字|签名|会签|签章|签收)(?:区域?|记录|信息|栏|确认|意见)?$/.test(s))headers.push(box);
  if(/^(?:[甲乙丙丁]方|经办|确认|主管|负责人|复核|审核|审批|批准|验收|见证|制表|填表|授权代表|法定代表)(?:人)?(?:[（(]?(?:签名|签字|签章)[）)]?)?$/.test(s))
   roles.push({box,explicit:/签/.test(s)});
 }
 const out=[];
 for(const {box,explicit} of roles){
  const [x,t,,bottom]=box,em=bottom-t;
  if(em*h<6)continue;
  const row=roles.filter(r=>Math.abs(r.box[1]-t)<em*.85).sort((a,b)=>a.box[0]-b.box[0]);
  if(row.length<2||!explicit&&!headers.some(([,y,,v])=>y<t&&v<=t&&t-v<5*em))continue;
  const i=row.findIndex(r=>r.box===box);
  const span=row[i+1]?row[i+1].box[0]-x:x-row[i-1].box[0];
  if(span<.12||span>.65)continue;
  const l=Math.max(0,x-.01),r=Math.min(1,x+span-.012),top=bottom+.32*em;
  let end=Math.min(1,bottom+8.5*em);
  for(const f of fields){
   const [a,b,u]=f.box;
   if(u>l&&a<r&&b>top&&(f.text.length>10||/日期|地址|金额|电话|编号|[:：]/.test(f.text)))end=Math.min(end,b-.2*em);
  }
  // Thin borders and blank lines do not count as handwriting.
  const unit=Math.round(em*h),pad=Math.round(unit*.5);
  let inkRows=0;
  for(let y=Math.ceil(top*h)+pad;y<end*h-pad;y++){
   let ink=0;
   for(let z=Math.ceil(l*w)+pad;z<r*w-pad;z++)if(data[4*(y*w+z)+1]<130)ink++;
   if(ink>Math.max(4,unit*.25)&&ink<(r-l)*w*.75)inkRows++;
  }
  if(inkRows>=unit*.65)out.push([l,top,r,end]);
 }
 return out;
};