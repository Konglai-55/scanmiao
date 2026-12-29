// Match only an unambiguous surviving line in the same projection.
// A protected region can never inherit text from an older read.
function overlap([l,t,r,b],[x,y,u,v]){
  const area=Math.max(0,Math.min(r,u)-Math.max(l,x))*Math.max(0,Math.min(b,v)-Math.max(t,y));
  return area/Math.max(1e-9,(b-t)*(r-l)+(u-x)*(v-y)-area);
}

module.exports=function mergeRead(rows,refs,page,result,boxes,aligned){
  const indices=refs.flatMap((ref,i)=>ref?.page===page?[i]:[]);
  if(!indices.length)throw Error('定位已失效，请先保存文字并回到草稿。');
  const start=indices[0],end=indices.at(-1)+1;
  if(refs.slice(start,end).some(r=>r && r.page!==page))throw Error('页序已更改，请先保存正文。');
  const next=result.data?result.data.split('\n'):[''];
  const fresh=result.refs?.length?result.refs.map((r,sourceRow)=>({...r,page,sourceRow})):
    [{page,figures:result.standalone,sourceRow:0}];
  if(next.length!==fresh.length)throw Error('新结果无法对齐');
  let kept=0;
  const taken=new Set();
  for(const i of indices){
    const old=refs[i];
    if(!aligned || !old.boxes?.length || old.turn || old.boxes.some(b=>boxes.some(mask=>overlap(b,mask)>0)))continue;
    const hits=fresh.flatMap((ref,k)=>!ref.turn && ref.boxes?.length===old.boxes.length &&
      ref.boxes.every((b,j)=>overlap(b,old.boxes[j])>=.86)?[k]:[]);
    if(hits.length!==1||taken.has(hits[0]))continue;
    const k=hits[0];
    taken.add(k);
    if(rows[i]===next[k])continue;
    // Preserve explicit edits. Never substitute another line just because its text looks similar.
    if(!old.adjusted && (old.initial===undefined || rows[i]===old.initial))continue;
    next[k]=rows[i];
    fresh[k]={...fresh[k],adjusted:true,focus:null,terms:[],points:[],stops:null};
    kept++;
  }
  return {start,end,kept,old:rows.slice(start,end).join('\n'),next:next.join('\n'),
    text:[...rows.slice(0,start),...next,...rows.slice(end)].join('\n'),
    refs:[...refs.slice(0,start),...fresh,...refs.slice(end)]};
};