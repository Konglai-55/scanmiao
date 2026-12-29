// The detector can split a field or miss a line. Pair only unambiguous
// single fields, then compare characters at the same place on the page.
function overlaps(a,b,c,d,ratio) {
  return Math.min(b,d)-Math.max(a,c) > ratio*Math.max(b-a,d-c);
}

function sameRow(a,b) {
  if (a?.boxes?.length!==1 || b?.boxes?.length!==1) return false;
  const [l,t,r,h] = a.boxes[0], [x,y,u,v] = b.boxes[0];
  return overlaps(l,r,x,u,.7) && overlaps(t,h,y,v,.68);
}

function characters(row,ref) {
  const edges = ref?.stops?.[0];
  if (!edges || row.length!==edges.length+1 || ref.boxes?.length!==1) return [];
  const [l,,r] = ref.boxes[0];
  const stops = [0,...edges,10000].map(n=>n/10000);
  return [...row.matchAll(/[\u3400-\u9fff]/g)].map(({0:char,index:at})=>{
    const x = stops[at], y = stops[at+1];
    return { at,char,x:(x+y)/2,left:l+(r-l)*x,right:l+(r-l)*y };
  });
}

function differences(rows,refs,original,other) {
  const result = [], lines = other.data.split('\n');
  refs.forEach((ref,i)=>{
    if (!ref || rows[i]!==original?.[ref.sourceRow]) return;
    const a = characters(rows[i],ref);
    if (a.length<4) return;
    const matches = other.refs.filter(r=>sameRow(ref,r));
    if (matches.length!==1 || refs.some(r=>r!==ref && sameRow(r,matches[0]))) return;
    const paired = matches[0], row = lines[other.refs.indexOf(paired)];
    const b = characters(row,paired), changes = [];
    let equal = 0;
    for (const p of a) {
      const q = b.find(c=>overlaps(p.left,p.right,c.left,c.right,.56));
      if (!q) continue;
      if (q.char===p.char) equal++;
      else changes.push({i,p:{...p,choices:[q.char]},photo:paired,position:q.x});
    }
    if (equal>=.55*Math.max(a.length,b.length)) result.push(...changes);
  });
  return result;
}

if (typeof module!=='undefined') module.exports = differences;
