// A heading box overlaps the sloped rim of a drawing. The ink underneath
// the rim must remain intact, even when the frame leans across grid columns.
const assert = require('node:assert/strict');
const find = require('../vendor/figures.cjs');
function frame({slope=7, tilt=16, heading=true, top=true, right=true}={}) {
  const width=800,height=1000,data=new Uint8Array(4*width*height).fill(245);
  function line(x,y,u,v) {
    const n=Math.max(Math.abs(u-x),Math.abs(v-y));
    for(let i=0;i<=n;i++){
      const p=4*(Math.round(y+(v-y)*i/n)*width+Math.round(x+(u-x)*i/n));
      data.fill(40,p,p+8);
      data.fill(40,p+4*width,p+4*width+8);
    }
  }
  const a=197-Math.max(0,slope),b=a+slope;
  if(top)line(200,a,460,b);
  line(200,a,200-tilt,520);
  line(200-tilt,520,460+tilt,520);
  if(right)line(460,b,460+tilt,520);
  line(200-tilt,520,335,250);
  line(335,250,460+tilt,520);
  for(let x=100;x<570;x+=24)line(x,178,x+6,195);
  const rows=[[[.37,.228,.45,.241]]];
  if(heading)rows.unshift([[.1,.169,.75,.2]]);
  const [drawing]=find({data,width,height},rows);
  assert(drawing);
  if(!heading || !top || !right)return assert(!drawing.topEdge);
  const [l,t,r,h]=drawing.box,[left,end]=drawing.topEdge;
  for(let x=200;x<=460;x++){
    const y=Math.round(a+slope*(x-200)/260);
    const edge=left+(end-left)*(x/width-l)/(r-l);
    const gap=y-Math.round((t+edge*(h-t))*height);
    assert(gap>=0 && gap<=2,'mask must stop at or just above the outer stroke');
  }
}
for(const options of [{},{slope:-7},{tilt:0},{heading:false},{right:false},{top:false}])frame(options);
console.log('PASS figure edge, 3 frames and 3 controls');
