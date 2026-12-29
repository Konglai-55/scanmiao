import { useRef, useState } from 'react';
import { FlatList, Image, KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Action, ScanCard, usePalette } from './UI';

// Break a long handwritten line at an OCR glyph boundary. A table, a line
// edited to a new length, or an older scan may have no reliable cut points.
function segments(row,ref,marks,limit) {
  const edges=ref.stops?.[0];
  const aligned=ref.boxes?.length===1 && !ref.adjusted && edges && edges.length+1===row.length && !/[\uD800-\uDFFF]/.test(row);
  const chunks=[];
  let start=0;
  do {
    let end=row.length;
    if (aligned && end-start>limit) {
      const count=Math.ceil((row.length-start)/limit);
      const shortest=Math.max(Math.floor(limit*.6),row.length-start-(count-1)*limit);
      const gap=row.slice(start+shortest-1,start+limit).search(/[，。！？、：,.!? ]/);
      end=start+(gap<0?Math.ceil((row.length-start)/count):shortest+gap);
      const split=marks.find(m=>m.start<end&&m.end>end);
      if (split) end=split.start>start?split.start:split.end;
    }
    const left=start?edges[start-1]/10000:0, right=end===row.length?1:edges[end-1]/10000;
    chunks.push({start,end,left,right});
    start=end;
  } while (start<row.length);
  return chunks;
}

// Group adjacent glyphs only on a single reliably aligned strip.
export function reviewGroups(row,ref,marks) {
  const stops=ref.stops?.[0];
  if (ref.adjusted || ref.vertical || ref.boxes?.length!==1 || !stops || stops.length+1!==row.length) return marks;
  const out=[];
  for (const m of marks) {
    const prev=out.at(-1),i=m.start;
    const width=k=>(stops[k]??10000)-(stops[k-1]??0);
    if (prev && prev.end===i && !/[\s，。！？、；,.;:]/.test(row.slice(i-1,i+1)) &&
        [width(i-1),width(i)].every(w=>w>0 && w<18000/row.length)) {
      prev.end=m.end;
    } else out.push({...m});
  }
  return out;
}

// A strip of the next line can be detected twice. Keep the ink and text
// until the reader compares both lines and decides what to do.
function repeatedStart(rows,refs,i) {
  const a=refs[i],b=refs[i+1];
  if (!a?.uri || !b?.uri || a.page!==b.page || a.adjusted || b.adjusted || a.vertical ||
      a.figures?.length || b.figures?.length || a.boxes?.length!==1 || b.boxes?.length!==1) return false;
  const [l,t,r,d]=a.boxes[0],[x,y,z,w]=b.boxes[0],h=w-y;
  return h>0 && y>t && Math.abs(y-d)<.3*h && d-t<.65*h && Math.abs(l-x)<.025 && r-l<.8*(z-x)
    && /^[\u3400-\u9fff]{4}/.test(rows[i]) && rows[i+1]?.startsWith(rows[i].slice(0,4));
}

function Strip({refLine,chunk,width,large}) {
  // A little overlap prevents the edge of the first or last stroke being cut.
  const left=Math.max(0,chunk.left-.012), right=Math.min(1,chunk.right+.012);
  const full=Math.min(refLine.ratio*(large?92:64),width/(right-left));
  const height=full/refLine.ratio;
  const photo=<Image source={{uri:refLine.uri}} resizeMode="stretch" style={{width:full,height,left:-full*left}}/>;
  if (height<30 && !left && right===1) return <ScrollView horizontal style={s.strip} keyboardShouldPersistTaps="handled">
    <Image source={{uri:refLine.uri}} style={{width:refLine.ratio*54,height:54}}/>
  </ScrollView>;
  return <View style={[s.strip,{height,width:full*(right-left)}]}>{photo}</View>;
}

