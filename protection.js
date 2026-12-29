// Unrotate a marked rectangle, map its four corners through the original photo,
// then bound them in the new rectified view. Curved pages need a fresh mark.
module.exports = function remapProtection(boxes,oldCrop,newCrop,rotation) {
  function mapping(crop) {
    const [a,b,c,d]=['topLeft','topRight','bottomRight','bottomLeft'].map(key=>{
      const p=crop[key];
      if(p.bend!=null || p.seam)throw Error('Curved edge');
      return [p.x+(p.extension?.[0]||0),p.y+(p.extension?.[1]||0)];
    });
    const edge=([x,y],[u,v])=>([s,t])=>(u-x)*(t-y)-(v-y)*(s-x);
    const top=edge(a,b),right=edge(b,c),bottom=edge(c,d);
    const k=right(a)/bottom(a),j=right(d)/top(d);
    const scale=p=>k*bottom(p)+j*top(p);
    function project(p) { return [1-right(p)/scale(p),j*top(p)/scale(p)]; }
    function inverse([x,y]) {
      const u=(1-x-y)/scale(a),v=x/scale(b),w=y/scale(d);
      return a.map((value,i)=>(value*u+b[i]*v+d[i]*w)/(u+v+w));
    }
    return {project,inverse};
  }
  function rotate(p,n) {
    for(let i=0;i<n;i++)p=[1-p[1],p[0]];
    return p;
  }
  const from=mapping(oldCrop),to=mapping(newCrop);
  return boxes.map(([l,t,r,b])=>{
    const pts=[[l,t],[r,t],[r,b],[l,b]].map(p=>rotate(to.project(from.inverse(rotate(p,4-rotation))),rotation));
    if(pts.some(p=>p.some(v=>!(v>=-1e-6&&v<=1.000001))))throw Error('Outside');
    const [x,y]=[0,1].map(i=>pts.map(p=>Math.max(0,Math.min(1,p[i]))));
    return [Math.min(...x),Math.min(...y),Math.max(...x),Math.max(...y)];
  });
};