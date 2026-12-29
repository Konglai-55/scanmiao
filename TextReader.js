import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo, Alert, AppState, BackHandler, FlatList, Image, KeyboardAvoidingView, Platform, Pressable, ScrollView, Share,
  StyleSheet, Text, TextInput, View, useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Asset } from 'expo-asset';
import { File } from 'expo-file-system';
import * as Clipboard from 'expo-clipboard';
import { WebView } from 'react-native-webview';
import { StatusBar } from 'expo-status-bar';
import { Image as AnimatedImage } from 'expo-image';
import { Action, ScanCard, usePalette } from './UI';
import { recordTime } from './metrics';
import mergeRead from './reread';
import remapProtection from './protection';
import { autoCorrect, checkPages, reopen, editBackup, proofPage, protectedBoxes, readRecognition, recognitionSource, rememberRecognition } from './documents';
import differences from './public/differences';
import Typesetter from './Typesetter';
import RegionReview from './RegionReview';
import LineReview from './LineReview';
import ProofText, { canLocateInk, changedRange, draftTerm, evidencePages, learnedTerms, pageMarks, repeatGroup, repeatSelection, termBounds, wordEvidence } from './ProofText';

// Never feed a display filter back into OCR. Untouched originals skip the
// second JPEG encode. Perspective, manual geometry and protected ink use a canvas.
async function recognitionCommand(page,fast,whole,automatic) {
  const {file,crop:previous}=recognitionSource(page,whole);
  const image=await file.base64();
  if (!previous) return 'window.readPage(...' + JSON.stringify([image,fast,false,true,automatic,protectedBoxes(page)]) + ');true;';
  if (![0,1,2,3].includes(previous.rotation)) throw Error('Missing crop');
  const args = JSON.stringify([image,previous,fast,automatic]);
  return require('./vendor/scanic.json').script + `
;(async (jpeg,{corners,rotation,protectedBoxes},fast,automatic)=>{
 ${require('./paper')}
 try {
  const input=new Image();
  input.src='data:image/jpeg;base64,'+jpeg;
  await input.decode();
  for(const key of ['topLeft','topRight','bottomRight','bottomLeft']){
   const {x,y}=corners[key];
   if(!Number.isFinite(x)||!Number.isFinite(y)||x<0||y<0||x>input.width||y>input.height)throw Error('Bad corner');
  }
  const source=await cropPaper(input,corners);
  const page=document.createElement('canvas');
  drawPaper(source,page,rotation);
  const data=page.toDataURL('image/jpeg',.93).split(',')[1];
  page.width=1;
  if(source!==input)source.width=1;
  window.readPage(data,fast,false,true,automatic,protectedBoxes);
 }catch{
  window.ReactNativeWebView.postMessage(JSON.stringify({type:'error',data:'无法还原裁边范围，请返回重新调整纸边。'}));
 }
})(...${args});true;`;
}

function characterLabel(value) {
  if (/^\d$/.test(value)) return '数字 ' + value;
  if (/^[A-Za-z]$/.test(value)) return '字母 ' + value;
  return value === '*' ? '星号 *' : value;
}

// Keep the photo fixed and shift later offsets by the full change in length.
function adjustReference(ref, row, point, replacement) {
  const {at,char}=point;
  const delta=replacement.length-char.length;
  const shift = p => {
    if (p===point) return null;
    if (!p || p.at+p.char.length<=at) return p;
    return p.at>=at+char.length ? {...p,at:p.at+delta} : null;
  };
  const fields = row.split('  ');
  const col = row.slice(0,at).split('  ').length-1;
  const index = Array.from(row.slice(0,at).split('  ').at(-1)).length;
  const stops = ref.stops?.map((edges,i) => {
    if (i!==col || !edges || edges.length+1!==Array.from(fields[i]).length) return edges;
    const next = edges.slice();
    if (point.reason==='图内题字') {
      // Only redistribute the disputed ink. Anchor the shared prefix and suffix.
      let a=0,b=0;
      while (a<char.length && char[a]===replacement[a]) a++;
      while (b<Math.min(char.length,replacement.length)-a && char.at(-1-b)===replacement.at(-1-b)) b++;
      if (a+b===Math.min(char.length,replacement.length)) {
        if (a) a--;
        else if (b) b--;
      }
      const l=edges[index+a-1]??0,r=edges[index+char.length-b-1]??10000;
      const count=replacement.length-a-b;
      next.splice(index+a,char.length-a-b-1,...Array.from({length:count-1},(_,j)=>Math.round(l+(r-l)*(j+1)/count)));
    } else if (Math.abs(delta)>1 || (delta===1 && char.length===2)) {
      // A merged word can hide several glyphs. Retain its outer boundaries.
      const before=Array.from(char).length, after=Array.from(replacement).length;
      const l=edges[index-1]??0, r=edges[index+before-1]??10000;
      next.splice(index,before-1,...Array.from({length:after-1},(_,j)=>Math.round(l+(r-l)*(j+1)/after)));
    } else if (delta===-1 && point.reason==='初读' && char.length===3) {
      // Restoring a missed middle glyph merges its two ink boundaries.
      next.splice(index,2,Math.round((edges[index]+edges[index+1])/2));
    } else if (delta<0) next.splice(index,1);
    else next.splice(index,0,Math.round(((edges[index-1]??0)+(edges[index]??10000))/2));
    return next;
  });
  return {...ref, adjusted:true, focus:shift(ref.focus), terms:ref.terms?.map(shift).filter(Boolean), points:ref.points?.map(shift).filter(Boolean), stops};
}

// Keep hints wholly inside the unchanged prefix or suffix. If repeated
// characters make the edit location ambiguous, skip the whole overlap.
function editReference(ref, before, after) {
  if (!ref || before===after) return ref;
  // Manual replacements of equal length keep their crop, but are no longer
  // independent evidence of what was written on another line.
  if (before.length===after.length) return {...ref,adjusted:true};
  const shorter=Math.min(before.length,after.length);
  let head=0,tail=0;
  while (head<shorter && before[head]===after[head]) head++;
  while (tail<shorter && before.at(-tail-1)===after.at(-tail-1)) tail++;
  const left=Math.min(head,shorter-tail), right=before.length-Math.min(tail,shorter-head);
  const align=p=>{
    if (!p || p.at+p.char.length<=left) return p;
    if (p.at>=right) return {...p,at:p.at+after.length-before.length};
    return null;
  };
  const keep=list=>list?.map(align).filter(Boolean);
  const from=before.split('  '), to=after.split('  ');
  const stops=ref.stops?.map((edges,i)=>from[i]===to[i]?edges:null);
  return {...ref,adjusted:true,focus:align(ref.focus),points:keep(ref.points),terms:keep(ref.terms),stops};
}

// Only single-column strips have a single set of horizontal glyph stops.
function inkFrame(reference,row,spot,selected,height=58) {
  if (!reference || reference.adjusted) return null;
  const photo=height*reference.ratio;
  if (reference.inkCells) {
    const at=selected?.start ?? spot.at;
    const range=termBounds(reference,row,at,selected?selected.end-at:spot.char.length);
    if (!range) return null;
    const width=Math.max(17,photo*(range[1]-range[0])+5);
    return {left:Math.max(0,Math.min(photo-width,photo*(range[0]+range[1])/2-width/2)),width};
  }
  if (!canLocateInk(reference,row)) return null;
  const edges=reference.stops?.[0];
  let center=spot.x*photo, width=(spot.char.length>1 ? 50 : 30)*height/58;
  if (reference.boxes?.length===1 && edges && edges.length+1===Array.from(row).length) {
    const start=selected?.start ?? spot.at;
    const end=selected?.end ?? spot.at+spot.char.length;
    const left=edges[Array.from(row.slice(0,start)).length-1] ?? 0;
    const right=edges[Array.from(row.slice(0,end)).length-1] ?? 10000;
    width=Math.max(17,photo*(right-left)/10000+5);
    center=photo*(left+right)/20000;
    // The first or last OCR cell can include part of a drawing in the margin.
    // If it spans more than a line height, centre on the predicted glyph instead.
    if (spot.char.length===1 && (left===0 || right===10000) && width>height && Number.isFinite(spot.x)) {
      center=spot.x*photo;
      width=height*.52;
    }
    if (spot.char.length===2 && spot.choices?.[0]?.length===3) width=Math.max(17,(width-5)/3+5);
  }
  return {left:Math.max(0, Math.min(photo-width,center-width/2)),width};
}

// Keep the whole word inside its blue frame even on narrow phones.
function fitInk(frame,ratio,width,height) {
  const scale=Math.min(1,(width-8)/frame.width);
  const photo=height*ratio*scale;
  const center=(frame.left+frame.width/2)*scale;
  const offset=Math.max(0,Math.min(photo-width,center-width/2));
  return {photo,offset,height:height*scale,left:frame.left*scale,mark:frame.width*scale};
}

function InkCrop({row,width,frame,height,pan}) {
  const strip=useRef(null);
  if(!frame)return <Image accessibilityLabel="定位不确定，显示整行原迹" source={{uri:row.uri}}
    style={{height,width,backgroundColor:'white',borderRadius:9}} resizeMode="contain"/>;
  const fit=fitInk(frame,row.ratio,width,height);
  const ink=<View style={{width:fit.photo,height:fit.height,left:pan?0:-fit.offset}}>
    <Image accessible={false} source={{uri:row.uri}} style={{width:fit.photo,height:fit.height}} resizeMode="stretch"/>
    <View style={[s.inkBox,{left:fit.left,width:fit.mark}]}/>
  </View>;
  return <View style={{width,height,justifyContent:'center',backgroundColor:'white',borderRadius:9,overflow:'hidden'}}>
    {pan ? <ScrollView key={fit.offset} ref={strip} horizontal accessibilityLabel={pan}
      contentContainerStyle={{alignItems:'center'}}
      onContentSizeChange={()=>strip.current?.scrollTo({x:fit.offset,animated:false})}>{ink}</ScrollView> : ink}
  </View>;
}

function PageInk({rows,references,line,point,match,multi}) {
  const c=usePalette();
  const {width,height,fontScale}=useWindowDimensions();
  const [large,setLarge]=useState(false);
  const compact=width/fontScale<365 || height<680;
  const clip=(width-32-48-12)/2;
  const size=large ? (compact?103:130) : (compact?54:60);
  const zoom=large?'收起':'放大';
  const labels=[line,match.line].map((i,k)=>(k?match.caption?'图内第':'同页第':multi?'第'+(references[i].page+1)+'页':'第')+
    ((references[i].sourceRow??i)+1)+'行 · '+(k?match.word:match.original));
  return <View style={{marginBottom:8}}>
    <Pressable accessibilityRole="button" accessibilityState={{expanded:large}}
      accessibilityLabel={zoom+'笔迹对照，'+labels.join('，')}
      onPress={()=>setLarge(!large)} style={({pressed})=>[s.review,{gap:6,opacity:pressed?.8:1}]}>
      {[line,match.line].map((i,k)=><View key={i} style={{width:clip,gap:4}}>
        <Text numberOfLines={1} adjustsFontSizeToFit style={{fontSize:compact?12:13,color:k?c.blue:c.dim,fontWeight:'600'}}>{labels[k]}</Text>
        <InkCrop row={references[i]} width={clip} height={size} pan={large&&labels[k]}
          frame={inkFrame(references[i],rows[i],k?match:point,null,size)}/>
      </View>)}
      <View style={[s.inkZoom,{backgroundColor:c.tint}]}>
        <Image accessible={false} source={require('./assets/proof-cat.png')} style={{width:48,height:48,marginTop:-8}}/>
        <Text style={{fontSize:14,color:c.blue,fontWeight:'600'}}>{zoom}</Text>
      </View>
    </Pressable>
    {large && <Text style={{fontSize:13,color:c.dim,marginTop:5}}>左右滑动可查看两行原迹</Text>}
  </View>;
}

function DraftWords({words,remember,remove,search,close}) {
  const c=usePalette();
  const [value,setValue]=useState('');
  const word=value.trim();
  function add() {
    if (!draftTerm(word)) return Alert.alert('请输入 2 到 8 个汉字','金额、日期、否定词等请逐处核对。');
    remember([word]);setValue('');search(word);
  }
  return <SafeAreaView onAccessibilityEscape={close} style={[s.root,{backgroundColor:c.paper}]}>
    <View style={s.bar}>
      <Pressable accessibilityRole="button" style={s.back} onPress={close}><Text style={[s.link,{color:c.blue}]}>返回</Text></Pressable>
      <Text style={[s.title,{color:c.ink}]}>本稿词库</Text>
      <Pressable accessibilityRole="button" disabled={!words.length} style={s.next}
        onPress={()=>Alert.alert('清空本稿词库？','已校对的正文不会改变。',[{text:'取消',style:'cancel'},{text:'清空',style:'destructive',onPress:()=>remove()}])}>
        <Text style={[s.link,{color:words.length?c.blue:c.dim}]}>清空</Text>
      </Pressable>
    </View>
    <View style={[s.guide,s.review,{backgroundColor:c.tint}]}>
      <Image source={require('./assets/proof-cat.png')} accessible={false} style={{width:62,height:62,marginTop:-16,alignSelf:'flex-end'}}/>
      <Text style={{flex:1,lineHeight:21,fontSize:14,color:c.ink}}>输入一个词，同时查正文和漏读区域。这里只记本次校对的词，退出稿件后清空。</Text>
    </View>
    <View style={[s.review,{marginBottom:16}]}>
      <TextInput accessibilityLabel="正确的词语" placeholder="输入正确写法" placeholderTextColor={c.dim} value={value}
        onChangeText={setValue} onSubmitEditing={add} returnKeyType="search" autoCorrect={false}
        style={{flex:1,color:c.ink,fontSize:17,minHeight:48,backgroundColor:c.surface,paddingHorizontal:14,borderRadius:14}}/>
      <Pressable accessibilityRole="button" onPress={add} style={[s.selectWords,{backgroundColor:c.primary,minHeight:48}]}>
        <Text style={{fontWeight:'600',color:c.onPrimary}}>添加并联查</Text>
      </Pressable>
    </View>
    <FlatList data={words} keyboardShouldPersistTaps="handled" keyExtractor={v=>v}
      ListEmptyComponent={<Text style={[s.muted,{color:c.dim}]}>可以先输入一个经常写到的词。逐一核对原迹，勾选后才会修改。</Text>}
      renderItem={({item})=><View style={[s.review,s.suggestion,{backgroundColor:c.surface,borderColor:c.line}]}>
        <Pressable accessibilityRole="button" accessibilityLabel={'联查'+item} onPress={()=>search(item)} style={[s.review,{flex:1,minHeight:58}]}>
          <Text style={{flex:1,color:c.ink,fontSize:17,fontWeight:'600'}}>{item}</Text>
          <Text style={{color:c.blue,fontSize:15}}>联查 ›</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={'移除'+item} onPress={()=>remove(item)} style={s.choice}>
          <Text style={{color:c.dim,fontSize:14}}>移除</Text>
        </Pressable>
      </View>}/>
  </SafeAreaView>;
}

