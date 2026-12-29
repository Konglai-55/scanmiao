/* global __dirname */
// node qa/repeats.cjs [directories]. Each photo is a separate draft.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const src=name=>fs.readFileSync(path.join(__dirname,'..',name+'.js'),'utf8').replaceAll('\r\n','\n');
const s=src('ProofText'),t=src('TextReader');
const {repeatGroup,repeatSelection,learnedTerms}=Function(
 s.slice(s.indexOf('export function changedRange'),s.indexOf('export default function ProofText')).replaceAll('export function','function')+
 'return {repeatGroup,repeatSelection,learnedTerms}')();
// Exercise actual TextReader edits and whole-batch undo against in-memory state.
const run=Function('learnedTerms','rows','references','selected','areas','figures',
 "let words=[];const remember=v=>words=[...new Set(v)],forget=()=>words=[];"+
 "let text=rows.join('\\n'),undo,line=0;const saved=false,edited=false,pdf=null,cursor={current:0};"+
 "const setUndo=v=>undo=v,setReferences=v=>references=v,setText=v=>text=v,setLine=v=>line=v;"+
 "const lastLayout={current:{figures}},lastArea={current:0},skipped=true,setAreas=()=>{},setSkipped=()=>{};"+
 "const setSaved=()=>{},setEdited=setSaved,setPdf=setSaved,setCopied=setSaved,setPoint=setSaved,setReviewing=setSaved,followCursor=setSaved;"+
 t.slice(t.indexOf('function adjustReference('),t.indexOf('function editReference('))+
 t.slice(t.indexOf('  function moveFigures('),t.indexOf('  function resolveArea('))+
 "applyTerms(selected);const applied=text,after=references,added=words,art=lastLayout.current.figures;undoEdit();return {applied,after,restored:text,refs:references,added,words,art,restoredArt:lastLayout.current.figures};").bind(null,learnedTerms);
function exercise(rows,refs,g){
 const extra=g.items.filter(e=>e.linked);
 const subsets=extra.length<=5?Array.from({length:2**extra.length},(_,m)=>extra.filter((_,j)=>m&(1<<j))):[[],extra.slice(1),extra];
 const initial=rows.join('\n');
 for(const subset of subsets){
  const checked=new Map([g.anchor,...subset].map(({p})=>[p,p.choices[0]]));
  const edits=repeatSelection(g,checked,rows,refs);
  assert.equal(edits.length,subset.length+1);
  const expected=rows.slice();
  for(const {i,p,to} of edits.slice().reverse())expected[i]=expected[i].slice(0,p.at)+to+expected[i].slice(p.at+p.char.length);
  const result=run(rows,refs,edits);
  assert(result.applied===expected.join('\n'),'unexpected change');
  assert(result.restored===initial&&result.refs===refs);
  result.after.forEach((r,i)=>assert(r===refs[i] || (r.figures===refs[i].figures && r.boxes===refs[i].boxes && (r.stops===refs[i].stops || edits.some(e=>e.i===i && e.to.length!==e.p.char.length)))));
  const changed=rows.slice();changed[edits[0].i]+='。';
  assert(!repeatSelection(g,checked,changed,refs));
 }
 return subsets.length;
}
const term=(at=0)=>({at,char:'会微',choices:['会徽'],reason:'同页用词',x:.4});
function controls(target='会微图案',patch={}){
 const rows=['会微设计',target,'设计会徽'],p=term();
 const refs=rows.map((row,i)=>({uri:'ink',ratio:5,sourceRow:i,page:0,terms:i?[]:[p],boxes:[[.1,.1,.9,.2]],
   stops:[Array.from({length:row.length-1},(_,k)=>Math.floor(10000*(k+1)/row.length))]}));
 Object.assign(refs[1],patch);
 const seed={i:0,p};
 return {rows,refs,seed,g:repeatGroup(rows,refs,seed)};
}
const locked=controls('会微图案',{inkLocks:[1]});
assert.equal(locked.g.items.length,2);
assert(!repeatGroup(locked.rows,locked.refs,{word:'会徽'})?.items.some(t=>t.i===1));
const policy=require('../vendor/reader-policy.cjs')(true);
for(const end of ['：','的']){
 const r={inkLocks:[0],terms:[{at:0,char:'进动',choices:['运动'],reason:'同页用词',supported:true}]};
 policy.guardTerms(r,[{text:'进动'+end}]);
 assert.equal(r.terms.length,end==='：'?0:1);
 assert(!r.terms[0]?.supported);
}
const test=controls('会微和会微');
assert.equal(test.g.items.length,3);
assert.equal(exercise(test.rows,test.refs,test.g),4);
assert(!repeatGroup(test.rows,test.refs,test.seed,[test.rows[0],'改过',test.rows[2]]));
assert(!controls('会微',{page:1}).g);
assert(controls('会微',{page:1,terms:[term()]}).g);
for(const patch of [{adjusted:true},{fragment:true},{vertical:true},{uri:null},{boxes:[]},{stops:[[2,8,1]]},
 {terms:[{...term(),choices:['会徵']}]},{points:[{at:1,char:'微',reason:'初读'}]},
 {points:[{at:1,char:'微',choices:['维']}]},{figures:[{kind:'signature'}]}])assert(!controls(undefined,patch).g);
