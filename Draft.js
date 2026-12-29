import { useCallback, useEffect, useRef } from 'react';
import { BackHandler, FlatList, Image, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SymbolView } from 'expo-symbols';
import { Action, ScanCard, usePalette } from './UI';

const symbol = (ios, material) => ({ ios, android:material, web:material });
const thumbStep = 60;
const initialThumbs = 12;

export default function Draft({ draft, automatic, setAutomatic, index, select, back, rename, more, preview, edit, read, share, addCamera, addPhotos, savePdf }) {
  const { pages, title } = draft;
  const page = pages[index];
  const c = usePalette();
  const strip = useRef(null);
  const { width, height } = useWindowDimensions();
  const compact = height < 710;
  const reveal = useCallback(() => {
    strip.current?.scrollToIndex({ index, animated:false, viewPosition:.5 });
  }, [index]);
  useEffect(reveal,[reveal]);

  function tool(icon, title, onPress, label = title) {
    return <Pressable accessibilityRole="button" accessibilityLabel={label} pointerEvents="box-only"
      style={({pressed})=>[s.tool,pressed && {backgroundColor:c.tint}]} onPress={onPress}>
      <SymbolView name={icon} size={21} weight="medium" tintColor={c.blue} />
      <Text numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.3}
        style={[s.caption,{color:c.ink}]}>{title}</Text>
    </Pressable>;
  }

  return <>
    <View style={[s.bar,{minHeight:compact ? 56 : 68}]}>
      <Action icon={symbol('chevron.left','arrow_back_ios_new')} label="返回文档" onPress={back} />
      <Pressable onPress={rename} accessibilityRole="button" accessibilityLabel={'重命名，' + title}
        style={({pressed})=>[s.title,pressed && {opacity:.65}]}>
        <View style={s.titleRow}>
          <Text numberOfLines={2} adjustsFontSizeToFit minimumFontScale={.85}
            style={[s.name,{color:c.ink,fontSize:width<350 ? 14 : 17,textAlign:'center'}]}>{title}</Text>
          <SymbolView name={symbol('pencil','edit')} tintColor={c.blue} size={14} />
        </View>
        <Text numberOfLines={1} maxFontSizeMultiplier={1.3} style={[s.info,{color:c.dim}]}>
          草稿已保存  ·  {index+1} / {pages.length} 页
        </Text>
      </Pressable>
      <Action icon={symbol('ellipsis','more_horiz')} filled label="页面操作" onPress={() => more(index)} />
    </View>
    <Pressable accessibilityRole="button" accessibilityLabel="放大预览" accessibilityHint="长按打开页面操作"
      style={s.frame} onPress={preview} onLongPress={() => more(index)}>
      <Image source={{ uri:page.uri }} style={s.page} resizeMode="contain" />
    </Pressable>
    {pages.length>1 && <View style={[s.pages,{height:compact ? 62 : 82}]}>
      <Action icon={symbol('chevron.left','chevron_left')} label="上一页" disabled={index===0} onPress={()=>select(index-1)} />
      <FlatList ref={strip} horizontal data={pages} extraData={index} keyExtractor={file=>file.uri}
        style={s.strip} contentContainerStyle={s.rail} showsHorizontalScrollIndicator={false}
        initialNumToRender={initialThumbs} initialScrollIndex={Math.max(0,index+1-initialThumbs)} windowSize={5}
        onContentSizeChange={reveal} onLayout={reveal}
        getItemLayout={(_,i)=>({length:thumbStep,offset:i*thumbStep,index:i})}
        renderItem={({item:file,index:i}) => <Pressable accessibilityRole="button" accessibilityLabel={'第 ' + (i+1) + ' 页'}
          accessibilityHint="长按打开页面操作" accessibilityState={{selected:index===i}} onPress={() => select(i)}
          onLongPress={() => more(i)}
          style={[s.thumb,{height:compact ? 50 : 64,borderColor:index===i ? c.blue:c.line,backgroundColor:c.surface}]}>
          <Image source={{uri:file.uri}} resizeMode="contain" style={s.page} />
          <View style={[s.number,{backgroundColor:index===i?c.primary:'#1B2E4FB5'}]}>
            <Text maxFontSizeMultiplier={1.3} style={[s.digit,index===i && {color:c.onPrimary}]}>{i+1}</Text>
          </View>
        </Pressable>} />
      <Action icon={symbol('chevron.right','chevron_right')} label="下一页" disabled={index===pages.length-1} onPress={()=>select(index+1)} />
    </View>}
    <View style={[s.dock,{backgroundColor:c.surface,paddingBottom:compact ? 6 : 12}]}>
      <Action title={automatic?'本份自动校对 · 关键字段仅建议':'本份仅建议 · 保留初读'}
        label="切换本份校对方式" onPress={()=>setAutomatic(!automatic)}/>
      <View style={s.add}>
        <ScanCard compact title="提取文字" caption="校对与复制" image={require('./assets/reading.png')} onPress={()=>read(false)} />
        <ScanCard compact title="排版成页" caption="图文排版" image={require('./assets/layout-cat.png')} onPress={()=>read(true)} />
      </View>
      <View style={s.tools}>
        {tool(symbol('camera','photo_camera'),'拍照加页',addCamera)}
        {tool(symbol('photo.on.rectangle','photo_library'),'相册加页',addPhotos,'追加照片')}
        {tool(symbol('crop','crop'),'调整',edit)}
        {tool(symbol('square.and.arrow.up','ios_share'),'分享本页',share,'分享当前页为 JPEG')}
      </View>
      <Action primary label="保存 PDF" title={pages.length>1 ? '保存 PDF  ·  全部 '+pages.length+' 页' : '保存 PDF'}
        style={s.save} onPress={savePdf} />
    </View>
  </>;
}