function WordReview({ terms:base, rows, references, multi, close, apply, color, paired, initial, originalRows, repeat, areas, figures }) {
  const c = usePalette();
  const {width,fontScale} = useWindowDimensions();
  const narrow = width/fontScale<360;
  const [group,setGroup] = useState(repeat);
  const terms=group?.items || base;
  const [checked,setChecked] = useState(()=>new Map(repeat?.anchor?[[repeat.anchor.p,repeat.anchor.p.choices[0]]]:[]));
  const [onlyChecked,setOnlyChecked] = useState(false);
  const offer=useMemo(()=>{
    if (group || initial || paired || checked.size!==1) return;
    const seed=base.find(({p})=>checked.has(p) && checked.get(p)===p.choices[0]);
    if (seed) return repeatGroup(rows,references,seed,originalRows);
  },[group,initial,paired,checked,base,rows,references,originalRows]);
  function leave(){
    if (!group || repeat) return discardManual(close);
    setChecked(new Map([[group.anchor.p,group.anchor.p.choices[0]]]));
    setGroup(null);setOnlyChecked(false);
  }
  function commit(){
    if (!group) return apply(terms.filter(t=>checked.has(t.p)).map(({i,p})=>({i,p,to:checked.get(p)})));
    const selected=repeatSelection(group,checked,rows,references,areas,figures);
    if (!selected) return Alert.alert('正文已变化','已保留当前编辑，请返回重新核对。');
    apply(selected);
  }
  // Show insertions first. Keep the original order for applying edits and computing offsets.
  const added = ({p})=>initial && p.char.length>p.choices[0].length;
  const inserts = initial ? terms.filter(added) : [];
  const display = inserts.length ? [...inserts,...terms.filter(t=>!added(t))] : terms;
  const [expanded,setExpanded] = useState(inserts[0]?.p ?? (terms.length===1 ? terms[0].p : null));
  const list = useRef(null);
  const all = checked.size===terms.length;
  const matches=useMemo(()=>{
    const found=new Map();
    if (paired || initial) return found;
    const pages=evidencePages(rows,references,originalRows);
    for (const {p,i,match:source} of terms) {
      if (p.area) continue;
      const match=source || wordEvidence(p,i,references,pages);
      if (match) found.set(p,match);
    }
    return found;
  },[paired,initial,rows,references,originalRows,terms]);
  const supported = paired || initial || group ? [] : terms.filter(({p})=>p.supported && p.reason!=='图内题字' &&
    (p.reason!=='同页用词' || matches.has(p)));
  const remaining = supported.filter(({p})=>!checked.has(p));
  const manual = Platform.OS==='ios' && !initial && !group;
  // Preview the full edited sentence, including choices next to this word.
  const preview = rows.slice(), positions = new Map();
  for (const {p,i} of terms) {
    if (p.area) continue;
    const value = checked.get(p), row = preview[i];
    const at = p.at + row.length - rows[i].length;
    positions.set(p,at);
    if (value) preview[i] = row.slice(0,at)+value+row.slice(at+p.char.length);
  }
  function choose(p,value) {
    const next = new Map(checked);
    if (!value || value===p.char) next.delete(p);
    else next.set(p,value);
    if (!next.size) setOnlyChecked(false);
    setChecked(next);
  }
  function discardManual(action) {
    if (![...checked].some(([p,to])=>to!==p.choices[0])) return action();
    Alert.alert('放弃手动修改？','这些修改还没有应用到正文。',[
      {text:'继续校对',style:'cancel'},
      {text:'放弃修改',style:'destructive',onPress:action},
    ]);
  }
  function toggleAll() {
    // Only the explicit undo list may restore every word in one tap.
    if (!initial || all || onlyChecked) return discardManual(()=>{
      setChecked(new Map());
      setOnlyChecked(false);
    });
    setChecked(new Map(terms.map(({p})=>[p,checked.get(p)||p.choices[0]])));
  }
  function suggestion({item:{p,i,photo,own,shape,variant,weak},index}) {
    const anchor=group?.anchor?.p===p;
    const pageStart=group && (!index || references[terms[index-1].i].page!==references[i].page);
    const ref = references[i], chosen = checked.get(p);
    const custom = chosen && chosen!==p.choices[0];
    const open = expanded===p;
    const height = open ? 116 : 56;
    const clip = Math.max(110,width-110); // page and card insets plus the zoom button
    const candidate = chosen || p.choices[0];
    if (p.area) {
      const {proof,after,row,page}=p.area;
      const location=(multi?'第 '+(page+1)+' 页 · ':'')+'第 '+(row+1)+' 行'+(after?'后':'前');
      const [l,r]=p.range, w=height*proof.ratio;
      return <View style={[s.suggestion,{backgroundColor:chosen?c.tint:c.surface,borderColor:chosen?c.primary:c.surface}]}>
        <Text style={{fontSize:14,color:c.dim}}>{location} · {weak?'字形存疑，请放大核对':'漏读区域'}</Text>
        <Pressable accessibilityRole="button" accessibilityState={{expanded:open}} onPress={()=>setExpanded(open?null:p)}
          accessibilityLabel={(open?'收起':'放大')+location+'的漏读原迹'} style={[s.review,{gap:6}]}>
          <InkCrop row={proof} pan={open && location} width={clip} height={height}
            frame={{left:Math.max(0,l*w-3),width:(r-l)*w+6}}/>
          <Text style={[s.zoom,{color:c.blue,backgroundColor:chosen?c.surface:c.tint}]}>{open?'收起':'放大'}</Text>
        </Pressable>
        <Pressable accessibilityRole="checkbox" accessibilityState={{checked:!!chosen}}
          accessibilityLabel={location+'单独补入'+candidate+'，其余内容留待核对'}
          onPress={()=>choose(p,chosen?null:candidate)} style={[s.review,{minHeight:46}]}>
          <Text style={{flex:1,fontSize:16,color:c.ink}}>只补 <Text style={{fontWeight:'700',color:c.blue}}>「{candidate}」</Text></Text>
          <View style={[s.check,{backgroundColor:chosen?c.primary:c.surface,borderColor:chosen?c.primary:c.dim}]}>
            {!!chosen&&<Text style={{color:c.onPrimary,fontSize:16,fontWeight:'700'}}>✓</Text>}
          </View>
        </Pressable>
        <Text style={{fontSize:13,lineHeight:19,color:c.dim}}>单独插入一行，其余内容仍在「待查」里。</Text>
      </View>;
    }
    const at = positions.get(p), end = at+(chosen||p.char).length;
    const radius = open ? preview[i].length : Math.max(2,Math.min(8,Math.floor((clip/(14*fontScale)-(multi?13:7)-candidate.length)/2)));
    const before = (at>radius?'…':'')+preview[i].slice(Math.max(0,at-radius),at);
    const after = preview[i].slice(end,end+radius)+(end+radius<preview[i].length?'…':'');
    const line = ref.sourceRow<0?'补写行':'第 '+((ref.sourceRow??i)+1)+' 行';
    const location = (multi?'第 '+(ref.page+1)+' 页 · ':'')+line;
    const source=matches.get(p);
    const reason = custom ? '已手改' : !source && (p.reason==='图内题字' || p.reason==='同页用词') ? '笔迹待核' :
      p.reason==='双字候选' && ref.sourceRow===0 ? '标题待核' :
      p.reason || (candidate.length>p.char.length ? '补字' : '词语建议');
    const badge = group ? anchor?'本次选词':shape?'字形相近':variant?'不同读法':own?'本行候选':'同页参照' : paired ? custom?'已手改':color?'改用裁边':'改用整图' : added({p})?'自动补字':initial?'还原初读':
      reason==='同页候选'?'笔迹待核':reason==='同页用词'?narrow?'同页词':'同页也有':reason;
    // A word elsewhere on the page is a comparison, never permission to select it.
    const match=open && !custom && source;
    const other=match?.line;
    const sample = references[other];
    const backed=!custom && supported.some(t=>t.p===p);
    const evidence = sample && (multi && ref.page!==sample.page?'第 '+(sample.page+1)+' 页 · ':'')+(p.reason==='图内题字'?'图内第 ':'第 ')+((sample.sourceRow??other)+1)+' 行 · '+candidate;
    const frame = !paired && inkFrame(ref,rows[i],p,match?null:changedRange(p,candidate),height);
    const zoom = open?'收起':'放大';
    function typeCorrection() {
      const size = p.choices[0].length;
      const count = size+' 个汉字';
      Alert.prompt('手改'+count,location+'　'+before+'「'+p.char+'」'+after,[
        {text:'取消',style:'cancel'},
        {text:'确定',onPress:value=>{
          const char = value?.trim();
          if (char?.length!==size || !/^[\u3400-\u9fff]+$/.test(char)) return Alert.alert('请输入'+count,'如需改变字数或标点，请在正文中编辑。');
          choose(p,char);
        }},
      ],'plain-text',custom?chosen:'');
    }
    return <View style={[s.suggestion,{backgroundColor:chosen?c.tint:c.surface,borderColor:chosen?c.primary:c.surface}]}>
      {pageStart && multi && <Text style={{color:c.blue,fontWeight:'600'}}>第 {ref.page+1} 页</Text>}
      <Pressable accessibilityRole="checkbox" disabled={anchor} accessibilityState={{checked:!!chosen,disabled:anchor}}
        accessibilityLabel={location+'，'+before+p.char+after+'，将'+p.char+'改为'+candidate+(reason?'，'+reason:'')}
        onPress={()=>choose(p,chosen?null:candidate)} style={({pressed})=>[s.review,{minHeight:50,gap:narrow?5:8,opacity:pressed?.6:1}]}>
        <Text numberOfLines={1} adjustsFontSizeToFit style={{fontSize:narrow?17:19,fontWeight:'500',color:c.ink,flexShrink:1}}>
          {p.char}<Text style={{fontSize:16,color:c.dim}}>{narrow?' → ':' → '}</Text><Text style={{fontWeight:'700',color:c.blue}}>{candidate}</Text>
        </Text>
        <Text style={[s.reason,narrow&&{paddingHorizontal:5,fontSize:12},{color:backed?c.blue:c.dim,backgroundColor:backed?(chosen?c.surface:c.tint):c.paper}]}>
          {badge}
        </Text>
        <View style={[s.check,{backgroundColor:chosen?c.primary:c.surface,borderColor:chosen?c.primary:c.dim}]}>
          {!!chosen&&<Text style={{color:c.onPrimary,fontSize:16,fontWeight:'700'}}>✓</Text>}
        </View>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityState={{expanded:open}} accessibilityLabel={zoom+location+'的「'+p.char+'」笔迹'+(evidence?'，参照'+evidence:'')}
        onPress={()=>{
          setExpanded(open?null:p);
          if (!open) requestAnimationFrame(()=>list.current?.scrollToIndex({index,animated:false}));
        }} style={({pressed})=>[s.review,{gap:6,opacity:pressed?.72:1}]}>
        {paired || sample ? [ref,photo||sample].map((image,k)=><View key={k} style={{gap:5,width:(clip-6)/2}}>
          <Text style={{color:c.dim,fontSize:13}}>{paired ? !!k!==!!color?'整图':'裁边' :
            k?evidence:line+' · '+p.char}</Text>
          <InkCrop row={image} pan={open && (k?evidence:location)} width={(clip-6)/2} height={height}
            frame={match && k ? inkFrame(sample,rows[other],match,null,height) : frame}/>
        </View>) : <InkCrop row={ref} pan={open && location} width={clip} height={height} frame={frame}/>}
        <Text style={[s.zoom,{color:c.blue,backgroundColor:chosen?c.surface:c.tint}]}>{zoom}</Text>
      </Pressable>
      {!!match && <Text style={{color:c.dim,fontSize:13}}>{shape?'笔画分布相近，请对照右侧原迹确认':'左右滑动可查看两行原迹'}</Text>}
      <View style={[s.review,{minHeight:46}]}>
        <Text style={{flex:1,color:c.dim,fontSize:14,lineHeight:21,paddingVertical:6}}>{location}　{before}<Text style={{fontWeight:'700',color:chosen?c.blue:c.ink}}>{chosen||p.char}</Text>{after}</Text>
        {manual && <Pressable accessibilityRole="button" accessibilityLabel={'手改'+location+'的'+p.char}
          onPress={typeCorrection} style={s.choice}><Text style={{color:c.blue,fontSize:14}}>手改</Text></Pressable>}
      </View>
    </View>;
  }
  return <SafeAreaView onAccessibilityEscape={leave} style={[s.root,{backgroundColor:c.paper}]}>
    <View style={s.bar}>
      <Pressable accessibilityRole="button" style={[s.back,{minWidth:68}]} onPress={leave}><Text style={[s.link,{color:c.blue}]}>{group&&!repeat?'返回':'取消'}</Text></Pressable>
      <Text style={[s.title,{color:c.ink}]}>{group?'同稿联查':paired?'汉字对照':initial?'初读对照':'词语校对'}</Text>
      {group || (!initial && !checked.size) ? <View style={{width:68}}/> : <Pressable accessibilityRole="button" style={[s.next,{minWidth:68}]} onPress={toggleAll}>
        <Text style={[s.link,{color:c.blue}]}>{all||!initial||onlyChecked?'清空选择':'全选'}</Text>
      </Pressable>}
    </View>
    <View style={[s.guide,s.review,{backgroundColor:c.tint,gap:narrow?5:8}]}>
      <Image accessible={false} source={require('./assets/proof-cat.png')} style={{width:narrow?50:56,height:narrow?50:56,marginTop:-13,marginBottom:-8,alignSelf:'flex-end'}}/>
      <View style={{flex:1,gap:3}}>
        <Text style={{fontSize:15,fontWeight:'600',color:c.ink}}>{group?group.anchor?'还有 '+(terms.length-1)+' 处可核对':'「'+group.word+'」有 '+terms.length+' 处待核':onlyChecked?'已选 '+checked.size+' 处':initial?'左边是当前正文':paired?'对照两次识别结果':expanded?'核对笔迹':narrow?'点图放大':'点笔迹放大对照'}</Text>
        <Text style={{fontSize:13,color:c.dim}}>{group?'逐处看原字，不勾选就保留原文':onlyChecked?'取消勾选可移除':initial?'勾选后可还原为右侧初读':paired?'只比较对齐的汉字，勾选右侧替换':narrow?'确认后应用':'点“应用”才改正文'}</Text>
      </View>
      {!onlyChecked && !!supported.length && <Pressable accessibilityRole="button"
        accessibilityLabel={'勾选有同页或二次识别支持的建议，剩余 '+remaining.length+' 处'+(remaining.length===1?'，'+remaining[0].p.choices[0]:'')}
        disabled={!remaining.length} style={({pressed})=>[s.selectWords,narrow&&{paddingHorizontal:7},{opacity:pressed?.72:1,backgroundColor:c.surface}]}
        onPress={()=>setChecked(new Map([...checked,...remaining.map(({p})=>[p,p.choices[0]])]))}>
        <Text style={{fontSize:14,fontWeight:'600',color:remaining.length?c.blue:c.dim}}>
          {!remaining.length?'已勾选':remaining.length===1?'选「'+remaining[0].p.choices[0]+'」':'选蓝标 '+remaining.length+' 处'}
        </Text>
      </Pressable>}
    </View>
    {!!offer && <Pressable accessibilityRole="button" onPress={()=>{setGroup(offer);setExpanded(null);setOnlyChecked(false)}}
      style={[s.review,{minHeight:46,paddingHorizontal:16,backgroundColor:c.surface}]}>
      <Text style={{color:c.blue,fontSize:15,fontWeight:'600'}}>「{offer.word}」还有 {offer.items.length-1} 处可核对 ›</Text>
    </Pressable>}
    <FlatList ref={list} key={group?'repeat':onlyChecked?'selected':'all'} data={onlyChecked?display.filter(t=>checked.has(t.p)):display} extraData={checked} keyExtractor={({p,i})=>i+'-'+(p.area?p.area.proof.sourceRow:p.at)}
      style={{flex:1}} renderItem={suggestion}/>
    <View style={s.footer}>
      {!group && checked.size>0 && (!all||onlyChecked) && <Pressable accessibilityRole="button" accessibilityState={{selected:onlyChecked}}
        style={[s.next,{paddingHorizontal:10}]} onPress={()=>setOnlyChecked(!onlyChecked)}>
        <Text style={{color:c.blue,fontSize:15,fontWeight:'600'}}>{onlyChecked?'显示全部':'只看已选'}</Text>
      </Pressable>}
      <Pressable accessibilityRole="button" disabled={!checked.size} onPress={commit}
        style={[s.copy,{backgroundColor:checked.size?c.primary:c.line}]}>
        <Text style={[s.copyText,{color:checked.size?c.onPrimary:c.dim}]}>
          {group?.anchor && checked.size===1 ? '只改本次选词' : checked.size ? initial?'还原 '+checked.size+' 处初读':'应用 '+checked.size+' 处修改' : '已选 0 / '+terms.length+' 处'}
        </Text>
      </Pressable>
    </View>
  </SafeAreaView>;
}