for(const row of ['姓名会微','签字会微','金额会微元','2022年日期会微','身份证号会微','会微编号','不会微笑','拒绝会微'])assert(!controls(row).g);
const ambiguous=controls();
ambiguous.refs[2].points=[{at:3,char:'徽'}];
assert(!repeatGroup(ambiguous.rows,ambiguous.refs,ambiguous.seed));
const variants=controls('会徵和会做',{page:1,terms:[{...term(),char:'会徵'},{...term(3),char:'会做'}]});
assert.equal(variants.g.items.filter(e=>e.variant).length,2);
assert.equal(exercise(variants.rows,variants.refs,variants.g),4);
const shape='AP'.repeat(32),other='PA'.repeat(32);
const local=controls('会徵',{page:1,inkKeys:[null,shape]});
local.refs[2].inkKeys=[null,null,null,shape];
const byWord=()=>repeatGroup(local.rows,local.refs,{word:'会徽'});
const g=byWord();
assert(g && !g.anchor && g.items[1].shape && g.items[1].match.line===2);
assert(!repeatSelection(g,new Map(),local.rows,local.refs));
const opt=new Map([[g.items[1].p,'会徽']]);
const edits=repeatSelection(g,opt,local.rows,local.refs);
const chosen=run(local.rows,local.refs,edits);
assert.equal(chosen.applied,'会微设计\n会徽\n设计会徽');
assert.equal(chosen.restored,local.rows.join('\n'));
const single=run(local.rows,local.refs,[{...local.seed,to:'会徽'}]);
assert.deepEqual(single.added,['会徽']);assert.deepEqual(single.words,[]);
const columns={...local.refs[1],boxes:[[0,0,.4,1],[.6,0,1,1]],sourceRow:3};
const veto=repeatGroup([...local.rows,'会徵  说明'],[...local.refs,columns],{word:'会徽'});
assert.equal(veto.items.length,1);
local.refs[1].ratio=.2;
assert.equal(byWord().items.length,1);
local.refs[1].ratio=5;
local.refs[2].inkKeys[3]=other;
assert.equal(byWord().items.length,1);
assert(!repeatGroup(local.rows,local.refs,{word:'十二月'}));
assert(!repeatGroup(local.rows,local.refs,{word:'ABC'}));
assert(!repeatGroup(local.rows,local.refs,{word:'会徽'},['已改','已改','已改']));
// Mixed blocks and whole-word boundaries. Never split 线性变换 at 性变.
const mixed=controls('图  线性变换',{boxes:[[0,0,.1,1],[.2,0,.9,1]],stops:[[],[2300,4900,7300]],
 inkCells:[null,[3,4,2000,9000]],wordSpans:[[3,7]],points:[{at:5,char:'变',choices:['质']}]});