// An inline sheet lets the next native alert or camera open immediately.
export function PageMenu({ page, index, title, detail, badge, items, close }) {
  const c = usePalette();
  const { top, bottom } = useSafeAreaInsets();
  const subtitle = page ? title : detail;
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => { close(); return true; });
    return () => back.remove();
  }, [close]);
  return <View accessibilityViewIsModal onAccessibilityEscape={close}
    style={[s.shade,{paddingTop:top+12,paddingBottom:Math.max(12,bottom)}]}>
    <Pressable accessible={false} onPress={close} style={StyleSheet.absoluteFill} />
    <View style={[s.menu,{backgroundColor:c.surface}]}>
      <View style={[s.summary,{backgroundColor:c.tint}]}>
        {page ? <Image source={{uri:page.uri}} resizeMode="contain" style={[s.mini,{backgroundColor:c.surface}]} /> : badge}
        <View style={{flex:1,gap:3}}>
          <Text accessibilityRole="header" numberOfLines={2} style={[s.name,{color:c.ink}]}>
            {page ? '第 '+(index+1)+' 页' : title}
          </Text>
          {!!subtitle && <Text numberOfLines={2} style={[s.info,{color:c.dim}]}>{subtitle}</Text>}
        </View>
        <Action title="取消" onPress={close} />
      </View>
      <ScrollView style={{flexGrow:0,flexShrink:1}} bounces={false}>
        {items.map(({key,thumbnail,icon,text,style,onPress}) => {
          const danger = style==='destructive';
          return <Pressable key={key || text} accessibilityRole="button" accessibilityLabel={text} pointerEvents="box-only"
            style={({pressed})=>[s.item,{borderTopColor:c.line},danger && s.destructive,pressed && {backgroundColor:c.tint}]}
            onPress={() => { close(); onPress(); }}>
            {!!thumbnail && <Image source={{uri:thumbnail}} style={[s.mini,{backgroundColor:c.paper}]} resizeMode="cover"/>}
            {!!icon && <SymbolView name={icon} size={20} tintColor={danger ? c.danger : c.blue} />}
            <Text style={{flex:1,fontSize:17,color:danger ? c.danger : c.ink}}>{text}</Text>
          </Pressable>;
        })}
      </ScrollView>
    </View>
  </View>;
}

const s = StyleSheet.create({
  bar:{flexDirection:'row',alignItems:'center',paddingHorizontal:10,paddingVertical:4,gap:3},
  title:{flex:1,justifyContent:'center',minHeight:46,alignItems:'center',gap:3},
  titleRow:{flexDirection:'row',alignItems:'center',gap:5,maxWidth:'100%'},
  name:{fontSize:17,fontWeight:'600',flexShrink:1},
  info:{fontSize:13,fontVariant:['tabular-nums']},
  frame:{flex:1,marginHorizontal:18,marginVertical:4},
  page:{width:'100%',height:'100%'},
  pages:{flexDirection:'row',alignItems:'center',paddingHorizontal:6},
  strip:{flex:1,alignSelf:'stretch'},
  rail:{flexGrow:1,alignItems:'center',justifyContent:'center'},
  thumb:{width:thumbStep-8,marginHorizontal:4,borderWidth:2,borderRadius:9,padding:2},
  number:{position:'absolute',right:2,bottom:2,minWidth:18,padding:2,borderRadius:5,alignItems:'center'},
  digit:{fontSize:11,color:'#fff',fontWeight:'700'},
  dock:{paddingHorizontal:16,borderRadius:26,borderCurve:'continuous',marginTop:4},
  tools:{flexDirection:'row',gap:4,marginTop:8},
  tool:{flex:1,alignItems:'center',justifyContent:'center',minHeight:50,gap:4,borderRadius:12},
  caption:{fontSize:13,fontWeight:'500'},
  add:{flexDirection:'row',gap:12,marginTop:2},
  save:{marginTop:10,borderRadius:18,minHeight:50},
  shade:{ ...StyleSheet.absoluteFill, justifyContent:'flex-end', alignItems:'center', paddingHorizontal:12, backgroundColor:'#08132666' },
  menu:{ width:'100%', maxWidth:450, flexShrink:1, borderRadius:26, overflow:'hidden', paddingBottom:5 },
  summary:{ flexDirection:'row',alignItems:'center',gap:12,paddingLeft:18,paddingRight:12,paddingVertical:14 },
  mini:{width:38,height:50,borderRadius:6},
  item:{minHeight:56,paddingVertical:12,paddingHorizontal:22,gap:16,flexDirection:'row',alignItems:'center'},
  destructive:{borderTopWidth:StyleSheet.hairlineWidth},
});
