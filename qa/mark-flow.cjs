/* global __dirname */
const assert=require('node:assert/strict'),path=require('node:path');
const {transformFileSync}=require('@babel/core');
const {code}=transformFileSync(path.resolve(__dirname,'../TextReader.js'),{configFile:false,babelrc:false,
 plugins:[['@babel/plugin-transform-react-jsx',{runtime:'automatic'}],'@babel/plugin-transform-modules-commonjs']});
const fixture={data:'真实正文\n虚构签名',refs:[{},{}],inkReview:{boxes:[[.1,.55,.35,.68]],uri:'preview'}};
const signed={data:'真实正文',refs:[{figures:[{kind:'signature',manual:true,uri:'ink',box:fixture.inkReview.boxes[0]}]}]};
const crop={topLeft:{x:0,y:0},topRight:{x:640,y:0},bottomRight:{x:640,y:900},bottomLeft:{x:0,y:900}};
async function trial(mode,folder){
 const batch=mode==='batch',restoring=mode.startsWith('restore');
 const checkpoints=[];
 let index,state=[],writes=[],moved=0,warnings=[],tree;
 const slot=initial=>{
  const n=index++;
  if(n===state.length)state.push(typeof initial==='function'?initial():initial);
  return [state[n],v=>{state[n]=typeof v==='function'?v(state[n]):v}];
 };
 const page={name:'a',uri:'a'},newPage={name:'b',uri:'b'};
 const props={pages:batch?Array.from({length:10},(_,i)=>({name:'F'+String(i+1).padStart(2,'0')})):[page],Editor:'editor',automatic:true,autoLayout:true,close:()=>{},
  replaceProtected:async(old,scan,image,settings,checkpoint)=>{
   if(restoring&&!checkpoint(newPage))throw Error('full');
   if(batch){
    assert.equal(old,props.pages[moved]);
    const replacement={name:old.name+'-marked'};
    props.pages=props.pages.map(p=>p===old?replacement:p);
    moved++;return replacement;
   }
   assert.equal(old,page);moved++;if(mode==='full')throw Error('full');
   props.pages=[newPage];return newPage;
  }};
 const mocks={
  'react':{useState:slot,useMemo:fn=>fn(),useCallback:fn=>fn,useRef:v=>slot({current:v})[0],useEffect(){}},
  'react/jsx-runtime':require('react/jsx-runtime'),
  'react-native':{StyleSheet:{create:s=>s},Alert:{alert:m=>warnings.push(m)},useWindowDimensions:()=>({width:390,height:844}),Platform:{OS:'ios'}},
  './UI':{usePalette:()=>({}),Action:'Action'},'./ProofText':{pageMarks:r=>r.map(()=>[])},
  './reread':require('../reread'),'./protection':require('../protection'),'./Typesetter':'typesetter',
  './documents':{editBackup:()=>({write(...args){checkpoints.push(args);return mode!=='restore-full'}}),
   recognitionSource:()=>restoring?{}:{projection:{sourceSize:[640,900]}},
   reopen:async p=>({image:'image',replace:p,previous:{rotation:0,corners:crop}}),
   rememberRecognition:async(p,r)=>{assert(!r.inkReview);writes.push([p.name,r.data])}}
 };
 const mod={};
 Function('exports','require',code)(mod,n=>mocks[n]||{});
 const render=()=>{index=0;tree=mod.default(props)};
 function find(match){
  const walk=o=>!o?null:Array.isArray(o)?o.map(walk).find(Boolean):match(o)?o:walk(o.props?.children);
  return walk(tree);
 }
 const press=async title=>{
  const node=find(o=>o.props?.title===title);
  assert(node,title);assert(!node.props.disabled);
  await node.props.onPress();render();
 };
 if(restoring){
  const line={page:0,sourceRow:0,adjusted:true,boxes:[[.1,.2,.8,.24]]};
  props.restored={name:'待校对.txt'};
  props.initial='校对正文\n虚构签名';
  props.scan={references:[line,{page:0,sourceRow:1,boxes:fixture.inkReview.boxes}],cacheLost:true};
  render();
  find(o=>o.props?.accessibilityHint==='保存为可搜索 PDF 或纯文本').props.onPress();render();
  await find(o=>o.type?.name==='SavePanel').props.protect(0);render();
  await tree.props.save('scan',{rotation:0,corners:crop,protectedBoxes:fixture.inkReview.boxes});render();
  tree.props.accept({...signed,refs:[{...signed.refs[0],boxes:line.boxes}]});render();
  assert(!checkpoints.length);
  await press('确认替换本页');
  const [[text,pages,refs,layout]]=checkpoints;
  assert.equal(text,'校对正文');
  assert.equal(refs.length,1);
  assert.equal(layout.figures.length,1);
  assert.equal(pages[0],newPage);
  if(mode==='restore-full'){
   assert(!writes.length&&!moved);
   assert.equal(warnings.length,1);
   assert(find(o=>o.props?.title==='保留旧稿'));
  }else{
   assert.equal(warnings.length,0);
   assert.deepEqual(writes,[['b',signed.data]]);
  }
  return;
 }
 render();
 if(batch){
  // Feed the actual protected OCR responses through one ten-page draft.
  const fs=require('node:fs'),pdf=require('../pdf'),files=[],masks=[],blocks=[];
  for(const [i,item] of props.pages.entries()){
   const prefix=path.join(folder,item.name);
   const {text,refs,standalone}=JSON.parse(fs.readFileSync(prefix+'.input.json'));
   const [photo]=await pdf.archivedPages({bytes:()=>new Uint8Array(fs.readFileSync(prefix+'.pdf'))});
   const boxes=photo.protectedBoxes;
   assert.equal(boxes.length,3);
   files.push(photo);masks.push(boxes);blocks.push('第 '+(i+1)+' 页\n'+text);
   const next=find(o=>o.type?.name==='Reader');
   assert.equal(next.props.step,i);
   next.props.appendPage({...fixture,inkReview:{boxes,uri:'preview'}});render();
   const redo=async()=>{
    await press('检查并调整保护框');
    assert.equal(tree.props.job.replace,item);
    await tree.props.save('scan',{rotation:0,corners:crop,protectedBoxes:boxes});render();
   };
   await redo();
   if(i===4){
    tree.props.accept({data:text,refs:[]});render();
    assert.equal(warnings.pop(),'未更改本页');assert.equal(moved,i);assert.equal(writes.length,i);
    await redo();
   }
   tree.props.accept({data:text,refs,standalone});render();
   assert.equal(writes.length,i);
   await press('确认替换本页');
   assert.deepEqual(writes[i],[item.name+'-marked',text]);
  }
  assert.equal(tree.type,'typesetter');assert(!warnings.length);
  const {text,references,pages}=tree.props;
  assert.equal(text,blocks.join('\n\n'));
  assert.equal(text.split('\n').length,references.length);
  assert.deepEqual(pages.map(p=>p.name),writes.map(w=>w[0]));
  const data=await pdf(files,text,references,masks);
  await pdf.validate(data,10);
  const restored=await pdf.archivedPages({bytes:()=>data});
  assert.deepEqual(restored.map(p=>p.protectedBoxes),masks);
  restored.forEach((p,i)=>assert.deepEqual(p.bytes(),files[i].bytes()));
  fs.writeFileSync(path.join(folder,'batch.pdf'),data);
  return;
 }
 const reader=find(o=>o.type?.name==='Reader');
 reader.props.appendPage(fixture);render();
 assert(!writes.length&&!moved&&!find(o=>o.type==='typesetter'));
 if(mode==='ignore'){
  await press('不保护这些区域，保留初读文字');
  assert.deepEqual(writes,[['a',fixture.data]]);
  assert.equal(tree.type,'typesetter');assert.equal(tree.props.text,fixture.data);return;
 }
 await press('检查并调整保护框');
 assert.equal(tree.type,'editor');
 const {job,cancel}=tree.props;
 assert(!job.previous.protectedBoxes);
 assert(Math.abs(job.previous.suggestions[0][0]-.1)<1e-6);
 cancel();render();assert(!writes.length&&!moved);
 await press('检查并调整保护框');
 await tree.props.save('scan',{rotation:0,corners:crop,protectedBoxes:fixture.inkReview.boxes});render();
 assert.equal(tree.type.name,'ProtectedRead');
 tree.props.accept(signed);render();
 assert(!writes.length&&!moved);
 await press('确认替换本页');
 if(mode==='full'){assert.equal(warnings.length,1);assert.equal(writes.length,0);assert(find(o=>o.props?.title==='返回核对'));return}
 assert.equal(tree.type,'typesetter');assert.equal(tree.props.text,signed.data);
 assert.deepEqual(writes,[['b',signed.data]]);assert.equal(moved,1);
}
(async()=>{for(const mode of ['ignore','confirm','full','restore','restore-full']){await trial(mode);console.log('PASS decision',mode)}
 if(process.argv[2]){await trial('batch',process.argv[2]);console.log('PASS ten pages, missing artwork retry, restored order and 30 marks')}
})().catch(e=>{console.error(e);process.exitCode=1});