const nature=()=>repeatGroup(mixed.rows,mixed.refs,{word:'性质'});
assert(!nature());mixed.refs[1].wordSpans=[];
assert.equal(nature().items[0].p.at,4);
mixed.refs[1].inkCells[1][3]=12000;assert(!nature());
const lab=controls('x=  液的质量×100%');
lab.rows[0]='w=  质质质量×100%';
for(let i=0;i<2;i++){
 const n=lab.rows[i].length-4;
 Object.assign(lab.refs[i],{terms:[{at:4,char:i?'液':'质质',choices:['溶液'],reason:'原图复读'}],
  boxes:[[0,0,.1,1],[.2,0,1,1]],inkCells:[null,[4,n,2000,10000]],
  stops:[null,Array.from({length:n-1},(_,k)=>Math.floor(10000*(k+1)/n))]});
}
const formula=repeatGroup(lab.rows,lab.refs,{i:0,p:lab.refs[0].terms[0]});
assert.equal(exercise(lab.rows,lab.refs,formula),2);
assert(!repeatGroup(['金额'+lab.rows[0],...lab.rows.slice(1)],lab.refs,{i:0,p:lab.refs[0].terms[0]}));
const rows=['甲行','乙行'],refs=test.refs.slice(0,2).map((r,page)=>({...r,page,sourceRow:0,terms:[]}));
const areas=refs.map((r,page)=>({page,row:0,after:!!page,box:[.1,.2,.8,.3],
 proof:{uri:'ink',sourceRow:-1,ratio:6},rescue:[['频率',1000,4000,!page]]}));
const figures=[{row:1,bound:1,side:{from:0,to:1},page:1,box:[0,.5,1,.7]}];
const query=(areas,figures=[])=>repeatGroup(rows,refs,{word:'频率',areas,figures});
assert(!query(areas.slice(0,1)));
assert(!query(areas,[{page:1,kind:'signature',box:[0,0,1,1]}]));
const found=query(areas,figures),both=new Map(found.items.map(({p})=>[p,'频率']));
assert(!repeatSelection(found,both,rows,refs,areas.slice(1)));
assert(!repeatSelection(found,both,rows,refs,areas,[{page:0,kind:'signature',box:[0,0,1,1]}]));
for(const map of [both,new Map([[found.items[1].p,'频率']])]){
 const edits=repeatSelection(found,map,rows,refs,areas,figures);
 const result=run(rows,refs,edits,areas,figures);
 assert.equal(result.applied,(map.size===2?'频率\n':'')+'甲行\n乙行\n频率');
 assert.equal(result.after.filter(r=>r.pending).length,map.size);
 assert.equal(result.art[0].side.to,map.size);
 assert(result.restored===rows.join('\n')&&result.refs===refs&&result.restoredArt===figures);
 assert(!repeatGroup(result.applied.split('\n'),result.after,{word:'频率',areas,figures}));
}
console.log('PASS controls, opt-in subsets, terms, mixed cells, kept formula fields, pending strips, undo and protected fields');
for(const dir of process.argv.slice(2)){
 const summary={photos:0,empty:0,terms:0,groups:[],subsets:0};
 for(const file of fs.readdirSync(dir).filter(f=>/\.json$/.test(f))){
  const {data,refs}=JSON.parse(fs.readFileSync(path.join(dir,file)));
  if(typeof data!=='string')continue;
  summary.photos++;if(!data.trim())summary.empty++;
  if(!refs)continue;
  const rows=data.split('\n'),seen=new Set();
  for(const [i,r] of refs.entries())Object.assign(r,{page:0,sourceRow:i});
  for(const [i,r] of refs.entries())for(const p of r.terms||[]){
   const key=p.char+'>'+p.choices?.[0];
   if(/^[\u3400-\u9fff]{2,8}$/.test(p.char))summary.terms++;
   if(seen.has(key))continue;
   const g=repeatGroup(rows,refs,{p,i});
   if(!g)continue;
   seen.add(key);
   summary.subsets+=exercise(rows,refs,g);
   const own=g.items.filter(e=>e.own).length;
   summary.groups.push({id:path.basename(file,'.json'),own,found:g.items.length,positions:g.items.map(e=>e.i+1)});
  }
 }
 console.log(JSON.stringify(summary));
}