function ReadingCat({ size }) {
  const [motion, setMotion] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    const update = reduced => { if (active) setMotion(!reduced); };
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged',update);
    AccessibilityInfo.isReduceMotionEnabled().then(update).catch(()=>update(true));
    return () => { active = false; sub.remove(); };
  },[]);
  return <AnimatedImage accessible={false} pointerEvents="none" style={{width:size,height:size}}
    source={motion && !failed ? require('./assets/reading.webp') : require('./assets/reading.png')}
    contentFit="contain" useAppleWebpCodec={false} onError={()=>setFailed(true)} />;
}

function PageTime() {
  const [start] = useState(Date.now);
  const [seconds,setSeconds] = useState(0);
  useEffect(()=>{
    const tick=setInterval(()=>setSeconds(Math.floor((Date.now()-start)/1000)),1000);
    return ()=>clearInterval(tick);
  },[start]);
  return <Text>{seconds?'本页已用 '+seconds+' 秒':'请稍候…'}</Text>;
}

function RecognitionProgress({progress,step,total,ready,loading,recovering,hidden,pageUri}) {
  const c = usePalette();
  const {width,height,fontScale} = useWindowDimensions();
  const [available,setAvailable] = useState(null);
  const {preview,region,snippet,data,checking,context} = progress || {};
  const stage = context ? '核对上下文' : checking ? '复核笔画' : preview ? '读取文字' :
    recovering && !ready ? '重新加载' : ready ? '定位文字' : loading ? '加载识别包' : '准备识别';
  // Recognition reports finished regions. Both review passes report the item in progress.
  const [current,count] = data || [];
  const unit = context ? '处' : checking ? '行' : '个区域';
  const label = !count ? null : !current ? '找到 '+count+' 个区域' : (checking?'第 ':'已读 ')+current+' / '+count+' '+unit;
  const page = total>1 ? '第 '+(step+1)+' / '+total+' 页' : '本机识别';
  const compact = height<710 || width/fontScale<360;
  const cat = Math.min(Math.round((width-32)*.42),compact ? 112 : 149);
  // Reserve room for the excerpt and the multi-page pause hint in the safe area.
  const room = (available ?? height-146)-cat-((compact?138:158)+(step?36:0))*fontScale;
  const ratio = preview?.ratio || .75;
  const w = Math.min(width-60,420,Math.min(550,Math.max(110,room))*ratio);
  const h = w/ratio;
  const uri = preview?.uri || pageUri;
  const [left,top,right,bottom] = region || [];
  const note = hidden ? '识别完成后，可手动查看结果。' : !preview ?
    recovering ? '上次识别中断，正在用轻量模式重试。' : '文档不会上传。请保持应用打开。' :
    snippet || '蓝框标出刚读过的区域，完成后可以逐行校对。';
  return <ScrollView contentContainerStyle={[s.progress,{gap:compact?11:16}]}
    onLayout={e=>setAvailable(e.nativeEvent.layout.height)}>
    <View style={[s.progressHead,{minHeight:cat,paddingTop:cat*.17}]}>
      <View style={[StyleSheet.absoluteFill,{top:cat*.17,backgroundColor:c.tint,borderRadius:23}]}/>
      <View style={{flex:1,gap:compact?4:7,paddingVertical:10}}>
        <Text style={[s.pageCount,{color:c.blue}]}>{page}</Text>
        <Text accessibilityLiveRegion="polite" style={{color:c.ink,fontSize:compact?19:22,fontWeight:'700'}}>{stage}</Text>
        <Text numberOfLines={1} adjustsFontSizeToFit style={{fontSize:14,fontVariant:['tabular-nums'],color:c.dim}}>
          {label || <PageTime key={step}/>}
        </Text>
        {!!count && <View style={[s.track,{backgroundColor:c.dark?'#355872':'#FFFFFF'}]}
          accessible accessibilityRole="progressbar" accessibilityLabel={page+'，'+stage}
          aria-valuemin={0} aria-valuemax={count} aria-valuenow={current} aria-valuetext={label}>
          <View style={{height:'100%',width:(100*current/count)+'%',borderRadius:4,backgroundColor:c.dark?c.primary:'#3595D8'}}/>
        </View>}
      </View>
      <View style={{alignSelf:'flex-end',marginTop:-cat*.17}}><ReadingCat size={cat}/></View>
    </View>
    {!hidden && !!uri && <View style={[preview && s.sheet,{width:w,height:h}]}>
      <Image accessible={false} source={{uri}} style={{width:w,height:h,borderRadius:6}} resizeMode="contain"/>
      {region && <View style={[s.region,{left:w*left-2,top:h*top-2,width:w*(right-left)+4,height:h*(bottom-top)+4}]}/>}
    </View>}
    <View style={[s.excerpt,{backgroundColor:c.surface}]}>
      <View style={{width:4,borderRadius:2,backgroundColor:c.primary}}/>
      <View style={{flex:1,gap:4}}>
        <Text style={{fontSize:13,fontWeight:'600',color:c.blue}}>{hidden?'已隐藏预览':snippet?'初读片段 · 核对中':preview?'原稿定位':recovering?'正在恢复':'本机处理'}</Text>
        <Text style={{fontSize:compact?14:16,lineHeight:compact?21:24,color:c.ink,minHeight:!hidden?(compact?42:48):undefined}} numberOfLines={!hidden&&snippet?2:undefined}>
          {note}
        </Text>
      </View>
    </View>
    {step>0 && <Text style={{fontSize:14,color:c.dim}}>暂停可先复制前 {step} 页的文字</Text>}
  </ScrollView>;
}

function Reader({pages,step,color,appendPage,setError,hidden,automatic,interrupt}) {
  const web = useRef(null);
  const [source, setSource] = useState(null);
  const [ready,setReady] = useState(false);
  const [retry,setRetry] = useState(false);
  const [progress, setProgress] = useState(null);
  const mounted = useRef(false);
  const ticket=useRef(0);
  const started=useRef(null);
  const timing=useRef(null);
  useEffect(()=>{
    const stop=()=>{
      mounted.current=false;
      ticket.current++;
      interrupt(true);
    };
    const change=AppState.addEventListener('change',value=>{if(value==='background')stop()});
    const memory=AppState.addEventListener('memoryWarning',stop);
    return ()=>{change.remove();memory.remove()};
  },[interrupt]);
  useEffect(()=>{
    mounted.current=true;
    return ()=>{mounted.current=false};
  },[]);

  useEffect(() => {
    let active = true;
    const key=++ticket.current;
    if(started.current===null)started.current=Date.now();
    const valid=()=>active && mounted.current && key===ticket.current;
    async function next() {
      const t=Date.now();
      const page = pages[step];
      try{checkPages([page])}
      catch(e){if(valid())setError(e.message);return;}
      const cached = await readRecognition(page,color,false,automatic);
      if (!valid()) return;
      if (cached) return appendPage({...cached,metric:{start:t,end:Date.now(),load:0,cache:true}});
      if (!ready) {
        const asset = await Asset.fromModule(require('./vendor/reader.html')).downloadAsync();
        if (!asset.localUri) throw Error('Missing OCR asset');
        const src = asset.localUri.endsWith('.html') ? {uri:asset.localUri} : {html:await new File(asset.localUri).text()};
        if (valid()) setSource(src);
        return;
      }
      const command = await recognitionCommand(page,!retry,color,automatic);
      if (!valid()) return;
      timing.current={start:t,load:started.current?t-started.current:0,valid,retry};
      started.current=0;
      web.current?.injectJavaScript(command);
    }
    next().catch(() => {
      if (valid()) setError(ready ? '无法读取此页，请检查文档。' : '无法加载本地识别包。在 Expo Go 中首次使用时，请连接开发电脑。');
    });
    return () => { active=false; };
  }, [step,pages,ready,retry,appendPage,color,setError,automatic]);

  function recover() {
    if (!mounted.current) return;
    ticket.current++;
    timing.current=null;
    if (retry) return setError('识别再次中断，请尝试逐页提取。');
    // Reopen once without the second model. Keep completed pages in the editor.
    setSource(null);
    setReady(false);
    setProgress(null);
    setRetry(true);
  }

  useEffect(() => {
    const timer = setTimeout(() => setError('识别超时。请尝试只识别一页，或裁去多余的背景。'), 90000);
    return () => clearTimeout(timer);
  }, [step,progress,ready,retry,setError]);

  async function receive({ nativeEvent }) {
    if (!mounted.current) return;
    const result = JSON.parse(nativeEvent.data);
    const { type, data } = result;
    if (type === 'error') return setError(data);
    if (type === 'progress') return setProgress(last => ({...result, preview:result.preview || last?.preview}));
    if (type === 'ready') return setReady(true);
    if (type === 'text') {
      if(!timing.current?.valid())return;
      const {valid,...metric}=timing.current;
      timing.current=null;
      await rememberRecognition(pages[step],result,color,automatic,valid);
      if (valid()) {
        setProgress(null);
        appendPage({...result,metric:{...metric,...result.times,end:Date.now()}});
      }
    }
  }

  const pageUri=useMemo(()=>proofPage(pages[step],color).uri,[pages,step,color]);
  return <>
    {source && <View style={s.engine} pointerEvents="none" aria-hidden>
      <WebView ref={web} source={source} incognito originWhitelist={['file://*']}
        allowingReadAccessToURL={source.uri} onMessage={receive}
        onError={() => {if (mounted.current) setError('识别包打开失败，请重新打开文档。')}}
        onContentProcessDidTerminate={recover} />
    </View>}
    <RecognitionProgress progress={progress} step={step} total={pages.length} ready={ready} loading={!!source}
      recovering={retry} hidden={hidden} pageUri={pageUri} />
  </>;
}

