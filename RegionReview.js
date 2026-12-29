import { useMemo, useState } from 'react';
import { Image, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Action, usePalette } from './UI';
import { proofPage } from './documents';

// Only offer a missing cell when an intact row confirms the column positions.
function missingCell(ref,original,box,references) {
  const fields=ref?.boxes;
  if (!fields || fields.length<2 || ref.turn || ref.vertical || original?.split('  ').length!==fields.length) return -1;
  const [l,t,r,b]=box;
  if (!fields.every(([x,y,u,v])=>(u<=l||x>=r) && (t+b)/2>=y && (t+b)/2<=v)) return -1;
  const col=fields.filter(([, ,u])=>u<=l).length;
  const full=fields.slice();
  full.splice(col,0,box);
  const aligned=references.some(row=>row?.page===ref.page && row.boxes?.length===full.length &&
    row.boxes.every(([x,,u],i)=>x<full[i][2] && u>full[i][0]));
  return aligned?col:-1;
}

// Draw the overview and the detail from the same draft photo. Do not keep
// another full-size image in the recognition cache or in the document.
export default function RegionReview({areas,pages,color,references,close,jump,start=0,rows,resolve,figures=[]}) {
  const c=usePalette();
  const [index,select]=useState(Math.min(start,areas.length-1));
  const [draft,setDraft]=useState(null);
  const editing=draft!==null;
  const {width,height}=useWindowDimensions();
  const {page,box,ratio,row,after,fragment:guess}=areas[index];
  const pending=references.findIndex(ref=>ref?.pending && ref.page===page && ref.sourceRow===areas[index].proof?.sourceRow);
  const anchor=pending>=0?pending:references.findIndex(ref=>ref?.page===page && ref.sourceRow===row);
  // A PDF archive supplies JPEG bytes instead of a draft file URI.
  const file=useMemo(()=>proofPage(pages[page],color),[pages,page,color]);
  const source=useMemo(()=>({uri:file.uri||'data:image/jpeg;base64,'+file.base64()}),[file]);
  const [l,t,r,b]=box;
  // A signature may have been protected in the layout editor after OCR.
  // Match upright page coordinates, including for sideways photographs.
  const turn=areas[index].proof?.turn ?? references[anchor]?.turn;
  const [ax,ay,bx,by]=turn===1?[1-b,l,1-t,r]:turn===-1?[t,1-r,b,1-l]:box;
  const sealed=figures.some(f=>{
    if (f.kind!=='signature' || f.page!==page || !f.box) return false;
    const [x,y,u,v]=f.box;
    return ax<u && bx>x && ay<v && by>y;
  });
  const fragment=!sealed && typeof guess==='string'?guess.trim().replace(/[\r\n]+/g,' '):'';
  const original=rows?.[anchor];
  const canWrite=!sealed && !!resolve && !!original?.trim();
  // The nearest line might be a map caption. Its contents are never
  // changed automatically just because an area was flagged nearby.
  const inDrawing=references.some(ref=>ref?.page===page && ref.figures?.some(f=>{
    if (f.kind||!f.box) return false;
    const [x,y,u,v]=f.box;
    return ax>=x&&ay>=y&&bx<=u&&by<=v;
  }));
  const cell=canWrite && !inDrawing && !fragment && pending<0 ? missingCell(references[anchor],original,box,references) : -1;
  const columns=cell>=0?original.split('  '):[];
  if (cell>=0) columns.splice(cell,0,draft?.trim()||'待补');
  const room=height-(height>=740?468:410)-(areas.length>1?60:0)-(fragment?62:0);
  const w=Math.min(width-50,420,Math.max(144,room)*ratio),h=w/ratio;
  // Keep the overview in camera coordinates. Turn only the enlarged ink
  // and its outline to match the reading direction of the nearby text.
  const detail=Math.min(424,width-56),dw=turn?94:detail,dh=turn?detail:94;
  const zoom=Math.min((turn?62:detail*.8)/(r-l),(turn?detail*.8:62)*ratio/(b-t),2400,2400*ratio);
  const offset=(size,center,space)=>size<space?(space-size)/2:Math.min(0,Math.max(space-size,space/2-center*size));
  const x=offset(zoom,(l+r)/2,dw),y=offset(zoom/ratio,(t+b)/2,dh);
  const nearby=[];
  areas.forEach((area,i)=>{
    if (area.page!==page) return;
    const [left,top,right,bottom]=area.box;
    nearby.push({i,cx:w*(left+right)/2,cy:h*(top+bottom)/2});
  });
  function pick({nativeEvent:e}) {
    let best=Infinity,chosen=index;
    for(const {i,cx,cy} of nearby){
      const d=Math.hypot(cx-(e.locationX??e.offsetX),cy-(e.locationY??e.offsetY));
      if (d<best) {best=d;chosen=i}
    }
    select(chosen);
  }
  const location=(pages.length>1?'第 '+(page+1)+' 页 · ':'')+(b+t<.67?'上方':b+t>1.33?'下方':'中部')+
    (l+r<.67?'偏左':l+r>1.33?'偏右':'居中');
  const back=()=>editing?setDraft(null):close(index);
  function adjacent(above) {
    if (!fragment || !canWrite) return null;
    const i=anchor+(after?1:0)-(above?1:0);
    if (references[i]?.page!==page || !rows[i]) return null;
    return <View style={{flexDirection:'row',gap:6}}>
      <Text style={{fontSize:14,lineHeight:21,color:c.blue}}>{above?'上行':'下行'}</Text>
      <Text numberOfLines={editing?2:1} ellipsizeMode={above?'head':'tail'}
        style={{flex:1,fontSize:14,lineHeight:21,color:c.dim}}>{rows[i]}</Text>
    </View>;
  }
  const overview=!editing && <Pressable onPress={pick} disabled={nearby.length<2} accessibilityRole={nearby.length>1?'button':'image'}
    accessibilityLabel={'扫描页'+location+(nearby.length>1?'，点图切换区域':'')}
    style={{width:w,height:h,boxShadow:'0px 5px 20px #05235320',backgroundColor:'white'}}>
    <Image pointerEvents="none" source={source} style={{width:w,height:h}} resizeMode="stretch" />
    {nearby.map(p=>p.i!==index && <View pointerEvents="none" key={p.i} style={[s.dot,{left:p.cx-3,top:p.cy-3}]}/>)}
    <View pointerEvents="none" style={[s.box,{left:w*l-4,top:h*t-4,width:w*(r-l)+8,height:h*(b-t)+8,backgroundColor:'#F7972529'}]}/>
  </Pressable>;
  return <SafeAreaView accessibilityViewIsModal onAccessibilityEscape={back} style={[s.root,{backgroundColor:c.paper}]}>
    <View style={s.bar}>
      <Pressable accessibilityRole="button" style={s.end} onPress={back}>
        <Text style={[s.link,{color:c.blue}]}>{editing?'取消':'返回'}</Text>
      </Pressable>
      <Text style={{fontWeight:'600',fontSize:18,color:c.ink}}>{editing?fragment?'补写一行':cell>=0?'补写第 '+(cell+1)+' 列':'对照补写':'待查区域'}</Text>
      <Text accessibilityLiveRegion="polite" style={[s.end,{color:c.dim,textAlign:'right',fontSize:15}]}>{index+1} / {areas.length}</Text>
    </View>
    <KeyboardAvoidingView style={{flex:1}} behavior={Platform.OS==='ios'?'padding':undefined}>
    <ScrollView key={index} keyboardShouldPersistTaps="handled" contentContainerStyle={s.content}>
      {!fragment && overview}
      <View style={[s.detail,{width:detail+24,backgroundColor:c.tint}]}>
        <View style={{flexDirection:'row',justifyContent:'space-between',alignItems:'center',gap:4}}>
          <Text style={{fontSize:15,fontWeight:'600',color:c.ink,flexShrink:1}}>{location} · 放大</Text>
          {!editing && nearby.length>1 && <Text style={{fontSize:13,color:c.blue}}>点图切换</Text>}
        </View>
        <View style={{height:94,borderRadius:12,backgroundColor:'white',overflow:'hidden'}}>
          <View style={{width:dw,height:dh,left:(detail-dw)/2,top:(94-dh)/2,transform:turn?[{rotate:turn*90+'deg'}]:undefined}}>
            <Image source={source} resizeMode="stretch" style={{left:x,top:y,width:zoom,height:zoom/ratio}} accessibilityLabel="待查区域的扫描细节"/>
            <View style={[s.box,{left:x+l*zoom-3,top:y+t*zoom/ratio-3,width:(r-l)*zoom+6,height:(b-t)*zoom/ratio+6}]}/>
          </View>
        </View>
        {editing ? <>
          {fragment ? <>
            <Text style={{fontSize:14,fontWeight:'600',color:c.blue}}>在原稿第 {row+1} 行{after?'下方':'上方'}插入一行</Text>
            {adjacent(true)}
          </> : cell<0 ? <Text style={{fontSize:14,color:c.ink}}>第 {anchor+1} 行 · 请确认补写位置</Text> :
            <View style={{flexDirection:'row',gap:4}}>
              {columns.map((value,i)=><Text key={i} numberOfLines={2} adjustsFontSizeToFit style={{flex:1,padding:7,borderRadius:7,
                color:i===cell?c.onPrimary:c.ink,textAlign:'center',backgroundColor:i===cell?c.primary:c.surface}}>{value}</Text>)}
            </View>}
          <TextInput multiline autoFocus autoCorrect={false} accessibilityLabel={fragment?'补写新行':cell<0?'补写附近正文':'补写单元格'} value={draft}
            placeholder={fragment?'只写要补入的这一行':cell>=0?'只填橙框里的内容':undefined} placeholderTextColor={c.dim}
            onChangeText={value=>setDraft(cell>=0?value.replace(/\s+/g,' '):value.replace(/[\r\n]+/g,' '))}
            style={{color:c.ink,fontSize:17,lineHeight:25,backgroundColor:c.surface,borderRadius:12,padding:12,minHeight:78,maxHeight:156,textAlignVertical:'top'}}/>
          {adjacent(false)}
        </> : <>
          {fragment ? <>
            <Text style={{fontSize:14,lineHeight:21,color:c.ink}}>与相邻行重叠，未加入正文。{!resolve?'可返回文字校对后补写。':!canWrite?'附近行已变动，请回正文补写。':''}</Text>
            <View style={[s.guess,{backgroundColor:c.surface}]}>
              <Text numberOfLines={3} style={{flex:1,fontSize:16,color:c.ink}}>初读　{fragment}</Text>
              {canWrite && <Action title="采用初读" onPress={()=>setDraft(fragment)} filled style={{paddingHorizontal:12}}/>}
            </View>
          </> : <Text style={{fontSize:14,lineHeight:21,color:c.ink}}>{sealed?'此处已保护为原迹，不转成文字。':pending>=0?'已单独补入下方词语。请对照原迹补全这一行，或保留当前文字。':inDrawing?'橙框在手绘图内。图案线条无需补写。':cell>=0?'第 '+(cell+1)+' 列可能漏读，请核对原图。':'橙框内未转成文字，请核对原图。'}</Text>}
          {canWrite && <View style={[s.bar,{height:46,gap:6}]}>
            {fragment?<View style={{flex:1}}>{adjacent(true)}{adjacent(false)}</View>:
              <Text numberOfLines={2} style={{fontSize:14,lineHeight:21,color:c.dim,flex:1}}>{original}</Text>}
            <Action title="定位正文" onPress={()=>{back();jump(anchor,after)}}/>
          </View>}
        </>}
      </View>
      {!!fragment && overview}
    </ScrollView>
    {!editing && !!resolve && <View style={{width:detail+24,alignSelf:'center',flexDirection:'row',gap:10,marginTop:12,marginBottom:6}}>
      <Action title={pending>=0?'保留当前文字':'无需补写'} label="无需补写，保留原文" style={{flex:1,backgroundColor:c.surface}} onPress={()=>resolve(index)}/>
      {canWrite && <Pressable accessibilityRole="button" accessibilityLabel="对照原图补写" onPress={()=>setDraft((fragment || cell>=0)?'':original)}
        style={({pressed})=>[s.write,{backgroundColor:c.primary,opacity:pressed?.75:1}]}>
        <Image source={require('./assets/proof-cat.png')} accessible={false} style={{width:54,height:54,marginTop:-10}}/>
        <Text style={{fontSize:16,fontWeight:'600',color:c.onPrimary}}>{fragment?'手动补写':cell>=0?'补一格':'补写'}</Text>
      </Pressable>}
    </View>}
    {editing ? <Action title="应用到正文" primary disabled={!draft.trim()||(!fragment && draft===original)}
      onPress={()=>resolve(index,anchor,cell>=0?columns.join('  '):draft,cell)}
      style={{marginVertical:8}}/> : (!resolve || areas.length>1) && <View style={[s.bar,{gap:8,marginVertical:6}]}>
      {areas.length>1 && <Pressable accessibilityRole="button" disabled={!index} style={s.side} onPress={()=>select(index-1)}>
        <Text style={[s.link,{color:index?c.blue:c.dim}]}>上一处</Text>
      </Pressable>}
      {!resolve && <Action primary style={{flex:1,minHeight:50}} title={anchor>=0?'定位正文':'返回校对'}
        onPress={()=>{back();if(anchor>=0)jump(anchor,after)}}/>}
      {areas.length>1 && <Pressable accessibilityRole="button" style={s.side}
        onPress={()=>index+1<areas.length?select(index+1):back()}>
        <Text style={[s.link,{color:c.blue}]}>{index+1<areas.length?'下一处':'完成'}</Text>
      </Pressable>}
    </View>}
    </KeyboardAvoidingView>
  </SafeAreaView>;
}

const s=StyleSheet.create({
  root:{position:'absolute',left:0,right:0,top:0,bottom:0,paddingHorizontal:16,zIndex:2},
  content:{flexGrow:1,alignItems:'center',justifyContent:'space-evenly',gap:18,paddingVertical:10},
  detail:{padding:12,borderRadius:20,gap:9},
  guess:{flexDirection:'row',alignItems:'center',gap:8,padding:6,paddingLeft:12,borderRadius:15},
  write:{flex:1,minHeight:50,borderRadius:26,flexDirection:'row',justifyContent:'center',alignItems:'center',gap:6},
  bar:{flexDirection:'row',height:56,alignItems:'center',justifyContent:'space-between'},
  end:{flex:1,minHeight:44,justifyContent:'center',lineHeight:44},
  link:{fontSize:16},
  box:{position:'absolute',borderWidth:2,borderColor:'#DE6F08',borderRadius:4},
  dot:{position:'absolute',width:6,height:6,borderRadius:3,borderWidth:1,borderColor:'white',backgroundColor:'#E07C19'},
  side:{minWidth:56,minHeight:48,alignItems:'center',justifyContent:'center'},
});