export default function LineReview({rows,references,marks,line,multi,apply,close,undo,revert}) {
  const c=usePalette(),{width,fontScale}=useWindowDimensions();
  const [expanded,setExpanded]=useState(null);
  const [only,setOnly]=useState(false);
  const [active,setActive]=useState(null);
  const [anchor,setAnchor]=useState(line);
  const [draft,setDraft]=useState([]);
  const value=active?draft.join(''):'';
  const list=useRef(null);
  const available=references.flatMap((ref,i)=>ref?.uri && rows[i]!=null?[i]:[]);
  const repeats=available.filter(i=>repeatedStart(rows,references,i));
  const pending=available.filter(i=>marks[i].length || references[i].fragment || repeats.includes(i));
  const compare=active && repeats.includes(active.i);
  const filtered=only && !!pending.length;
  const data=filtered?pending:available;
  const index=active?data.indexOf(active.i):-1;
  const start=data.findIndex(i=>i>=anchor);
  const changed=active && value!==rows[active.i];
  const last=active && active.k===draft.length-1;
  const next=data[index+1];
  const room=width-60,limit=Math.max(8,Math.floor(room/(19*Math.max(1,fontScale))));
  const label=i=>(multi?'第 '+(references[i].page+1)+' 页 · ':'')+
    (references[i].sourceRow<0?'补写行':'第 '+(references[i].sourceRow+1)+' 行');
  function back() {
    if (!active) return close();
    setAnchor(active.i);
    setActive(null);
  }
  function begin(i,parts,k) {
    setDraft(parts.map(p=>rows[i].slice(p.start,p.end)));
    setActive({i,parts,k});
  }
  function commit() {
    apply(active.i,value);
    back();
  }
  function step(direction) {
    const k=active.k+direction;
    if (k>=0 && k<draft.length) return setActive({...active,k});
    const i=data[index+direction];
    if (i==null || (changed && (direction<0 || !value.trim()))) return;
    if (changed) apply(active.i,value);
    const parts=segments(rows[i],references[i],marks[i],limit);
    begin(i,parts,direction>0?0:parts.length-1);
  }
  function card({item:i}) {
    const row=rows[i],ref=references[i],grouped=reviewGroups(row,ref,marks[i]);
    const hints=expanded===i?marks[i]:grouped;
    const parts=segments(row,ref,hints,limit);
    return <View style={[s.card,{backgroundColor:c.surface}]}>
      <View style={[s.head,{minHeight:34}]}>
        <Text style={{fontSize:13,color:c.dim}}>{label(i)}</Text>
        <Text style={{fontSize:13,color:c.blue,fontWeight:'600'}}>{undo?.proofRow===i?'已修改':repeats.includes(i)?'疑似重复，请对照下行':ref.fragment?'核对残行':hints.length?hints.length+' 处提示':''}</Text>
      </View>
      {grouped.length<marks[i].length && <Action title={expanded===i?'合并相邻提示':'展开原来的 '+marks[i].length+' 处'}
        onPress={()=>setExpanded(expanded===i?null:i)}/>}
      {parts.map((chunk,k)=>{
        const {start,end}=chunk;
        let pos=start;
        return <Pressable key={start} accessibilityRole="button" accessibilityLabel={'校对'+label(i)+'第 '+(k+1)+' 段文字'}
          accessibilityHint={row.slice(start,end)} onPress={()=>begin(i,parts,k)}
          style={({pressed})=>({opacity:pressed?.7:1})}>
          <Strip refLine={ref} chunk={chunk} width={room}/>
          <Text style={{fontSize:18,lineHeight:27,paddingVertical:7,color:c.ink}}>
            {hints.filter(m=>m.start>=start && m.start<end).map(m=>{
              const plain=row.slice(pos,m.start);
              pos=m.end;
              return <Text key={m.start}>{plain}<Text style={{color:c.blue,fontWeight:'600',backgroundColor:c.tint}}>{row.slice(m.start,m.end)}</Text></Text>;
            })}{row.slice(pos,end)||(!row?'点击补写':'')}
          </Text>
        </Pressable>;
      })}
    </View>;
  }
  const confirmation=undo?.proofRow!=null && <View style={s.head}>
    <Text accessibilityLiveRegion="polite" style={{flex:1,color:c.ink}}>{label(undo.proofRow)}已修改</Text>
    <Action title="撤销" onPress={revert}/>
  </View>;
  return <SafeAreaView style={[s.root,{backgroundColor:c.paper}]} onAccessibilityEscape={back}>
    <View style={s.head}>
      <Action title={active?'取消':'返回'} onPress={back}/>
      <Text numberOfLines={1} style={{flexShrink:1,fontWeight:'600',fontSize:18,color:c.ink}}>{active?label(active.i):'逐行对照'}</Text>
      {active?<Action title={compare && !value?'清空本行':'应用'} onPress={commit}
        disabled={(!value.trim() && !(compare && !value)) || !changed}/>:
        <Text style={{minWidth:46,textAlign:'right',color:c.dim,fontSize:15}}>{data.length} 行</Text>}
    </View>
    <View style={{flex:1,display:active?'none':'flex'}}>
      <Pressable accessibilityRole="button" accessibilityLabel={filtered?'查看全部原稿行':'只看有提示的原稿行'} disabled={!pending.length}
        onPress={()=>setOnly(!filtered)} style={[s.head,s.filter,{backgroundColor:c.tint}]}>
        <Image source={require('./assets/reading.png')} accessible={false} style={{height:58,width:58,marginTop:-8}}/>
        <Text style={{flex:1,color:c.ink,fontSize:14}}>点文字或笔迹修改</Text>
        {!!pending.length && <Text style={{color:c.blue,fontWeight:'600',fontSize:14}}>{filtered?'全部 '+available.length:'有提示 '+pending.length} 行 ›</Text>}
      </Pressable>
      <FlatList key={String(filtered)+anchor} ref={list} data={data} keyExtractor={String} renderItem={card}
        initialNumToRender={5} windowSize={5} initialScrollIndex={start<0?Math.max(0,data.length-1):start}
        onScrollToIndexFailed={({index,averageItemLength})=>list.current?.scrollToOffset({offset:index*averageItemLength,animated:false})}/>
      {!active && confirmation}
    </View>
    {active&&<KeyboardAvoidingView behavior="padding" style={{flex:1}}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{paddingTop:10,gap:14}}>
        <View style={[s.card,{padding:14,gap:12,backgroundColor:c.surface}]}>
          <Strip refLine={references[active.i]} chunk={active.parts[active.k]} width={room} large/>
          <TextInput value={draft[active.k]} onChangeText={input=>setDraft(old=>old.map((s,k)=>
            k===active.k?input.replace(/[\r\n]+/g,' '):s))} autoFocus multiline
            autoCorrect={false} accessibilityLabel="修改这段文字" style={{minHeight:85,maxHeight:155,textAlignVertical:'top',
            fontSize:18,lineHeight:28,padding:12,borderRadius:13,backgroundColor:c.tint,color:c.ink}}/>
        </View>
        {compare && <View style={[s.card,{padding:14,gap:8,backgroundColor:c.surface}]}>
          <Text style={{fontSize:14,color:c.blue}}>下行开头相同，可能重复识别</Text>
          <Strip refLine={references[active.i+1]} chunk={{left:0,right:1}} width={room}/>
          <Text style={{fontSize:16,lineHeight:24,color:c.ink}}>{rows[active.i+1]}</Text>
          <Text style={{fontSize:14,color:c.dim}}>确认重复后，删空上方文字，再点「清空本行」。</Text>
        </View>}
        {!changed && undo?.proofRow!==active.i && confirmation}
      </ScrollView>
      {(draft.length>1 || data.length>1)&&<View style={s.head}>
        <Action title={active.k?'上一段':filtered?'上个提示':'上一行'}
          disabled={!active.k && (index<1 || changed)} onPress={()=>step(-1)}/>
        <Text numberOfLines={1} adjustsFontSizeToFit accessibilityLiveRegion="polite" style={{color:c.dim,fontSize:14,flexShrink:1}}>
          {draft.length>1?(active.k+1)+' / '+draft.length+' 段':(index+1)+' / '+data.length+' 行'}
        </Text>
        {last && next!=null && (!changed || value.trim()) ? <View style={{width:Math.min(184,width*.48)}}>
          <ScanCard compact title={changed?'应用并继续':filtered?'下个提示':'下一行'} caption={label(next)}
            image={require('./assets/proof-cat.png')} onPress={()=>step(1)}/>
        </View> : <Action title={last?'下一行':'下一段'} disabled={last} onPress={()=>step(1)}/>}
      </View>}
    </KeyboardAvoidingView>}
  </SafeAreaView>;
}

const s=StyleSheet.create({
  root:{flex:1,paddingHorizontal:16},
  head:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',minHeight:54,gap:6},
  filter:{paddingLeft:5,paddingRight:13,marginBottom:10,borderRadius:17},
  card:{borderRadius:19,paddingHorizontal:14,paddingBottom:5,marginBottom:10},
  strip:{overflow:'hidden',borderRadius:9,backgroundColor:'white'},
});