function placedFigures(references) {
  return references.flatMap((ref,row)=>ref?.figures?.map(f=>({...f,row,page:ref.page}))||[]);
}

function SavePanel({ output, pdf, saved, saving, hasInk, figures, pages, protect, automatic, skipped, dismiss, finish, share, savePdf, saveText, layout }) {
  const c=usePalette();
  const {file,misaligned}=output;
  const heading=saving?'保存中…':file?'已保存到最近文档':misaligned?'有文字无法对齐原图':'保存到最近文档';
  const resume=()=>{ if (!saving) dismiss(); };
  useEffect(()=>{
    const back=BackHandler.addEventListener('hardwareBackPress',()=>{ if (!saving) dismiss(); return true; });
    return ()=>back.remove();
  },[dismiss,saving]);

  function option(title,detail,action,primary=false) {
    return <Pressable key={title} accessibilityRole="button" accessibilityLabel={title} accessibilityHint={detail}
      disabled={saving} onPress={action} style={({pressed})=>[s.format,{backgroundColor:primary?c.tint:c.paper,
        paddingRight:primary?82:14,opacity:(saving || pressed) ? .62 : 1}]}>
      <Text style={{fontSize:17,fontWeight:'700',color:c.ink}}>{title}</Text>
      {!!detail && <Text style={{fontSize:14,color:c.dim}}>{detail}</Text>}
      {primary && <Image accessible={false} source={require('./assets/proof-cat.png')} style={s.exportCat}/>}
    </Pressable>;
  }
  return <SafeAreaView accessibilityViewIsModal onAccessibilityEscape={resume} style={s.shade}>
    <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={resume}/>
    <View style={[s.exportPanel,{backgroundColor:c.surface}]}>
      <View style={{flexDirection:'row',alignItems:'center',gap:8,marginBottom:5}}>
        <Text accessibilityRole="header" accessibilityLiveRegion="polite"
          style={{flex:1,fontSize:18,fontWeight:'700',color:c.ink}}>{heading}</Text>
        <Action title={file?'继续编辑':'取消'} disabled={saving} onPress={resume}/>
      </View>
      <ScrollView style={{flexGrow:0,flexShrink:1}} contentContainerStyle={{gap:10,paddingTop:12}}>
        {file ? <>
          <Text selectable style={{fontSize:15,color:c.dim,marginBottom:6}}>{file.name}</Text>
          {option('完成并返回','',finish,true)}
          <Action title={file===pdf?'分享 PDF':'分享 TXT'} primary onPress={()=>share(file)}/>
        </> : <>
          {misaligned && <Text style={{fontSize:15,color:c.warning,marginBottom:5}}>部分文字在裁边范围外，或编辑后无法定位。请调整裁边，或排版后导出 PDF{saved?'，TXT 已保存。':'，也可保存纯文本。'}</Text>}
          <Text style={{fontSize:14,color:c.dim}}>
            {pages.length} 页 · {figures.filter(f=>f.kind==='signature').length} 处原迹 · {automatic?'自动校对，关键字段仅建议':'本份仅建议'}
          </Text>
          {!misaligned && (pdf ? option('分享已保存的 PDF',pdf.name,()=>share(pdf),true)
            : option('可搜索 PDF','原图可见，改字只改变搜索和复制结果',savePdf,true))}
          {option('排版导出','导出 Word 或文字 PDF',layout,misaligned)}
          {!saved && option('纯文本 TXT','只保存文字，不含图片和排版',saveText)}
          {!!protect && pages.map((page,i)=>page?.name && <View key={page.name}>
            {option((pages.length>1?'第 '+(i+1)+' 页 · ':'')+'按保护区重新提取',
              '框选签字或印章，确认后仅重读本页。已导出的副本不变。',()=>protect(i))}
          </View>)}
          {(hasInk || skipped) && <Text style={{fontSize:14,color:c.dim}}>
            {hasInk?'原迹在扫描件中仍可见。请再检查有无漏框的签字或印章。':''}{skipped?'未识别的区域只保留在扫描图片中。':''}
          </Text>}
        </>}
      </ScrollView>
    </View>
  </SafeAreaView>;
}

function ProtectedRead({job,automatic,cancel,accept,error}) {
  const draft=useMemo(()=>[{uri:job.replace.uri,base64:async()=>job.image,crop:job.settings}],[job]);
  const interrupt=useCallback(()=>error('重读已中断，先前的校对仍然保留。'),[error]);
  return <SafeAreaView style={s.root}>
    <Action title="取消重读" onPress={cancel}/>
    <Reader pages={draft} step={0} color={false} automatic={automatic} appendPage={accept}
      setError={error} interrupt={interrupt} hidden={false}/>
  </SafeAreaView>;
}

