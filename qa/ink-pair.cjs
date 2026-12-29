/* global __dirname */
// Run without inputs for synthetic controls, or pass the 13-page "current" prefix.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const src=name=>fs.readFileSync(path.resolve(__dirname,'../'+name+'.js'),'utf8');
const s=src('ProofText'),t=src('TextReader');
const {pageMarks,evidencePages,wordEvidence,inkFrame,fitInk,canLocateInk}=Function(
  s.slice(s.indexOf('export function changedRange'),s.indexOf('export default function ProofText')).replaceAll('export function','function')+
  t.slice(t.indexOf('function inkFrame('),t.indexOf('function InkCrop('))+
  'return {pageMarks,evidencePages,wordEvidence,inkFrame,fitInk,canLocateInk}')();

const p={at:0,char:'海抱',choices:['海报'],reason:'同页用词'};
const rows=['海抱','海报和海报','海报'];
const refs=rows.map((row,sourceRow)=>({page:0,sourceRow,uri:'strip',ratio:row.length,boxes:[{}],
  stops:[Array.from({length:row.length-1},(_,i)=>(i+1)*10000/row.length)]}));
refs[0].terms=[p];
refs[1].points=[{at:0,char:'海'}];
refs[2].page=1;
function find(originalRows){
  const evidence=wordEvidence(p,0,refs,evidencePages(rows,refs,originalRows));
  if (!originalRows) assert.deepEqual(pageMarks(rows,refs)[0][0].pageMatch,evidence);
  return evidence;
}
assert.equal(find().at,3);
assert.equal(find(['海抱','原来是别字','海报']),undefined);
refs[1].adjusted=true;
assert.equal(find(),undefined);
refs[1].adjusted=false;
refs[2].page=0;
Object.assign(p,{reason:'图内题字',captionRow:2});
assert.equal(find().line,2);
for(const invalid of [{uri:null},{uncertain:true},{page:1},{sourceRow:3},{stops:[]},{vertical:true}]){
  const old=refs[2];refs[2]={...old,...invalid};
  assert.equal(find(),undefined);refs[2]=old;
}

let pairs=0,fitted=0,previous=0,redirected=0,withdrawn=0;
function visible(frame,ratio){
  assert(frame);
  for(const width of [102,137]){
    const f=fitInk(frame,ratio,width,116);
    assert(f.height>0 && f.height<=116);
    assert(f.left>=f.offset-0.0001 && f.left+f.mark<=f.offset+width+0.0001);
  }
  if(frame.width>102)fitted++;
}
visible({left:0,width:337},2.86);
visible({left:900,width:260},10);
fitted=0;
if(process.argv[2])for(let n=1;n<=13;n++){
  const doc=JSON.parse(fs.readFileSync(process.argv[2]+'-p'+n+'.json','utf8'));
  const text=doc.data.split('\n'),strips=doc.refs.map((r,sourceRow)=>({...r,sourceRow,page:0}));
  const pages=evidencePages(text,strips);
  for(const [i,ref] of strips.entries())for(const term of ref.terms||[]){
    const m=wordEvidence(term,i,strips,pages);
    // Previous sheet used the first raw match, including uncertain glyphs.
    const word=term.choices[0];
    const old=word.length<2?-1:text.findIndex((row,j)=>i!==j && !strips[j].adjusted &&
      !strips[j].fragment && !strips[j].vertical && canLocateInk(strips[j],row) &&
      (term.reason==='图内题字'?j===term.captionRow && row===word:row.includes(word)));
    if(old>=0){
      previous++;
      if(!m)withdrawn++;
      else if(m.line!==old || m.at!==text[old].indexOf(word))redirected++;
    }
    if(!m)continue;
    const source=pages.get(0).find(r=>r.i===m.line);
    assert(source.clean.startsWith(m.word,m.at));
    visible(inkFrame(strips[m.line],text[m.line],m,null,116),strips[m.line].ratio);
    pairs++;
  }
  if(n===1)assert(pageMarks(text,strips).flat().some(mark=>mark.pageMatch?.caption));
}
console.log('PASS duplicate, modified, cross-page and missing strips, title, 320/390 geometry');
if(process.argv[2])console.log({previous,redirected,withdrawn,pairs,fitted});