export default function TextReader({ pages, Editor, replaceProtected, automatic=autoCorrect(), autoLayout, initial, restored, scan, range, save, share, close, name, refresh, color }) {
  const fromFile = initial !== undefined && !scan;
  const c = usePalette();
  const [redo,setRedo]=useState(null);
  const [pendingInk,setPendingInk]=useState(null);
  const [step, setStep] = useState(0);
  const [paused,setPaused] = useState(false);
  const [hidden,setHidden] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [hasSource] = useState(()=>pages?.length===1 && !!recognitionSource(pages[0],true).projection);
  const baseline = useRef(scan?.baseline);
  const [error, setError] = useState('');
  const [text, setText] = useState(initial ?? '');
  const [references, setReferences] = useState(scan?.references || []);
  const [line, setLine] = useState(()=>range && scan ? initial.slice(0,range.start).split('\n').length-1 : 0);
  const [point, setPoint] = useState(null);
  const [undo, setUndo] = useState(null);
  const [reviewing, setReviewing] = useState(false);
  const [vocabulary,setVocabulary] = useState([]);
  function remember(words) {
    const added=[...new Set(words)].filter(w=>!vocabulary.includes(w));
    if (added.length) setVocabulary(old=>[...added,...old]);
    return added;
  }
  function forget(words) {
    if (words?.length) setVocabulary(old=>old.filter(w=>!words.includes(w)));
  }
  function searchWord(word) {
    const repeat=repeatGroup(rows,references,{word,areas,figures});
    if (repeat) setReviewing({repeat,fromWords:true});
    else Alert.alert('「'+word+'」暂未找到可联查处','词语已留在本稿词库。没有可靠原迹或候选冲突的地方，请逐行核对。');
  }
  const input = useRef(null);
  const original = useRef(null);
  const cursor = useRef(0);
  const { width } = useWindowDimensions();
  const [typing, setTyping] = useState(false);
  const [layout, setLayout] = useState(null);
  const lastLayout = useRef(scan?.figures ? {figures:scan.figures} : null);
  const selection = useRef(range);
  useEffect(() => {
    const pos=selection.current;
    if (!layout && pos) input.current?.setSelection(pos.start,pos.end);
  }, [layout]);
  const [skipped, setSkipped] = useState(!!scan?.skipped);
  const [areas,setAreas] = useState(scan?.areas || []);
  const [inspecting,inspect] = useState(false);
  const lastArea = useRef(0);
  const missingPage = useRef(0);
  const [done, setDone] = useState(initial!==undefined);
  const [saved, setSaved] = useState(fromFile && !restored);
  const [pdf,setPdf] = useState(null);
  const [saving, setSaving] = useState(false);
  const [output,setOutput] = useState(null);
  const dismissOutput=useCallback(()=>setOutput(null),[]);
  const [edited, setEdited] = useState(false);
  const [copied, setCopied] = useState(false);
  const [backup] = useState(()=>editBackup(name,'.txt',restored,color,automatic));
  const [backupFailed,setBackupFailed] = useState(false);
  const lastCopy = useRef(null);
  const writeBy = useRef(0);
  useEffect(() => {
    function persist() {
      const figures=lastLayout.current?.figures ?? placedFigures(references);
      return backup.write(text,pages,references,figures.length ? {figures} : undefined);
    }
    if (!edited) {
      writeBy.current=0;
      // Undo on an interrupted scan must also undo the temporary copy.
      const revert=restored && !saved && !pdf && lastCopy.current!==null && lastCopy.current!==text;
      if (!restored) backup.clear();
      setBackupFailed(!!revert && !persist());
      lastCopy.current=null;
      return;
    }
    if (!text.trim()) return;
    let pending = true;
    function flush() {
      if (pending) {
        pending = !persist();
        if (!pending) lastCopy.current=text;
        writeBy.current=0;
        setBackupFailed(pending);
      }
    }
    // Keep saving during continuous typing instead of waiting for a pause.
    writeBy.current ||= Date.now()+450;
    const timer = setTimeout(flush,Math.max(0,writeBy.current-Date.now()));
    const listener = AppState.addEventListener('change',state=>{ if (state!=='active') flush(); });
    return () => { clearTimeout(timer); listener.remove(); };
  },[edited,text,backup,restored,pages,references,saved,pdf]);
  const reading = comparing || (!error && !done);
  const canPause = reading && !comparing && step>0 && !paused;
  const reference = references[line]?.uri ? references[line] : null;
  const rows = useMemo(()=>text.split('\n'),[text]);
  const [byWord,setByWord] = useState(false);
  const [showAll, setShowAll]=useState(false);
  const allMarks=useMemo(()=>pageMarks(rows,references),[rows,references]);
  const [keyMarks,markLabel]=useMemo(()=>{
    // Start with contextual suggestions and sensitive fields. Uncorroborated
    // single-character alternatives remain available under “全部”.
    const hasImportant=allMarks.some(list=>list.some(m=>m.important));
    return [allMarks.map(list=>list.filter(m=>hasImportant ? m.important || m.pageChoices : m.priority)),hasImportant?'重点':'备选'];
  },[allMarks]);
  const totalMarks=allMarks.reduce((sum,list)=>sum+list.length,0);
  const priorityCount=keyMarks.reduce((sum,list)=>sum+list.length,0);
  const marks=showAll || !priorityCount ? allMarks : keyMarks;
  const markCount=marks.reduce((count,list)=>count+list.length,0);
  const proof=done && !typing && markCount>0 && !undo?.cleared;
  const selected=marks[line]?.find(m=>m.p===point);
  useEffect(()=>{
    if (typing && input.current && !input.current.isFocused?.()) {
      input.current.focus();
      const pos=selection.current;
      if (pos) input.current?.setSelection(pos.start,pos.end);
    }
  },[typing]);
  const focus = selected?.p || (point && (reference?.points?.includes(point) || reference?.terms?.includes(point)) ? point : reference?.focus);
  const spot = focus && rows[line]?.startsWith(focus.char,focus.at) ? focus : null;
  const frame=reference && spot && (!proof || spot===point) ? inkFrame(reference, rows[line], spot, selected) : null;
  const canUndo = undo?.line === line;
  const showChoices = canUndo || !!selected || (spot === point && !!spot?.choices?.length);
  const field = selected && !spot?.choices?.length && spot?.reason?.startsWith('核对') ? spot.reason : '';
  const isTerm = showChoices && reference?.terms?.includes(point);
  const termLength = isTerm ? (canUndo ? undo.to : point.char).length : 0;
  const terms = references.flatMap((ref,i) => (ref?.terms || [])
    .filter(p => rows[i]?.startsWith(p.char,p.at) || (isTerm && p===point)).map(p => ({p,i})));
  const termIndex = isTerm ? terms.findIndex(t => t.p === point) : -1;
  const lastTerm = termIndex>=0 && termIndex === terms.length-1;
  const fragment = reference?.fragment && !reference.adjusted && !!rows[line];
  const offerTerms = !typing && !showChoices && !fragment && terms.length > 0;
  const uncertain = references.reduce((n, item) => n + (item?.uncertain ? 1 : 0), 0);
  const figures = lastLayout.current?.figures ?? placedFigures(references);
  const hasInk = figures.some(f=>f.kind==='signature');
  const hint = error || scan?.sourceWarning || (scan?.cacheLost && restored && !edited ? '已恢复正文和排版位置，部分原行预览已清理。' : null) || (restored && !edited && !saved && !pdf ? '已恢复上次校对的文字，请及时保存。' :
    fromFile ? '编辑后可另存一份，原文件会保留。' :
    fragment ? '疑似邻行残字，请核对' :
    spot ? '核对「' + spot.char + '」附近' + (skipped ? ' · 部分未读出' : ' · ' + uncertain + ' 行待核') :
    uncertain ? uncertain + ' 行需核对' + (skipped ? ' · 部分未读出' : ' · 可滑动原图') :
    hasInk ? '已保留原迹，点「排版成页」核对签名和印章。' :
    skipped ? '部分文字未读出，请结合原图核对。' : '点正文可校对，左右滑动查看原行。');

  function followCursor() {
    if (!reference) return;
    const x = Math.max(0, 58 * reference.ratio * cursor.current - (width - 32) / 2);
    original.current?.scrollTo({ x, animated: false });
  }

  function focusLine(index,end=index) {
    selection.current={start:index,end};
    const before = text.slice(0, index);
    const row = before.split('\n').length - 1;
    const pos = index - before.lastIndexOf('\n') - 1;
    const ref = references[row];
    const term = ref?.terms?.find(p => p.at === pos && end === index+p.char.length && rows[row]?.startsWith(p.char,p.at));
    const whole = ref?.fragment && !pos && end-index===rows[row]?.length;
    const choice = whole ? null : term || ref?.points?.find(p => p.at === pos) || ref?.points?.find(p => p.at === pos-1);
    if (undo && !undo.batch && !undo.cleared && !undo.areas && undo.proofRow==null && (row !== undo.line || pos < undo.at || pos > undo.at+undo.to.length)) setUndo(null);
    setPoint(choice ?? null);
    const hint = choice || ref?.focus;
    cursor.current = (choice || hint?.at === pos) ? hint.x : pos / Math.max(1, rows[row]?.length || 0);
    if (line === row) followCursor();
    else setLine(row);
  }

  function nextTerm() {
    // Keep the keyboard closed while comparing word suggestions.
    setUndo(null);
    if (lastTerm) return setPoint(null);
    setByWord(true);
    const {p,i} = terms[termIndex+1];
    setPoint(p);
    cursor.current = p.x;
    if (line === i) followCursor();
    else setLine(i);
  }

  function moveFigures(moveRow) {
    if (!figures.length) return;
    lastLayout.current={...lastLayout.current,figures:figures.map(f=>({
      ...f,row:moveRow(f.row),bound:f.bound==null?undefined:moveRow(f.bound),
      side:f.side&&{...f.side,from:moveRow(f.side.from),to:moveRow(f.side.to)},
    }))};
  }

  function applyTerms(selected) {
    // Work right to left so an insertion cannot displace a pending edit.
    const next = rows.slice(), refs = references.slice();
    const additions=selected.filter(e=>e.p.area);
    const edits=additions.length?selected.filter(e=>!e.p.area):selected;
    for (const {i,p,to} of edits.slice().reverse()) {
      const row = next[i];
      refs[i]=to.length===p.char.length ? {...refs[i],adjusted:true} : adjustReference(refs[i],row,p,to);
      next[i]=row.slice(0,p.at)+to+row.slice(p.at+p.char.length);
    }
    if (additions.length) {
      // Leave the rest of the strip in RegionReview. Its proof identity
      // prevents a second lookup from inserting a duplicate after reopen.
      const before=lastLayout.current;
      const slot=e=>e.i+(e.p.area.after?1:0);
      additions.sort((a,b)=>slot(a)-slot(b) || b.p.area.proof.sourceRow-a.p.area.proof.sourceRow);
      for (const e of additions.slice().reverse()) {
        const {area,range}=e.p;
        const [l,t,r,b]=area.box;
        const box=[l+(r-l)*range[0],t,l+(r-l)*range[1],b];
        const ref={...area.proof,page:area.page,adjusted:true,pending:true,boxes:[box],terms:[],points:[]};
        next.splice(slot(e),0,e.to);
        refs.splice(slot(e),0,ref);
      }
      moveFigures(i=>i+additions.filter(e=>slot(e)<=i).length);
      setUndo({areas,skipped,layout:before,filled:true,added:additions.length,learned:remember(learnedTerms(rows,references,edits)),
        text,references,saved,edited,pdf,previousLine:line,x:cursor.current});
      lastArea.current=areas.indexOf(additions[0].p.area);
      setReferences(refs);setText(next.join('\n'));
      setSaved(false);setEdited(true);setPdf(null);setCopied(false);
      cursor.current=additions[0].p.x;setLine(slot(additions[0]));
      setPoint(null);setReviewing(false);
      return;
    }
    // Group the confirmed words by source line so the user can verify the
    // result without finding each occurrence again in a long text field.
    const changed = new Map();
    for (const {i,p,to} of selected) {
      if (!changed.has(i)) changed.set(i,{i,row:rows[i],words:[]});
      changed.get(i).words.push({p,to});
    }
    const learned=remember(learnedTerms(rows,references,selected));
    setUndo({batch:selected.length,learned,changed:[...changed.values()],text,references,saved,edited,pdf,previousLine:line,x:cursor.current});
    setReferences(refs);
    setText(next.join('\n'));
    setSaved(false);setEdited(true);setPdf(null);setCopied(false);
    cursor.current = selected[0].p.x;
    setLine(selected[0].i);
    setPoint(null);setReviewing(false);
  }

  function undoEdit() {
    forget(undo.learned);
    if (undo.cleared || undo.areas) lastLayout.current=undo.layout;
    if (undo.previousLine!==undefined) {
      cursor.current=undo.x;
      setLine(undo.previousLine);
      if (line===undo.previousLine) followCursor();
    }
    if (undo.areas) {setAreas(undo.areas);setSkipped(undo.skipped)}
    setText(undo.text);setReferences(undo.references);setSaved(undo.saved);
    setEdited(undo.edited);setPdf(undo.pdf);setCopied(false);setPoint(null);setUndo(null);
  }

  function resolveArea(index,row,value,cell) {
    const area=areas[index],layout=lastLayout.current;
    if (value!==undefined) {
      const next=rows.slice();
      if (typeof area.fragment==='string' && area.fragment.trim()) {
        // An overlapping strip belongs on its own line. Keep the original
        // row and its proof intact, even when the two texts are identical.
        if (area.after) row++;
        next.splice(row,0,value);
        const ref=area.proof ? {...area.proof,page:area.page,adjusted:true,terms:[],points:[]} : null;
        edit(next.join('\n'),{row,ref});
      } else {
        next[row]=value;
        edit(next.join('\n'));
      }
      if (cell>=0) {
        // Keep searchable PDF cells on the original ink, including the new box.
        const boxes=references[row].boxes.slice(), stops=references[row].stops?.slice();
        boxes.splice(cell,0,areas[index].box);
        stops?.splice(cell,0,null);
        setReferences(old=>old.map((ref,i)=>i===row?{...ref,boxes,stops}:ref));
      }
      setLine(row);
    }
    if (area.rescue) {
      setReferences(old=>old.map(ref=>ref?.pending && ref.page===area.page && ref.sourceRow===area.proof.sourceRow
        ? {...ref,pending:false,boxes:value===undefined?ref.boxes:[area.box]} : ref));
    }
    // Acknowledging a drawing changes the review queue only, never the scan.
    setUndo({areas,skipped,layout,filled:value!==undefined,text,references,saved,edited,pdf,previousLine:line,x:cursor.current});
    setAreas(areas.filter((_,i)=>i!==index));
    if (areas.length===1 && !missingPage.current) setSkipped(false);
    lastArea.current=index;
    setPoint(null);
    inspect(false);
  }

  function changeProofRow(i,value) {
    const next=rows.slice();
    next[i]=value;
    edit(next.join('\n'));
    setUndo({proofRow:i,text,references,saved,edited,pdf,previousLine:line,x:cursor.current});
    cursor.current=0;
    setLine(i);
  }

  function selectOriginal(row, offset, length=0) {
    const start = rows.slice(0,row).reduce((n,s) => n+s.length+1,offset);
    setUndo(null);
    focusLine(start,start+length);
    if (!input.current) setTyping(true);
    else {
      input.current.focus();
      input.current.setSelection(start,start+length);
    }
  }

  function chooseMark(i,p) {
    setByWord(false);
    if (p===point && line===i && !canUndo) return setPoint(null);
    setUndo(null);
    setPoint(p);
    const start=rows.slice(0,i).reduce((n,row)=>n+row.length+1,p.at);
    selection.current={start,end:start+p.char.length};
    cursor.current=p.x;
    if (i===line) followCursor();
    else setLine(i);
  }

  function keepOriginal() {
    // The word, focus and individual glyph can refer to the same ink.
    const ref = references[line];
    const outside = p => p.reason==='初读' || p.at>=selected.end || p.at+p.char.length<=selected.start;
    const focus = ref.focus && outside(ref.focus) ? ref.focus : null;
    const points = ref.points?.filter(outside);
    const terms = ref.terms?.filter(outside);
    const uncertain = !!(focus || terms?.length || points?.some(p=>p.reason!=='初读'));
    setUndo({kept:true,line,at:selected.start,to:rows[line].slice(selected.start,selected.end),references,text,saved,edited,pdf});
    setReferences(references.map((r,i)=>i===line ? {...r,focus,points,terms,uncertain} : r));
    setPoint(null);
  }

  function nextUncertain() {
    if (proof) {
      const at=canUndo ? undo.at : selected?.start ?? -1;
      for (let delta=0;delta<=rows.length;delta++) {
        const i=(line+delta)%rows.length;
        const next=marks[i].find(m=>delta || m.start>at);
        if (next) return chooseMark(i,next.p);
      }
      return;
    }
    const next = !fragment && reference?.points?.find(p => p.reason!=='初读' && p.at > (canUndo ? undo.at : point?.at ?? -1) && rows[line].startsWith(p.char,p.at));
    let target = next ? line : references.findIndex((r, i) => i > line && r?.uncertain);
    if (target === -1) target = references.findIndex(r => r?.uncertain);
    if (target<0) return;
    if(references[target].fragment&&!references[target].adjusted)return selectOriginal(target,0,rows[target].length);
    const hint = next || references[target].points?.find(p=>p.reason!=='初读') || references[target].focus;
    const offset = hint && rows[target].startsWith(hint.char,hint.at) ? hint.at : 0;
    selectOriginal(target,offset);
  }

  const appendPage = useCallback(result => {
    const {data,refs=[],omitted,areas,standalone,metric,inkReview}=result;
    if (metric) requestAnimationFrame(()=>{
      const now=Date.now();
      recordTime({...metric,total:now-metric.start,render:now-metric.end});
    });
    // Do not publish, cache or open a layout before the choice is made.
    if(inkReview){setPendingInk({...result,metric:null});return}
    const artOnly = !!standalone?.length;
    if (areas?.length) setAreas(old=>old.filter(area=>area.page!==step).concat(areas.map(area=>({...area,page:step}))));
    if (!data && !artOnly && pages.length === 1) return setError('未识别到可靠文字。请检查文字方向，或手动框选要识别的区域。');
    const originals=data.split('\n');
    const prefix = pages.length > 1 ? '第 ' + (step+1) + ' 页\n' : '';
    if (pages.length === 1 && refs[0]?.focus) cursor.current = refs[0].focus.x;
    if (!data && !artOnly) missingPage.current ||= step+1;
    if (omitted || (!data && !artOnly)) setSkipped(true);
    // Rebuild the page labels and positions in the draft's current order.
    setReferences(old => [
      ...old, ...(step ? [null] : []), ...(prefix ? [null] : []),
      ...(refs.length ? refs.map((ref,sourceRow) => ({ ...ref, page:step, sourceRow,initial:originals[sourceRow] })) :
        [artOnly ? {figures:standalone,page:step} : null]),
    ]);
    setText(old => [old, prefix + (data || (artOnly ? '' : '未识别到文字'))].filter(Boolean).join('\n\n'));
    if (pages.length===1) baseline.current=data.split('\n');
    if (step+1 === pages.length) {
      setDone(true);
      if ((autoLayout || (artOnly && pages.length===1)) && !missingPage.current) setLayout({});
      if (missingPage.current) Alert.alert('第 '+missingPage.current+' 页未读出文字','请先检查标有「未识别到文字」的页面。其他页的识别结果已经保留。');
    } else setStep(step+1);
  }, [pages,step,autoLayout]);

  const comparePage = useCallback(result=>{
    setComparing(false);
    if (!result.data) return Alert.alert('另一版未读到可靠文字','已保留当前正文。');
    const changes=differences(text.split('\n'),references,baseline.current,result);
    if (!changes.length) return Alert.alert('没有可对照的汉字差异','只比较未改过、能对齐的中文行。数字和分栏请对照原图。');
    setReviewing(changes);
  },[references,text]);

  const compareError = useCallback(message=>{
    setComparing(false);
    Alert.alert('对照未完成',message+' 当前正文已保留。');
  },[]);

  function edit(value,insertion) {
    // Keep the last nonempty draft if Select All + Delete was accidental.
    if (value.trim()) setUndo(null);
    else if (text.trim()) setUndo({cleared:true,text,references,saved,edited,pdf,layout:lastLayout.current});
    setPoint(null);
    // A split or merged line has no single source. Keep the unaffected rows aligned.
    const before = text.split('\n'), after = value.split('\n');
    if (before.length !== after.length) {
      let start = insertion?.row ?? 0, end = insertion ? before.length-start : 0;
      if (!insertion) {
        const shorter = Math.min(before.length, after.length);
        while (start < shorter && before[start] === after[start]) start++;
        while (end < shorter - start && before.at(-1 - end) === after.at(-1 - end)) end++;
      }
      // The line can lose its proof strip on a split, but keep its drawing.
      moveFigures(i=>i>=before.length-end?i+after.length-before.length:
        Math.min(i,Math.max(0,after.length-end-1)));
      setReferences(old => [
        ...old.slice(0, start), ...(insertion ? [insertion.ref] : Array(after.length - start - end).fill(null)),
        ...old.slice(before.length - end),
      ]);
    } else if (before.some((row,i) => row !== after[i])) {
      setReferences(old => old.map((ref,i) => editReference(ref,before[i],after[i])));
    }
    setText(value);
    setPdf(null);
    setEdited(true);
    setSaved(false);
    setCopied(false);
  }

  function correct(replacement) {
    const old = canUndo ? undo.to : spot?.char;
    const at = canUndo ? undo.at : spot?.at;
    if (saving || !old || !rows[line]?.startsWith(old,at)) return;
    if (!canUndo && spot.choices?.[0]===replacement && isTerm) {
      const repeat=repeatGroup(rows,references,{p:spot,i:line});
      if (repeat) return setReviewing({repeat});
    }
    const start = rows.slice(0,line).reduce((n,row) => n + row.length + 1,at);
    const value = text.slice(0,start) + replacement + text.slice(start+old.length);
    const ref=canUndo ? undo.reference : replacement.length===old.length
      ? {...reference,adjusted:true} : adjustReference(reference,rows[line],spot,replacement);
    setReferences(prev => prev.map((r,i)=>i===line ? ref : r));
    setText(value);
    if (canUndo) forget(undo.learned);
    const learned=!canUndo && isTerm ? remember(learnedTerms(rows,references,[{i:line,p:spot,to:replacement}])) : [];
    setUndo(canUndo ? null : {line,at,to:replacement,from:old,saved,edited,pdf,reference,learned});
    setPdf(canUndo ? undo.pdf : null);
    setEdited(canUndo ? undo.edited : true);
    setSaved(canUndo ? undo.saved : false);
    setCopied(false);
    selection.current={start,end:start+replacement.length};
    if (!isTerm) input.current?.setSelection(start,start+replacement.length);
  }

  function exit() {
    if (comparing) {setHidden(false);return setComparing(false)}
    if (canPause) return setPaused(true);
    if (saving) return;
    if (!edited) return close();
    Alert.alert('还有未保存的修改', '存为新的 TXT 文件后，可在「最近文档」里打开。', [
      { text: '继续编辑', style: 'cancel' },
      ...(text.trim() ? [{ text: '保存并返回', onPress: () => storeText(true) }] : []),
      { text: '放弃修改', style: 'destructive', onPress: () => { backup.clear(); close(); } },
    ]);
  }

  async function storeText(leave) {
    if (saving || saved || !text.trim()) return;
    setSaving(true);
    try {
      const file=await save(text);
      backup.clear();
      setUndo(null);
      setSaved(true);
      setEdited(false);
      if (leave) close();
      else setOutput({file});
    } catch { Alert.alert('未能保存文字', '请检查可用空间，或先复制文字。'); }
    finally { setSaving(false); }
  }

  async function copy() {
    try { await Clipboard.setStringAsync(text); setCopied(true); }
    catch { Alert.alert('未能复制，请长按正文选择文字。'); }
  }

  async function storePdf() {
    if (saving || pdf) return;
    setSaving(true);
    try {
      const file = await save(text,references);
      backup.clear();
      setPdf(file);
      setUndo(null);
      setEdited(false);
      setOutput({file});
    } catch (reason) {
      if (reason.message==='Protected overlap') {
        Alert.alert('文字与保护区重叠','请按保护区重新提取后再保存。未生成 PDF。');
      } else if (/^缺少第|^保护框/.test(reason.message)) {
        Alert.alert('无法保存 PDF',reason.message);
      } else if (reason.message === 'Missing text position') {
        setOutput({misaligned:true});
      } else Alert.alert('未能保存 PDF', '请检查可用空间。校对内容仍在这里。');
    } finally { setSaving(false); }
  }

  const canExport = !fromFile && done && references.some(ref=>ref?.boxes?.length);
  async function protectPage(index) {
    if(saving)return;
    setSaving(true);
    setOutput(null);
    try{
      const old=pages[index];
      if(!old?.name)throw Error();
      const job=await reopen(old);
      const previous={...job.previous};
      if(pendingInk){
        const {projection}=recognitionSource(old,color);
        let boxes=pendingInk.inkReview.boxes;
        if(projection){
          const [w,h]=projection.sourceSize;
          const full={topLeft:{x:0,y:0},topRight:{x:w,y:0},bottomRight:{x:w,y:h},bottomLeft:{x:0,y:h}};
          try{boxes=remapProtection(boxes,full,previous.corners,0)}
          catch{
            boxes=[];
            Alert.alert('建议范围超出裁边','请检查纸边，再手动框选需要保留的完整笔迹。');
          }
        }
        previous.suggestions=boxes;
      }
      setRedo({...job,previous,protect:true,index});
    }catch{Alert.alert('缺少原稿','第 '+(index+1)+' 页无法打开。请返回草稿检查原片。')}
    finally{setSaving(false)}
  }
  function cancelRead(){setRedo(null)}
  function failedRead(reason){
    setRedo(null);
    Alert.alert('未更改本页',reason);
  }
  function confirmRead(result){
    try{
      const {index,settings,previous,replace}=redo;
      if (!result.data && !result.standalone?.length)throw Error('未读到文字或原迹。');
      const count=[...(result.standalone||[]),...(result.refs||[]).flatMap(r=>r.figures||[])].filter(f=>f.manual&&f.uri).length;
      if(count!==settings.protectedBoxes.length)throw Error('未能完整保留保护框。');
      if(pendingInk){
        setRedo({...redo,changes:{old:pendingInk.data,next:result.data},result});
        return;
      }
      const aligned=previous?.rotation===settings.rotation &&
        JSON.stringify(previous?.corners)===JSON.stringify(settings.corners) && !recognitionSource(replace,color).projection;
      const changes=mergeRead(rows,references,index,result,settings.protectedBoxes,aligned);
      setRedo({...redo,changes,result});
    }catch(e){failedRead(e.message)}
  }
  async function applyRead(){
    if(saving)return;
    setSaving(true);
    const {index,changes,result}=redo;
    try{
      if(pendingInk){
        const replacement=await replaceProtected(redo.replace,redo.scan,redo.image,redo.settings);
        const confirmed={...result,inkReview:null};
        setRedo(null);setPendingInk(null);
        appendPage(confirmed);
        await rememberRecognition(replacement,confirmed,color,automatic);
        return;
      }
      const delta=changes.refs.length-references.length;
      const move=i=>i>=changes.end?i+delta:i;
      const others=figures.filter(f=>f.page!==index).map(f=>({...f,row:move(f.row),
        bound:f.bound==null?undefined:move(f.bound),side:f.side&&{...f.side,from:move(f.side.from),to:move(f.side.to)}}));
      const placement={figures:[...others,...placedFigures(changes.refs).filter(f=>f.page===index)]};
      const replacement=await replaceProtected(redo.replace,redo.scan,redo.image,redo.settings,
        file=>backup.write(changes.text,pages.map((p,i)=>i===index?file:p),changes.refs,placement));
      lastLayout.current=placement;
      lastCopy.current=changes.text;
      if(pages.length===1)baseline.current=result.data.split('\n');
      setText(changes.text);setReferences(changes.refs);
      setAreas(old=>old.filter(a=>a.page!==index).concat((result.areas||[]).map(a=>({...a,page:index}))));
      setSaved(false);setEdited(true);setCopied(false);setPdf(null);setPoint(null);setUndo(null);
      setLine(changes.start);setRedo(null);setSkipped(!!result.omitted || areas.some(a=>a.page!==index));
      await rememberRecognition(replacement,result,color,automatic);
    }catch{Alert.alert('未能更新保护区','请检查存储空间及所属草稿。')}
    finally{setSaving(false)}
  }
  function chooseFormat() {
    if (!canExport) return storeText(false);
    if (saved && pdf) return share(pdf);
    setOutput({});
  }

  function openLayout() {
    const last=lastLayout.current;
    setTyping(false);
    setLayout({title:last?.title,mode:last?.mode,layoutMode:last?.layoutMode,size:last?.size,numbers:last?.numbers,figures:last?.figures,
      saved:last?.text===text,anchor:selection.current});
  }

  function scanSaved() {
    // Don't offer an older TXT recovery if the app exits in the layout editor.
    backup.clear();lastCopy.current=null;
    setEdited(false);setUndo(null);setPoint(null);
  }

  function returnToText(result,position) {
    if (result) {
      const {doc,scanRows}=result;
      lastLayout.current=doc;
      if (doc.text!==text) {
        // Rows inserted in the editor have no matching photograph. Move the
        // remaining hints using their original row number, not their new one.
        const confirmed=[];
        setReferences(doc.text.split('\n').map((row,i)=>{
          const source=scanRows?.[i];
          if (Number.isInteger(source) && rows[source]?.length===row.length && rows[source]!==row)
            for (const p of references[source]?.terms||[]) {
              const to=p.choices?.[0];
              if (to && row.startsWith(to,p.at)) confirmed.push({i:source,p,to});
            }
          const key=scanRows?.[i];
          return Number.isInteger(key) && references[key] ? editReference(references[key],rows[key],row) : null;
        }));
        remember(learnedTerms(rows,references,confirmed));
        setText(doc.text);
        setPdf(null);setSaved(false);setCopied(false);
      }
    }
    const value=result?.doc.text ?? text;
    if (position && position.start>=0 && position.end<=value.length && position.start<=position.end) {
      selection.current=position;
      const before=value.slice(0,position.start);
      setLine(before.split('\n').length-1);
      const start=before.lastIndexOf('\n')+1;
      cursor.current=(position.start-start)/Math.max(1,value.slice(start).split('\n',1)[0].length);
    }
    setLayout(null);
  }

  if(redo?.changes)return <SafeAreaView style={[s.root,{backgroundColor:c.paper}]}>
    <Text style={[s.title,{color:c.ink}]}>确认第 {redo.index+1} 页保护范围</Text>
    <Text style={{padding:12,color:c.dim}}>{pendingInk?'请对照初读，确认框外正文没有缺失。':'保留了 '+redo.changes.kept+' 处可对齐的手改。请核对未对齐的行。'}确认后更新本页，已导出文件不变。</Text>
    {[pendingInk?'初读':'原校对','保护后'].map((label,i)=><View key={label} style={{flex:1,padding:10,backgroundColor:c.surface,borderRadius:16,marginVertical:5}}>
      <Text style={{fontWeight:'700',color:c.blue}}>{label}</Text>
      <ScrollView><Text selectable style={{fontSize:16,lineHeight:25,color:c.ink}}>{i?redo.changes.next||'仅保留原迹':redo.changes.old}</Text></ScrollView>
    </View>)}
    <View style={s.footer}>
      <Action disabled={saving} title={pendingInk?'返回核对':'保留旧稿'} onPress={cancelRead}/>
      <Action disabled={saving} primary title="确认替换本页" onPress={applyRead}/>
    </View>
  </SafeAreaView>;
  if(redo?.settings)return <ProtectedRead job={redo} automatic={automatic} cancel={cancelRead} accept={confirmRead} error={failedRead}/>;
  if(redo)return <Editor job={redo} cancel={cancelRead} save={async (scan,settings)=>{
    if(!settings?.protectedBoxes?.length)return Alert.alert('请先框选要保留的签名或印章');
    setRedo({...redo,settings,scan});
  }}/>;

  if(pendingInk){
    const {boxes,uri}=pendingInk.inkReview;
    const draft=!!(pages[step]?.name && Editor && replaceProtected);
    const keepText=async()=>{
      if(saving)return;
      setSaving(true);
      const first={...pendingInk,inkReview:null};
      await rememberRecognition(pages[step],first,color,automatic);
      setSaving(false);setPendingInk(null);
      appendPage(first);
    };
    return <SafeAreaView style={[s.root,{backgroundColor:c.paper,gap:12}]} onAccessibilityEscape={saving?undefined:close}>
      <View style={s.bar}>
        <Action title="取消提取" disabled={saving} onPress={close}/>
        <Text accessibilityRole="header" numberOfLines={1} adjustsFontSizeToFit style={[s.title,{color:c.ink,flexShrink:1}]}>第 {step+1} 页 · 核对原迹</Text>
        <Action title={hidden?'查看':'隐藏'} onPress={()=>setHidden(!hidden)}/>
      </View>
      <View style={{flex:1,borderRadius:18,overflow:'hidden',backgroundColor:c.surface,justifyContent:'center'}}>
        {hidden?<Text style={{color:c.dim,textAlign:'center'}}>预览已隐藏</Text>:
          <Image source={{uri}} style={{width:'100%',height:'100%'}} resizeMode="contain" accessibilityLabel={'本页有 '+boxes.length+' 处可能的签字或印章'}/>}
      </View>
      <View style={[s.guide,{backgroundColor:c.tint,padding:14,gap:5}]}>
        <Text accessibilityLiveRegion="polite" style={{fontSize:17,fontWeight:'700',color:c.ink}}>有 {boxes.length} 处可能是签字或印章</Text>
        <Text style={{fontSize:14,lineHeight:21,color:c.dim}}>本页已初读，框内内容可能被识别为文字。{draft?'确认范围后会遮住笔迹重新提取，扫描件仍保留原迹。':'要保护签名，请取消提取，将这份 PDF 转为草稿后框选。'}</Text>
      </View>
      {draft&&<Action primary title={hidden?'查看建议范围':'检查并调整保护框'} disabled={saving} onPress={()=>hidden?setHidden(false):protectPage(step)}/>}
      <Action title="不保护这些区域，保留初读文字" disabled={saving || hidden} onPress={keepText}/>
    </SafeAreaView>;
  }
  // Never reveal a hidden page automatically when OCR finishes or fails.
  if (hidden && !reading) return <SafeAreaView style={[s.root,{backgroundColor:c.paper,justifyContent:'center',alignItems:'center',gap:10}]}>
    <Text accessibilityLiveRegion="polite" style={[s.title,{color:c.ink}]}>{error?'识别未完成':'识别完成'}</Text>
    <Text style={{color:c.dim,fontSize:15}}>预览已隐藏，准备好后再查看</Text>
    <View style={{width:'100%',maxWidth:320,height:94}}>
      <ScanCard title={error?'查看详情':layout?'查看排版':'查看结果'} imageSize={92} caption={error?'检查未完成的页面':undefined}
        image={require('./assets/proof-cat.png')} onPress={()=>setHidden(false)}/>
    </View>
  </SafeAreaView>;
  if (layout) return <Typesetter text={text} manuscript={layout} skipped={skipped} areas={areas} references={!fromFile ? references : undefined}
    pages={pages} color={color} name={name} refresh={refresh} close={text.trim()?returnToText:()=>close()}
    WordReview={WordReview} priority={keyMarks}
    onScanSaved={!fromFile && done ? scanSaved : undefined} />;
  if (reviewing==='words') return <DraftWords words={vocabulary} remember={remember} search={searchWord}
    remove={word=>word?forget([word]):setVocabulary([])} close={()=>setReviewing(false)}/>;
  if (reviewing==='lines') return <LineReview rows={rows} references={references} marks={allMarks} line={line}
    multi={pages.length>1} apply={changeProofRow} close={()=>setReviewing(false)} undo={undo} revert={undoEdit}/>;
  const paired=Array.isArray(reviewing), showInitial=reviewing==='initial';
  const originals = references.flatMap((ref,i) => (ref?.points || [])
    .filter(p=>p.reason==='初读' && rows[i]?.startsWith(p.char,p.at)).map(p=>({p,i})));
  if (reviewing) return <WordReview repeat={reviewing.repeat} areas={areas} figures={figures} rows={rows} references={references} multi={pages.length>1} paired={paired} initial={showInitial} color={color}
    terms={paired?reviewing:showInitial?originals:terms.filter(({p,i})=>rows[i].startsWith(p.char,p.at))}
    close={()=>setReviewing(reviewing.fromWords?'words':false)} apply={applyTerms}/>;
  const picking=proof && showChoices && !canUndo && !(isTerm && byWord);
  const match=picking && selected?.pageMatch;
  const compareInk=match && reference?.ratio>0 && (Number.isFinite(point.x) || canLocateInk(reference,rows[line]))
    && canLocateInk(references[match.line],rows[match.line]);
  const support=match && (match.caption?'图内题字 · 第 ':'同页第 ')+((references[match.line].sourceRow??match.line)+1)+' 行也有「'+match.word+'」';
  const choices = showChoices && <View style={s.choices}>
    {!picking && <Text style={{color:c.dim,fontSize:15,flexShrink:1}} numberOfLines={1}>
      {canUndo ? undo.kept ? '已保留「'+undo.to+'」' : '「' + characterLabel(undo.from) + '」改为「' + characterLabel(undo.to) + '」' :
        '「' + characterLabel(spot.char) + '」' + (spot.reason==='初读'?'的初读':width < 360 ? '→' : '改为')}
    </Text>}
    {picking && selected && <Pressable accessibilityRole="button" accessibilityLabel={field?'确认原读数':'保留原字'} onPress={keepOriginal}
      style={[s.choice,{width:field?94:76,backgroundColor:c.primary}]}>
      <Text style={{color:c.onPrimary,fontSize:14,fontWeight:'600'}}>{field?'确认无误':'保留原字'}</Text>
    </Pressable>}
    {picking && !!field && <Text style={{flex:1,fontSize:14,lineHeight:20,color:c.ink,marginLeft:5}}>{field==='核对编号'?'注意 0 和 O、1 和 I 或 l':'请核对数字后的元、万、亿'}</Text>}
    {canUndo ? <Pressable accessibilityRole="button" onPress={undo.kept ? undoEdit : () => correct(undo.from)} style={s.choice}>
      <Text style={{color:c.blue,fontSize:15,fontWeight:'600'}}>撤销</Text>
    </Pressable> : (!showAll && selected?.pageChoices || spot.choices)?.map(ch => {
      const label = spot.choices.length === 1 ? characterLabel(ch) : ch;
      const suggested = match?.char===ch;
      return <Pressable key={ch} accessibilityRole="button"
        accessibilityLabel={'将' + characterLabel(spot.char) + '改为' + characterLabel(ch)} onPress={() => correct(ch)}
        accessibilityHint={suggested?support:undefined}
        style={[s.choice,picking ? {backgroundColor:c.surface,flex:1,flexDirection:'row',gap:3} : {backgroundColor:c.tint,width:isTerm?72:label===ch?44:78}]}>
        <Text numberOfLines={1} adjustsFontSizeToFit style={{color:c.blue,fontSize:picking && spot.choices.length===1 ? 16 : 18,fontWeight:'600'}}>
          {picking && spot.choices.length===1 ? (suggested?match.caption?'图内题字':'同页建议':isTerm?'改为':'备选')+'「'+label+'」' : label}
        </Text>
        {suggested && spot.choices.length>1 && <Text maxFontSizeMultiplier={1.1}
          style={[s.pageBadge,{color:c.blue,backgroundColor:c.tint}]}>同页</Text>}
      </Pressable>;
    })}
  </View>;
  const canCompare = hasSource && done && !typing && !comparing && references.some((r,i)=>
    r?.uri && r.boxes?.length===1 && r.stops?.[0] && /[\u3400-\u9fff]{4}/.test(rows[i]));
  const canCheck=areas.length>0 && !typing && !showChoices && !fragment && !saving;
  const lineReview=done && !typing && !showChoices && !saving && !undo?.cleared && references.some(r=>r?.uri);
  const reviewTools=!typing && !fragment && !showChoices && !error && (offerTerms || originals.length>0 || canCompare);
  // Keep this target mounted if a keyboard blur arrives before press-up.
  const quickSave=edited && !reading && !!text.trim();
  const saveLabel=saving ? '保存中' : canExport
    ? saved ? pdf ? '分享 PDF' : '保存 PDF' : '保存文件'
    : saved ? '已保存' : fromFile && !restored ? '另存一份' : '存为文本';
  return (
    <SafeAreaView style={[s.root,{backgroundColor:c.paper}]} onAccessibilityEscape={reading?exit:undefined}>
      <StatusBar style={c.dark ? 'light':'dark'} />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }} aria-hidden={inspecting || !!output} pointerEvents={saving?"none":"auto"}>
        <View style={s.bar}>
          <Pressable accessibilityRole="button" style={[s.back,reading&&{minWidth:68}]}
            accessibilityHint={canPause?'保留已完成的页面，继续时从本页重新识别':undefined}
            onPress={exit}>
            <Text style={[s.link,{color:c.blue}]}>{canPause?'暂停':reading?paused?'退出':'取消':'返回'}</Text>
          </Pressable>
          {quickSave ? <Pressable accessibilityRole="button" accessibilityLabel="保存为新 TXT 并返回"
            onPress={()=>storeText(true)} style={[s.quickSave,{backgroundColor:c.tint}]}>
            <Text numberOfLines={1} adjustsFontSizeToFit style={{color:c.blue,fontWeight:'600',fontSize:15}}>存为 TXT 并返回</Text>
          </Pressable> : <Text numberOfLines={1} style={[s.title,{color:c.ink,flexShrink:1}]}>
            {reading && paused ? '已暂停' : comparing ? color?'复核裁边':'复核整图' : fromFile ? '文本' : autoLayout&&reading?'识别并排版':color===true?'原图提取':'提取文字'}
          </Text>}
          <View style={{minWidth:48,alignItems:'flex-end'}}>
          {reading && <Pressable key="privacy" accessibilityRole="button" style={[s.next,{minWidth:68}]}
            accessibilityHint={hidden?'显示原稿和文字':'隐藏原稿和文字，识别完成后手动查看'}
            onPress={()=>setHidden(!hidden)}>
            <Text style={[s.link,{color:c.blue}]}>{hidden?'显示预览':'隐藏预览'}</Text>
          </Pressable>}
          {/* A blur can fire between press-in and release. Don't reuse the Done target for Share. */}
          {typing && <Pressable key="finish" accessibilityRole="button" style={s.next} onPress={()=>input.current?.blur()}>
            <Text style={[s.link,{color:c.blue}]}>完成</Text>
          </Pressable>}
          {!typing && !reading && <Pressable key="share" accessibilityRole="button" style={s.next} disabled={!text.trim()}
            onPress={()=>Share.share({message:text}).catch(()=>Alert.alert('未能打开分享面板'))}>
            <Text style={[s.link,{color:c.blue}, !text.trim() && s.dim]}>分享</Text>
          </Pressable>}
          </View>
        </View>
        {reading && paused ? <>
          <View style={[s.guide,{backgroundColor:c.tint,padding:14,gap:6}]}>
            <Text style={{color:c.ink,fontWeight:'600',fontSize:17}}>已处理 {step} / {pages.length} 页</Text>
            <Text style={{color:c.dim,lineHeight:21,fontSize:14}}>{step?'已保留前 '+step+' 页结果。':'识别已暂停。'}继续时会从第 {step+1} 页重新识别。</Text>
          </View>
          {hidden ? <View style={{flex:1,justifyContent:'center',alignItems:'center'}}>
            <Text style={{fontSize:15,color:c.dim}}>已隐藏文字预览</Text>
          </View> : <ScrollView style={{flex:1,backgroundColor:c.surface,borderRadius:18}} contentContainerStyle={{padding:15}}>
            <Text selectable style={{fontSize:17,lineHeight:27,color:c.ink}}>{text}</Text>
          </ScrollView>}
          <View style={s.footer}>
            <Action disabled={!text} filled title={copied?'已复制':'复制文字'} label={'复制前 '+step+' 页文字'} onPress={copy} style={{flex:1,alignSelf:'flex-end'}}/>
            <View style={{flex:1.6}}>
              <ScanCard title="继续识别" caption={'从第 '+(step+1)+' 页开始'} imageSize={72} image={require('./assets/reading.png')}
                onPress={()=>{setCopied(false);setPaused(false)}}/>
            </View>
          </View>
        </> : reading ? <Reader automatic={automatic} interrupt={setPaused} pages={pages} step={step} hidden={hidden} color={comparing ? !color : color}
          appendPage={comparing ? comparePage : appendPage} setError={comparing ? compareError : setError} /> : <>
          {undo?.areas || undo?.proofRow!=null ? <View style={[s.panel,s.review,{backgroundColor:c.tint}]}>
            <Text accessibilityLiveRegion="polite" style={{flex:1,color:c.ink,fontSize:15}}>{undo.added?'已补 '+undo.added+' 处，整行待核':undo.proofRow!=null?'已修改正文':undo.filled?'已补写正文':'原文未改'}</Text>
            <Action title="撤销" onPress={undoEdit}/>
            <Action title={undo.added?'核对整行':undo.areas && areas.length?'待查 '+areas.length+' 处':'完成'} style={{paddingHorizontal:14,backgroundColor:c.surface}}
              onPress={()=>{setUndo(null);if (undo.areas && areas.length) inspect(true)}}/>
          </View> : undo?.cleared ? <View style={[s.review,{marginBottom:8}]}>
            <Text style={{flex:1,color:c.dim}}>正文已清空</Text>
            <Action title="撤销清空" filled style={{paddingHorizontal:13}} onPress={undoEdit}/>
          </View> : undo?.batch ? <>
          <View style={s.review}>
            <Text style={{flex:1,color:c.ink,fontSize:15}}>已修改 {undo.batch} 处{undo.changed.length>1?' · '+undo.changed.length+' 行':''}</Text>
            <Pressable accessibilityRole="button" style={s.next} onPress={undoEdit}>
              <Text style={[s.link,{color:c.blue}]}>撤销</Text>
            </Pressable>
            <Pressable accessibilityRole="button" style={s.next} onPress={()=>setUndo(null)}>
              <Text style={[s.link,{color:c.blue}]}>完成</Text>
            </Pressable>
          </View>
          {!typing && <FlatList data={undo.changed} keyExtractor={item=>String(item.i)}
            style={{maxHeight:106,flexGrow:0,backgroundColor:c.tint,borderRadius:12,marginBottom:8}}
            accessibilityLabel="已修改的原文行" renderItem={({item:{i,row,words}})=>{
              const ref = references[i];
              const location = (pages.length>1?'第 '+(ref.page+1)+' 页 ':'')+'第 '+(ref.sourceRow+1)+' 行';
              let from=0;
              return <Text style={{paddingVertical:9,paddingHorizontal:12,fontSize:15,lineHeight:22,color:c.ink}}>
                <Text style={{fontSize:13,color:c.dim}}>{location}　</Text>
                {words.map(({p,to})=>{
                  const before = row.slice(from,p.at);
                  from = p.at+p.char.length;
                  return <Text key={p.at}>{before}<Text style={{color:c.blue,fontWeight:'600'}}>{to}</Text></Text>;
                })}{row.slice(from)}
              </Text>;
            }}/>}
          </> : <View style={!typing && (!showChoices || picking) && [s.panel,{backgroundColor:c.tint}]}>
          {picking && <View style={[s.review,{gap:width<375 ? 3 : 10}]}>
            <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={.8} style={{color:c.ink,fontSize:width<375?14:15,fontWeight:'600',flex:1}}>{field||'核对「'+spot.char+'」'}</Text>
            <Pressable accessibilityRole="button" style={s.next} accessibilityLabel={'手动修改「'+point.char+'」'}
              onPress={()=>selectOriginal(line,point.at,point.char.length)}>
              <Text style={{color:c.blue,fontWeight:'600'}}>手改</Text>
            </Pressable>
            {markCount>1 && <Pressable accessibilityRole="button" style={s.next} accessibilityLabel="跳到下一处需核对的文字" onPress={nextUncertain}>
              <Text style={{color:c.blue,fontWeight:'600'}}>下一处 ›</Text>
            </Pressable>}
            <Action label="收起候选字" icon="xmark" onPress={()=>setPoint(null)}/>
          </View>}
          <View style={[s.review,{gap:5}]}>
            {canCheck && <Pressable accessibilityRole="button" accessibilityLabel={'查看未加入正文的 '+areas.length+' 处区域'}
              style={[s.next,{alignItems:'center',marginRight:3}]} onPress={()=>inspect(true)}>
              <Text style={{color:c.warning,fontSize:14,fontWeight:'600',backgroundColor:c.dark?'#3B2B20':'#FFF1E2',
                borderRadius:9,overflow:'hidden',paddingHorizontal:7,paddingVertical:7}}>待查 {areas.length}</Text>
            </Pressable>}
            {choices || (proof && !error && !fragment ? <View style={[s.review,{gap:width<375?7:12,flex:1}]}>
              <Text adjustsFontSizeToFit numberOfLines={1} style={{color:c.ink,fontSize:14,flexShrink:1}}>
                {showAll || !priorityCount ? '待核' : markLabel} {markCount}
              </Text>
              {priorityCount>0 && priorityCount<totalMarks &&
                <Pressable accessibilityRole="button" accessibilityLabel={showAll?'只看'+markLabel+' '+priorityCount+' 处':'显示全部 '+totalMarks+' 处疑点'}
                  style={[s.next,{alignItems:'center'}]} onPress={()=>{setPoint(null);setShowAll(!showAll)}}>
                  <Text style={{color:c.blue,fontWeight:'600',fontSize:14}}>{showAll?markLabel:'全部'} {showAll ? priorityCount : totalMarks}</Text>
                </Pressable>}
            </View> : <Text style={[s.muted,{flex:1,color:error ? c.warning : c.ink}]}>
              {canCheck&&!error?(uncertain?uncertain+' 行待核':'查看漏读位置'):
                reviewTools && uncertain ? uncertain+' 行待核'+(skipped?' · 有漏读':'') : hint}
            </Text>)}
            {!!error && pages?.length===1 && !text && <Pressable accessibilityRole="button" style={s.next} onPress={()=>setLayout({crop:true})}>
              <Text style={{color:c.blue,fontSize:15}}>框选保留</Text>
            </Pressable>}
            {!!error && <Pressable accessibilityRole="button" style={s.next} onPress={()=>setError('')}>
              <Text style={{color:c.blue,fontWeight:'600'}}>重试</Text>
            </Pressable>}
            {fragment && !showChoices && <Pressable accessibilityRole="button" style={s.next} onPress={()=>selectOriginal(line,0,rows[line].length)}>
              <Text style={{color:c.blue,fontSize:14}}>选中整行</Text>
            </Pressable>}
            {!proof && !fragment && !offerTerms && !showChoices && !!spot?.choices?.length && <Pressable accessibilityRole="button" style={s.next}
              accessibilityLabel={'查看' + spot.char + '的候选字'} onPress={() => setPoint(reference.points.find(p => p.at === spot.at))}>
              <Text style={{color:c.blue,fontSize:14}}>候选字</Text>
            </Pressable>}
            {isTerm && !picking && !canUndo && !typing && <Pressable accessibilityRole="button" accessibilityLabel={'手动修改「'+point.char+'」'}
              style={s.choice} onPress={()=>selectOriginal(line,point.at,termLength || point.char.length)}>
              <Text style={{color:c.blue,fontSize:15}}>手改</Text>
            </Pressable>}
            {termIndex>=0 && byWord ? <Pressable accessibilityRole="button" accessibilityLabel={lastTerm?'结束词语校对':'下一条词语建议'}
              style={s.next} onPress={nextTerm}><Text style={{color:c.blue,fontSize:15,fontWeight:'600'}}>{lastTerm ? '完成' : '下一词 ›'}</Text></Pressable>
              : !picking && (!!uncertain || proof) && <Pressable accessibilityRole="button" accessibilityLabel="跳到下一处需核对的文字"
                style={[s.next,proof && !showChoices && s.jump]} onPress={nextUncertain}>
                {proof && !showChoices && (width>=360 || !canCheck) && <Image source={require('./assets/proof-cat.png')} accessible={false}
                  style={{width:width<375?39:48,height:width<375?39:48}} />}
                <Text style={{color:c.blue,fontSize:15,fontWeight:'600'}}>{proof && !showChoices ? '核对' : uncertain === 1 ? '定位' : '下一处'} ›</Text>
              </Pressable>}
          </View>
          {reviewTools && <View style={[s.review,{gap:5}]}>
            {offerTerms && terms.length>1 && <Pressable accessibilityRole="button" style={[s.tool,{backgroundColor:c.surface}]}
              accessibilityLabel="查看全部词语建议" onPress={()=>setReviewing(true)}>
              <Text numberOfLines={1} adjustsFontSizeToFit style={[s.toolText,{color:c.blue}]}>{width<375?'批量':'词语校对'} {terms.length}</Text>
            </Pressable>}
            {offerTerms && <Pressable accessibilityRole="button" style={[s.tool,{backgroundColor:c.surface}]}
              accessibilityLabel="查看词语建议" onPress={nextTerm}>
              <Text numberOfLines={1} adjustsFontSizeToFit style={[s.toolText,{color:c.blue}]}>{terms.length>1?'逐词':canCompare || originals.length?'词语建议':'查看 1 条词语建议'}</Text>
            </Pressable>}
            {originals.length>0 && <Pressable accessibilityRole="button" accessibilityLabel={'对照自动复核改动的 '+originals.length+' 处初读'}
              onPress={()=>setReviewing('initial')} style={[s.tool,{backgroundColor:c.surface}]}>
              <Text numberOfLines={1} adjustsFontSizeToFit style={[s.toolText,{color:c.blue}]}>{width<400?'已改':'自动改字'} {originals.length}</Text>
            </Pressable>}
            {canCompare && <Pressable accessibilityRole="button" accessibilityLabel="对照两版汉字"
              style={[s.tool,{backgroundColor:c.surface}]} onPress={()=>setComparing(true)}>
              <Text style={[s.toolText,{color:c.blue}]}>{width<375?'两版':'两版对照'}</Text>
            </Pressable>}
          </View>}
          </View>}
          {match && !compareInk && <Text style={{color:c.blue,fontSize:14,marginBottom:6}}>{support}，仅供文字参考</Text>}
          {compareInk ? <PageInk key={line+'-'+point.at} rows={rows} references={references} line={line} point={point} match={match} multi={pages.length>1}/>
          : !undo?.batch && (lineReview || reference) && <View style={s.reference}>
          {reference && <ScrollView key={line} ref={original} horizontal style={{flex:1,borderRadius:10,backgroundColor:'white'}}
            onContentSizeChange={followCursor}
            accessibilityLabel={'第 ' + (line + 1) + ' 行扫描原文'} keyboardShouldPersistTaps="handled">
            <View>
              <Image source={{ uri: reference.uri }} style={{ height: 58, width: 58 * reference.ratio }} />
              {frame && <View pointerEvents="none" style={[s.inkBox,frame]}/>}
            </View>
          </ScrollView>}
          {lineReview && <Pressable accessibilityRole="button" accessibilityLabel={'本稿词库，'+vocabulary.length+' 个词'} onPress={()=>setReviewing('words')}
            style={[s.selectWords,{backgroundColor:c.tint,minHeight:46,paddingHorizontal:7}]}>
            <Text style={[s.toolText,{color:c.blue}]}>本稿词库{vocabulary.length?' '+vocabulary.length:''}</Text>
          </Pressable>}
          {lineReview && <Pressable accessibilityRole="button" accessibilityLabel="逐行对照原稿" onPress={()=>setReviewing('lines')}
            style={({pressed})=>({flex:reference?0:1,minWidth:76,minHeight:46,borderRadius:12,alignItems:'center',justifyContent:'center',
              backgroundColor:pressed?c.primary:c.tint})}>
            <Text style={{fontSize:14,fontWeight:'600',color:c.blue}}>逐行对照</Text>
          </Pressable>}
          </View>}
          {termIndex>=0 && byWord && !typing && <View style={[s.review,{paddingHorizontal:4,marginBottom:10}]}>
            <Text numberOfLines={1} style={{color:c.ink,fontSize:16,lineHeight:24,flex:1}}>
              {rows[line].slice(Math.max(0,point.at-5),point.at)}
              <Text style={{color:c.blue,fontWeight:'700',backgroundColor:c.tint}}>{rows[line].slice(point.at,point.at+termLength)}</Text>
              {rows[line].slice(point.at+termLength,point.at+termLength+5)}
            </Text>
            <Text style={{color:c.dim,fontSize:13,textAlign:'right'}}>{point.reason && point.reason+'\n'}{termIndex+1} / {terms.length}</Text>
            {(terms.length>1 || !canUndo) && <Pressable accessibilityRole="button" accessibilityLabel={terms.length>1?'查看全部词语建议':'放大笔迹核对这条建议'}
              style={s.next} onPress={()=>setReviewing(true)}><Text style={{color:c.blue,fontSize:14}}>{terms.length>1?'列表':'放大'}</Text></Pressable>}
          </View>}
          {backupFailed && <Text style={[s.muted,{color:c.warning}]}>暂存失败，请保存文件或复制文字</Text>}
          {proof ? <ProofText rows={rows} marks={marks} line={line} active={point} choose={chooseMark} edit={selectOriginal}/> :
          (done || !!text) && <TextInput ref={input} accessibilityLabel={fromFile ? '文本内容' : '识别结果'} editable={!saving} multiline autoCorrect={false} autoCapitalize="none"
            onFocus={() => setTyping(true)} onBlur={() => setTyping(false)}
            style={[s.body,{backgroundColor:c.surface,color:c.ink,borderColor:typing?c.primary:c.surface}]}
            placeholder="在这里输入文字" placeholderTextColor={c.dim} value={text} onChangeText={edit}
            onSelectionChange={({nativeEvent:{selection}}) => focusLine(selection.start,selection.end)} />}
          {!!text.trim() && !typing && <View style={s.footer}>
            <Action filled label="复制全部文字" title={copied?'已复制':'复制'} style={{flex:.72}} onPress={copy}/>
            <View style={{flex:1.45,marginTop:-10}}>
              <ScanCard title="排版成页" caption={hasInk?'核对原迹':figures.length?'核对图文':'预览排版'}
                imageSize={width<350?49:width<390?55:61} image={require('./assets/layout-cat.png')} onPress={openLayout}/>
            </View>
            <Pressable accessibilityRole="button" disabled={saving || (!canExport && saved)}
              style={({pressed})=>[s.copy,{backgroundColor:c.primary,flex:1.12,opacity:pressed ? .72 : 1}]}
              accessibilityHint={canExport && !saved ? '保存为可搜索 PDF 或纯文本' : undefined} onPress={chooseFormat}>
              <Text accessibilityLiveRegion="polite" numberOfLines={1} adjustsFontSizeToFit style={[s.copyText,{color:c.onPrimary}]}>{saveLabel}</Text>
            </Pressable>
          </View>}
        </>}
      </KeyboardAvoidingView>
      {output && <SavePanel figures={figures} automatic={automatic} pages={pages}
        protect={!fromFile && replaceProtected ? protectPage : null} output={output} pdf={pdf} saved={saved} saving={saving} hasInk={hasInk} skipped={skipped}
        dismiss={dismissOutput} finish={()=>close()} share={share} savePdf={storePdf} saveText={()=>storeText(false)}
        layout={()=>{dismissOutput();openLayout()}}/>}
      {inspecting && <RegionReview areas={areas} pages={pages} color={color} figures={figures} references={references} start={lastArea.current} rows={rows} resolve={resolveArea}
        close={index=>{lastArea.current=index;inspect(false)}}
        jump={(i,after)=>selectOriginal(i,after?rows[i].length:0)} />}
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, paddingHorizontal: 16 },
  shade:{...StyleSheet.absoluteFill,justifyContent:'flex-end',alignItems:'center',backgroundColor:'#08132666'},
  exportPanel:{width:'94%',maxWidth:450,flexShrink:1,marginVertical:10,borderRadius:26,padding:16},
  format:{justifyContent:'center',gap:4,borderRadius:18,paddingLeft:14,paddingVertical:13,minHeight:66},
  exportCat:{width:76,height:76,position:'absolute',right:5,bottom:0},
  back: { minWidth:48,minHeight:44,justifyContent:'center' },
  guide: { borderRadius:18,paddingLeft:6,paddingRight:10,paddingVertical:8,marginTop:6,marginBottom:10 },
  panel: { borderRadius:18,paddingHorizontal:10,paddingBottom:8,marginBottom:8 },
  tool: { flexGrow:1,flexShrink:1,minHeight:44,alignItems:'center',justifyContent:'center',borderRadius:12,paddingHorizontal:5 },
  toolText: { fontSize:14,fontWeight:'600' },
  quickSave: { minHeight:44,paddingHorizontal:14,borderRadius:18,flexShrink:1,justifyContent:'center' },
  bar: { height: 56, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  engine: { position: 'absolute', width: 2, height: 2, overflow: 'hidden', bottom: 0 },
  title: { fontSize: 18, fontWeight: '600' },
  link: { fontSize: 16 },
  dim: { color: '#8693aa' },
  muted: { lineHeight: 21, fontSize: 14, marginVertical: 9 },
  review: { flexDirection:'row',alignItems:'center',gap:8 },
  suggestion: {paddingHorizontal:13,borderWidth:1,borderRadius:18,marginBottom:10},
  reason: {marginLeft:'auto',flexShrink:1,fontSize:13,fontWeight:'500',borderRadius:8,overflow:'hidden',paddingHorizontal:7,paddingVertical:4},
  zoom: {width:44,lineHeight:44,fontSize:14,fontWeight:'600',textAlign:'center',borderRadius:13,overflow:'hidden'},
  selectWords: {minHeight:44,justifyContent:'center',paddingHorizontal:10,borderRadius:13},
  check: {width:24,height:24,borderRadius:12,borderWidth:1,alignItems:'center',justifyContent:'center'},
  choices: { flex:1,flexDirection:'row',alignItems:'center',gap:5,minHeight:48 },
  choice: { width:44,height:44,borderRadius:13,alignItems:'center',justifyContent:'center' },
  next: { minHeight:44,minWidth:48,alignItems:'flex-end',justifyContent:'center' },
  jump: { flexDirection:'row',alignItems:'center',gap:4 },
  progress: {flexGrow:1,justifyContent:'center',alignItems:'center',gap:17,paddingVertical:8},
  progressHead:{flexDirection:'row',alignItems:'center',width:'100%',maxWidth:462,paddingLeft:20,paddingRight:5,gap:9},
  track:{height:6,borderRadius:4,overflow:'hidden',marginTop:2},
  pageCount:{fontSize:14,fontWeight:'600',fontVariant:['tabular-nums']},
  sheet:{boxShadow:'0px 5px 18px #09234A18',borderRadius:6,backgroundColor:'white'},
  region:{position:'absolute',borderWidth:1.5,borderColor:'#338CF0',borderRadius:5,backgroundColor:'#6DC1FF47'},
  excerpt:{flexDirection:'row',gap:12,paddingVertical:13,paddingHorizontal:16,borderRadius:16,width:'100%',maxWidth:462},
  inkBox:{position:'absolute',top:2,bottom:2,borderWidth:1.6,borderRadius:7,borderColor:'#2C8AEC',backgroundColor:'#589DFA1A'},
  inkZoom:{width:48,alignItems:'center',justifyContent:'center',gap:3,paddingBottom:6,borderRadius:14},
  pageBadge:{fontSize:11,fontWeight:'600',paddingHorizontal:3,paddingVertical:1,borderRadius:5,overflow:'hidden'},
  reference: { flexDirection:'row', gap:7, height:60, marginBottom:8 },
  body: { flex: 1, padding: 14, borderWidth:1,borderRadius: 18, fontSize: 17, lineHeight: 26, textAlignVertical: 'top' },
  footer: { flexDirection:'row', gap:8, marginVertical:10 },
  copy: { flex:1, minHeight:54, paddingVertical:12, borderRadius:28, alignItems:'center', justifyContent:'center' },
  copyText: { fontWeight: '600', fontSize: 16 },
});
