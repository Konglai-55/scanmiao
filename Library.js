import { useEffect, useState } from 'react';
import { Alert, FlatList, Image, KeyboardAvoidingView, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { SymbolView } from 'expo-symbols';
import { Asset } from 'expo-asset';
import { File, FileMode } from 'expo-file-system';
import { Action, ScanCard, usePalette } from './UI';
import { timings } from './metrics';
import { clearRecognition, localStorageInfo, autoCorrect, setAutoCorrect, formatOf, isManuscript, isRecovery, isText, readManuscript, readPdfText, titleOf } from './documents';

function metadata(file) {
  const date = new Date(file.modificationTime || file.creationTime || 0);
  const day = date.getFullYear() > 1970 ? (date.getMonth()+1) + '月' + date.getDate() + '日   ' : '';
  if (isRecovery(file)) {
    const when = date.toDateString() === new Date().toDateString() ? date.toTimeString().slice(0,5) : day.trim();
    return (isText(file) ? '恢复文字校对' : '恢复文稿排版') + '  ·  ' + (when ? when+' ' : '') + '暂存';
  }
  return day + (file.size < 1048576 ? Math.ceil(file.size / 1024) + ' KB' : (file.size / 1048576).toFixed(1) + ' MB');
}

// Read each local text file once per search session. Never run or search the editor HTML.
function useContents(files, active) {
  const [contents, setContents] = useState(null);
  useEffect(() => {
    if (!active || contents?.files === files) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      const entries = new Map();
      let failed = 0;
      for (const file of files) {
        if (cancelled) return;
        try {
          if (isText(file)) entries.set(file, { text:await file.text() });
          else if (isManuscript(file)) entries.set(file, await readManuscript(file));
          else entries.set(file, {text:await readPdfText(file)});
        } catch { failed++; }
      }
      if (!cancelled) setContents({ files, entries, failed });
    }, 130);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [files, active, contents]);
  return active && contents?.files === files ? contents : null;
}

function passage(doc, pattern) {
  if (!doc) return;
  const hit = pattern.exec(doc.text);
  if (!hit) return;
  const start = hit.index, end = start + hit[0].length;
  const before = Array.from(doc.text.slice(Math.max(0,start-22), start).trimStart()).slice(-9).join('');
  const after = doc.text.slice(end,end+70);
  return { before:(start>before.length?'…':'')+before, hit:hit[0], after, range:{start,end} };
}

const kinds = ['全部','PDF','文稿','TXT'];

export function FileBadge({file,inMenu}) {
  const c = usePalette();
  const color = isText(file) ? (c.dark?'#99E4CD':'#187457') :
    isManuscript(file) ? c.blue : (c.dark?'#FFB2A3':'#B64939');
  return <View style={[s.file,{backgroundColor:color+'14'}]}>
    <View style={[s.fold,{borderBottomColor:color+'33',borderRightColor:inMenu?c.tint:c.surface}]}/>
    <View style={[s.rule,{backgroundColor:color+'66'}]} />
    <View style={[s.rule,{backgroundColor:color+'66',width:12}]} />
    <Text style={[s.pdf,{color}]} maxFontSizeMultiplier={1.15}>{formatOf(file)}</Text>
  </View>;
}

export function Bin({files,back,restore,remove}) {
  const c = usePalette();
  return <>
    <View style={[s.top,{paddingHorizontal:12}]}>
      <Action icon="chevron.left" label="返回我的" onPress={back}/>
      <Text accessibilityRole="header" style={[s.headingText,{color:c.ink}]}>回收站</Text>
      <Text style={[s.small,{color:c.dim}]}>{files.length} 份</Text>
    </View>
    <FlatList data={files} keyExtractor={item=>item.uri}
      ListHeaderComponent={!!files.length ? <Text style={[s.note,{color:c.dim,backgroundColor:c.paper}]}>
        文件只保存在本机。恢复后可在「最近文档」找到，同名文件会自动编号。
      </Text> : null}
      ListEmptyComponent={<View style={s.empty}>
        <SymbolView name="trash" size={30} tintColor={c.blue}/>
        <Text style={[s.detail,{color:c.dim}]}>回收站是空的</Text>
      </View>}
      renderItem={({item})=><View style={[s.row,{borderBottomColor:c.line}]}>
        <FileBadge file={item}/>
        <View style={[s.info,{paddingVertical:14,marginLeft:12}]}>
          <Text numberOfLines={2} style={[s.name,{color:c.ink}]}>{titleOf(item)}</Text>
          <Text style={[s.small,{color:c.dim}]}>{metadata(item)}</Text>
        </View>
        <Action label={'恢复，'+item.name} title="恢复" onPress={()=>restore(item)}/>
        <Action label={'永久删除，'+item.name} icon="trash" danger onPress={()=>remove(item)}/>
      </View>}/>
  </>;
}

async function readerNotice({offset,length,prefix}) {
  const asset=await Asset.fromModule(require('./vendor/reader.html')).downloadAsync();
  const handle=new File(asset.localUri).open(FileMode.ReadOnly);
  try {
    handle.offset=offset;
    const bytes=await handle.readBytes(length);
    const text=new TextDecoder().decode(bytes);
    if(bytes.length!==length || !text.startsWith(prefix) || text.includes('-->'))throw Error('Incomplete notice');
    return text.replaceAll('\r\n','\n').replaceAll('-- >','-->');
  } finally {handle.close()}
}

function Notices({close,privacy}) {
  const c=usePalette();
  const [entry,select]=useState(null);
  const items=privacy ? require('./privacy.json') : require('./vendor/notices.json');
  const [body,setBody]=useState('');
  useEffect(()=>{
    if(!entry || entry.body)return;
    let active=true;
    readerNotice(entry).then(value=>{if(active)setBody(value)}).catch(()=>{
      if(active)setBody('无法读取本机声明，请返回列表重试。');
    });
    return ()=>{active=false};
  },[entry]);
  return <Modal animationType="slide" presentationStyle="pageSheet" onRequestClose={close}>
    <View style={{flex:1,backgroundColor:c.surface}}>
      <View style={s.top}>
        {!!entry && <Action icon="chevron.left" label="返回声明列表" onPress={()=>select(null)}/>}
        <Text accessibilityRole="header" numberOfLines={1} style={[s.headingText,{color:c.ink,flex:1}]}>{privacy?'隐私与数据':'第三方声明'}</Text>
        <Action title="完成" onPress={close}/>
      </View>
      {privacy ? <ScrollView contentContainerStyle={{paddingHorizontal:20,paddingBottom:50,gap:16}}>
        {items.map(([title,note])=><View key={title} style={{gap:6}}>
          <Text accessibilityRole="header" style={[s.name,{color:c.ink}]}>{title}</Text>
          <Text selectable style={{color:c.ink,fontSize:16,lineHeight:24}}>{note}</Text>
        </View>)}
      </ScrollView> : entry ? <FlatList contentContainerStyle={{paddingHorizontal:20,paddingBottom:50}}
        ListHeaderComponent={<Text selectable style={[s.name,{color:c.ink,marginBottom:16}]}>{entry.title}</Text>}
        data={(entry.body || body || '正在读取声明…').split(/\n{2,}/)} keyExtractor={(_,i)=>String(i)}
        renderItem={({item})=><Text selectable style={{fontSize:14,lineHeight:21,marginBottom:14,color:c.ink}}>{item}</Text>}/>
        : <ScrollView contentContainerStyle={{paddingHorizontal:18,paddingBottom:50}}>
          {items.map(item=><Pressable key={item.title} accessibilityRole="button" onPress={()=>{setBody('');select(item)}}
            style={({pressed})=>[s.profileRow,{borderBottomWidth:StyleSheet.hairlineWidth,borderColor:c.line,opacity:pressed ? .6 : 1}]}>
            <Text style={[s.name,{color:c.ink,flex:1,paddingVertical:12}]}>{item.title.startsWith('expo ')?'Expo 及相关模块':item.title}</Text>
            <SymbolView name="chevron.right" size={14} tintColor={c.dim}/>
          </Pressable>)}
        </ScrollView>}
    </View>
  </Modal>;
}

export function Profile({ documents, groups, openWriting, deleted, navigate, resume, sample }) {
  const [notices,showNotices]=useState(false);
  const c = usePalette();
  const [automatic, setAutomatic] = useState(autoCorrect);
  function storage() {
    try {
      const d=localStorageInfo();
      const mb=n=>n<1048576?Math.ceil(n/1024)+' KB':(n/1048576).toFixed(1)+' MB';
      const rows=[['草稿和原图',d.draft],['已归档',d.saved],['回收站',d.trash],['临时校对稿',d.temporary],['识别缓存',d.cache]];
      Alert.alert('本机存储',rows.map(([name,n])=>name+'　'+mb(n)).join('\n')+
        '\n\n只清除可重新识别的缓存。保留未保存的修改和所需对照图。',[
        {text:'关闭',style:'cancel'},
        ...(d.clearable?[{text:'清理 '+mb(d.clearable),onPress:()=>{
          try{clearRecognition(d.removable);storage()}catch{Alert.alert('未能清理全部缓存')}
        }}]:[]),
      ]);
    } catch { Alert.alert('暂时无法读取存储明细') }
  }
  function correctionMode() {
    function choose(value) {
      try { setAutoCorrect(value); setAutomatic(value); }
      catch { Alert.alert('无法保存校对设置','请检查本机储存空间。'); }
    }
    Alert.alert('智能校对','自动改字会结合上下文和笔迹复核。选择「仅建议」可保留初读，自己决定改哪些字。下次提取时生效，已保存的文档不变。',[
      {text:'仅建议',onPress:()=>choose(false)},
      {text:'自动改字',onPress:()=>choose(true)},
      {text:'取消',style:'cancel'},
    ]);
  }
  const files = documents.filter(file=>!isRecovery(file));
  const bytes = files.reduce((sum,file)=>sum+(file.size || 0),0);
  const size = bytes<1048576 ? Math.ceil(bytes/1024)+' KB' : bytes<1073741824 ? (bytes/1048576).toFixed(1)+' MB' : (bytes/1073741824).toFixed(1)+' GB';
  function row(icon, label, detail, action) {
    return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityHint={detail}
      onPress={action} style={({pressed})=>[s.profileRow,{opacity:pressed ? .65 : 1}]}>
      <View style={[s.tile,{backgroundColor:c.tint}]}><SymbolView name={icon} size={19} tintColor={c.blue}/></View>
      <Text style={[s.name,{color:c.ink,flex:1}]}>{label}</Text>
      <Text style={[s.small,{color:c.dim}]}>{detail}</Text>
      <SymbolView name="chevron.right" size={14} tintColor={c.dim}/>
    </Pressable>;
  }
  return <ScrollView contentContainerStyle={{paddingHorizontal:18,paddingBottom:24}}>
    <Text style={[s.brand,{color:c.ink,marginTop:20,flex:0}]} accessibilityRole="header">我的</Text>
    <Pressable accessibilityRole="button" accessibilityLabel="最近文档" onPress={()=>navigate('home')}
      style={({pressed})=>[s.space,pressed && {opacity:.75}]}>
      <View style={[StyleSheet.absoluteFill,s.backdrop,{top:28,backgroundColor:c.tint}]} />
      <Image source={require('./assets/profile-cutout.png')} style={s.portrait}/>
      <View style={{gap:5}}>
        <Text style={[s.headingText,{color:c.ink}]}>本机文档</Text>
        <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={.8} style={[s.small,{color:c.blue}]}>{files.length} 份  ·  {size}</Text>
      </View>
      <View style={{position:'absolute',right:14,top:'55%'}}><SymbolView name="chevron.right" size={15} tintColor={c.blue}/></View>
    </Pressable>
    <View style={[s.stats,{backgroundColor:c.paper}]}>
      {kinds.slice(1).map((kind,i)=>{
        const n = files.filter(f=>formatOf(f)===kind).length;
        return <Pressable key={kind} accessibilityRole="button" accessibilityLabel={kind+'，'+n+' 份'}
          onPress={()=>navigate('home',kind)} style={({pressed})=>[s.stat,{borderLeftWidth:i?StyleSheet.hairlineWidth:0,borderColor:c.line,opacity:pressed ? .6:1}]}>
          <Text style={[s.headingText,{color:c.ink}]}>{n}</Text>
          <Text style={[s.small,{color:c.dim}]}>{kind}</Text>
        </Pressable>;
      })}
    </View>
    <Pressable accessibilityRole="button" accessibilityLabel="智能校对" accessibilityValue={{text:automatic?'自动改字':'仅建议'}}
      accessibilityHint="设置下次提取文字时是否自动改字" onPress={correctionMode}
      style={({pressed})=>[s.proof,pressed && {opacity:.75}]}>
      <View style={[StyleSheet.absoluteFill,s.backdrop,{top:12,backgroundColor:c.tint}]} />
      <Image accessible={false} source={require('./assets/proof-cat.png')} style={s.proofCat} />
      <View style={{flex:1,gap:4}}>
        <Text style={[s.name,{color:c.ink}]}>智能校对</Text>
        <Text style={[s.small,{color:c.blue}]}>{automatic?'自动改字，可对照初读':'仅给建议，手动确认改字'}</Text>
      </View>
      <SymbolView name="chevron.right" size={15} tintColor={c.blue}/>
    </Pressable>
    <View style={[s.group,{borderColor:c.line}]}>
      {!!groups.length && row('doc.on.doc','待完成草稿',groups.length+' 份',resume)}
      {row('folder','打开文稿','HTML / TXT',openWriting)}
      {row('doc.text.viewfinder','试扫样张','',sample)}
      {row('internaldrive','本机存储','查看和清理',storage)}
      {__DEV__ && row('timer','本次识别耗时','毫秒',()=>Alert.alert('最近五次处理',timings()))}
      {row('trash','回收站',deleted+' 份',()=>navigate('bin'))}
      {row('hand.raised','隐私与数据','如何处理',()=>showNotices('privacy'))}
      {row('doc.plaintext','第三方声明','组件与许可',()=>showNotices('licenses'))}
      {notices && <Notices privacy={notices==='privacy'} close={()=>showNotices(false)}/>}
    </View>
    <View style={[s.local,{marginTop:20,justifyContent:'center'}]}>
      <SymbolView name="lock.fill" size={13} tintColor={c.dim}/>
      <Text style={[s.small,{color:c.dim,flexShrink:1}]}>扫描和文字识别在本机完成</Text>
    </View>
  </ScrollView>;
}

function Drafts({groups,resume,more}) {
  const c = usePalette();
  const [open,setOpen] = useState(false);
  if (!groups.length) return null;
  return <View style={[s.drafts,{backgroundColor:c.paper,borderColor:c.line}]}>
    {(open ? groups : groups.slice(0,1)).map((group,i)=>
      <View key={group.pages[0].name} style={[s.draft,{borderColor:c.line,borderTopWidth:i?StyleSheet.hairlineWidth:0}]}>
        <Pressable accessibilityRole="button" onPress={()=>resume(i)} onLongPress={()=>more(i)}
          accessibilityLabel={'继续编辑，' + group.pages.length + ' 页'+(groups.length>1?'，'+group.title:'')}
          style={({pressed})=>[s.resume,pressed && {opacity:.65}]}>
          <View style={[s.thumbnail,{backgroundColor:c.primary}]}>
            <Image source={{uri:group.pages[0].uri}} style={[s.page,{borderColor:c.line}]} resizeMode="cover" />
          </View>
          <View style={s.info}>
            <Text style={[s.small,{color:c.blue,fontWeight:'600'}]}>待完成  ·  {group.pages.length} 页</Text>
            <Text numberOfLines={1} style={[s.name,{color:c.ink}]}>{group.title}</Text>
          </View>
        </Pressable>
        <Action icon="ellipsis" label={'草稿操作，'+group.title} onPress={()=>more(i)}/>
      </View>)}
    {groups.length>1 && <Action title={open?'收起草稿':'查看全部 '+groups.length+' 份草稿'}
      onPress={()=>setOpen(!open)} icon={open?'chevron.up':'chevron.down'}/>}
  </View>;
}

export default function Library({ documents, groups, resume, draftActions, format, setFormat, sample, capture, list, preview, more, share, saved, clearSaved, search, setSearch }) {
  const c = usePalette();
  const { width } = useWindowDimensions();
  const [alphabetical, setAlphabetical] = useState(false);
  const hasFiles = documents.length > 0;
  const query = search?.trim();
  const contents = useContents(documents, !!query);
  // OCR can split a word at a line break. Keep source offsets for jumping to it.
  const pattern = query && new RegExp(Array.from(query.replace(/\s/g,''),
    ch => ch.replace(/[.*+?^$()|[\]{}\\]/g,'\\$&')).join('\\s*'), 'iu');
  const excerpts = new Map();
  const visible = documents.filter(file => {
    if (format !== '全部' && formatOf(file) !== format) return false;
    if (!query) return true;
    const doc = contents?.entries.get(file);
    const match = passage(doc, pattern);
    if (match) excerpts.set(file,match);
    return match || pattern.test(titleOf(file)) || (doc?.title && pattern.test(doc.title));
  });
  if (alphabetical) visible.sort((a,b)=>titleOf(a).localeCompare(titleOf(b),'zh-CN',{numeric:true}));
  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(clearSaved, 6500);
    return () => clearTimeout(timer);
  }, [saved, clearSaved]);

  return <KeyboardAvoidingView style={{flex:1}} enabled={search !== null} behavior="padding">
    <View style={[s.top,width<360 && {paddingHorizontal:16,gap:7}]}>
      {search !== null ? <>
        <View style={[s.search, { backgroundColor: c.paper }]}>
          <SymbolView name="magnifyingglass" size={17} tintColor={c.dim} />
          <TextInput autoFocus={search === ''} maxLength={64} style={{ flex: 1, color: c.ink, fontSize: 16, minHeight: 44 }}
            placeholder="搜索文件名或正文" placeholderTextColor={c.dim} accessibilityLabel="搜索文件名或正文"
            clearButtonMode="while-editing" returnKeyType="search" autoCorrect={false}
            value={search} onChangeText={setSearch} />
        </View>
        <Action title="取消" onPress={() => setSearch(null)} />
      </> : <>
        <Image source={require('./assets/mascot.png')} style={{width:40,height:40,borderRadius:20}} />
        <Text accessibilityRole="header" adjustsFontSizeToFit numberOfLines={1} style={[s.brand,{color:c.ink}]}>扫描喵</Text>
        {hasFiles ? <Action icon="magnifyingglass" material label="搜索文档" onPress={()=>{clearSaved();setSearch('')}} /> :
          <View style={s.local}>
            <SymbolView name="lock.fill" size={13} tintColor={c.dim}/>
            <Text style={[s.small,{color:c.dim}]}>本机处理</Text>
          </View>}
      </>}
    </View>
    <FlatList ref={list} data={visible} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
      contentContainerStyle={s.list} keyExtractor={item => item.uri}
      ListHeaderComponent={<>
        {search === null ? <>
          <View style={s.cards}>
            <ScanCard title="拍照扫描" image={require('./assets/camera-cutout.png')} onPress={()=>capture(true)}
              hint="拍摄并新建扫描件" />
            <ScanCard title="相册导入" image={require('./assets/album-cutout.png')} onPress={()=>capture(false)}
              hint="选择一张或多张照片，新建扫描件" />
          </View>
          <Drafts groups={groups} resume={resume} more={draftActions}/>
        </> : <Text style={[s.small,{marginHorizontal:22,color:c.dim}]}>
          {contents?.failed ? contents.failed + ' 份文件无法读取正文，仅搜索文件名' : '搜索文件名、TXT、文稿和可搜索 PDF 的正文'}
        </Text>}
        <View style={s.heading}>
          <Text accessibilityRole="header" style={[s.headingText,{color:c.ink}]}>{query ? '搜索结果' : '最近文档'}</Text>
          {(hasFiles || !!query) && <Text style={[s.small,{color:c.dim,marginLeft:1}]}>{query && !contents ? '正在查找…' : visible.length + ' 份'}</Text>}
          {hasFiles && <Pressable accessibilityRole="button" accessibilityLabel={alphabetical?'改按时间排序':'改按名称排序'}
            onPress={()=>setAlphabetical(!alphabetical)} style={({pressed})=>[s.sort,pressed && {opacity:.55}]}>
            <Text style={[s.small,{color:c.blue}]}>{alphabetical?'名称':'时间'}</Text>
            <SymbolView name="arrow.up.arrow.down" size={14} tintColor={c.blue}/>
          </Pressable>}
        </View>
        {(hasFiles || format!=='全部') && <View style={s.filters}>
          {kinds.map(kind=><Pressable key={kind} accessibilityRole="button" accessibilityLabel={'筛选'+kind}
            accessibilityState={{selected:kind===format}} onPress={()=>setFormat(kind)}
            style={({pressed})=>[s.filter,pressed && {opacity:.7}]}>
            <View style={[s.option,kind===format && {backgroundColor:c.tint}]}>
              <Text maxFontSizeMultiplier={1.25} style={{fontSize:14,fontWeight:kind===format?'700':'500',
                color:kind===format?c.blue:c.dim}}>{kind}</Text>
            </View>
          </Pressable>)}
        </View>}
      </>}
      ListEmptyComponent={query && !contents ? null : <View style={s.empty}>
        {!hasFiles && !query && !groups.length && format==='全部' && <Pressable accessibilityRole="button" accessibilityLabel="试扫样张"
          onPress={sample} style={({pressed})=>[s.sample,{opacity:pressed ? .72:1}]}>
          <View style={[StyleSheet.absoluteFill,s.backdrop,{backgroundColor:c.paper,top:16}]}/>
          <Image source={require('./assets/sample.jpg')} style={[s.sampleImage,{borderColor:c.line}]} resizeMode="cover"/>
          <Text style={[s.name,{color:c.ink}]}>试扫样张</Text>
          <SymbolView name="chevron.right" size={15} tintColor={c.blue}/>
        </Pressable>}
        <Text style={[s.detail,{color:c.dim}]}>{query ? '没有找到匹配的文档，试试更短的关键词。' :
          format!=='全部' ? '还没有保存过这类文档' : '保存的 PDF、文稿和文字会出现在这里'}</Text>
        {format!=='全部' && <Action title="查看全部类型" onPress={()=>setFormat('全部')}/>}
      </View>}
        renderItem={({item}) => {
          const excerpt = excerpts.get(item);
          const pending = isRecovery(item);
          const detail = metadata(item);
          return <View style={[s.row,{ borderBottomColor:c.line }]}>
          <Pressable accessibilityRole="button" accessibilityLabel={(pending?'恢复 ':'预览 ') + titleOf(item) + (pending?'，'+detail:'')} accessibilityHint={excerpt && '定位到' + excerpt.hit}
            onPress={() => preview(item,excerpt?.range)} onLongPress={() => more(item)}
            style={({pressed}) => [s.item,{ opacity:pressed ? .55 : 1 }]}>
            <FileBadge file={item}/>
            <View style={s.info}>
              <Text style={[s.name,{color:c.ink}]} numberOfLines={2}>{titleOf(item)}</Text>
              {excerpt && <Text numberOfLines={2} style={{color:c.dim,fontSize:14,lineHeight:21}}>
                {excerpt.before.replace(/\s+/g,' ')}<Text style={{color:c.blue,backgroundColor:c.tint,fontWeight:'600'}}>{excerpt.hit.replace(/\s+/g,' ')}</Text>{excerpt.after.replace(/\s+/g,' ')}
              </Text>}
              <Text style={[s.small,{color:pending?c.warning:c.dim}]}>{detail}</Text>
            </View>
          </Pressable>
          <Action icon="ellipsis" label={'更多操作，' + titleOf(item) + (pending?'，'+detail:'')} onPress={() => more(item)} />
        </View>}} />
    {!!saved && search === null && <View style={[s.saved,{backgroundColor:c.tint}]}>
      {saved.undo ? <>
        <SymbolView name="checkmark.circle.fill" size={25} tintColor={c.blue} />
        <Text accessibilityLiveRegion="polite" style={[s.name,{color:c.ink,flex:1}]}>{saved.message}</Text>
        <Action title="撤销" onPress={saved.undo}/>
      </> : <>
        <Pressable accessibilityRole="button" accessibilityLiveRegion="polite"
          accessibilityLabel={saved.message+'，查看 '+titleOf(saved.file)} onPress={()=>preview(saved.file)}
          style={({pressed})=>({flex:1,flexDirection:'row',gap:7,alignItems:'center',minHeight:60,opacity:pressed?.65:1})}>
          <Image accessible={false} source={require('./assets/layout-cat.png')} style={{width:62,height:62,marginLeft:-9,marginTop:-10}}/>
          <View style={{flex:1,gap:2}}>
            <Text style={[s.name,{color:c.ink}]}>{saved.message}</Text>
            <Text numberOfLines={1} ellipsizeMode="middle" style={[s.small,{color:c.blue}]}>查看 {titleOf(saved.file)} ›</Text>
          </View>
        </Pressable>
        <Action title="分享" onPress={()=>share(saved.file)}/>
      </>}
    </View>}
  </KeyboardAvoidingView>;
}

const s = StyleSheet.create({
  top: { minHeight: 70, paddingHorizontal: 22, flexDirection:'row', alignItems:'center', gap:10 },
  brand: { fontSize: 25, fontWeight:'700', flex:1, letterSpacing:.4 },
  local: {flexDirection:'row',gap:5,alignItems:'center'},
  search: { flex:1, flexDirection:'row', gap:9, paddingHorizontal:14, borderRadius:22, alignItems:'center' },
  heading: { paddingHorizontal:21, marginTop:15, minHeight:44, flexDirection:'row', alignItems:'center', gap:9 },
  headingText: { fontSize:21, fontWeight:'700' },
  list: {paddingBottom:24},
  item: { flex:1, flexDirection:'row', alignItems:'center', gap:14, paddingVertical:13 },
  row: {flexDirection:'row',alignItems:'center',marginLeft:21,marginRight:12,borderBottomWidth:StyleSheet.hairlineWidth },
  info: { flex:1, gap:6 },
  name: { fontWeight:'600', fontSize:16, lineHeight:22 },
  small: { fontSize:13, lineHeight:18 },
  file: { borderRadius:9, borderTopRightRadius:0, width:43, height:53, justifyContent:'center', alignItems:'flex-start', paddingLeft:9, paddingTop:4, gap:4 },
  fold: { position:'absolute', top:0, right:0, borderRightWidth:12, borderBottomWidth:12, borderBottomLeftRadius:4 },
  rule: { width:18, height:3, borderRadius:2 },
  pdf: { fontSize:11, fontWeight:'800', marginTop:3 },
  drafts:{borderWidth:StyleSheet.hairlineWidth, marginHorizontal:18,borderRadius:19,marginTop:16},
  draft:{flexDirection:'row',alignItems:'center',paddingLeft:17,paddingRight:4},
  resume:{flex:1,flexDirection:'row',alignItems:'center',paddingVertical:12,gap:15},
  thumbnail:{width:40,height:52,borderRadius:5,transform:[{rotate:'5deg'}]},
  page:{width:40,height:52,borderRadius:4,borderWidth:StyleSheet.hairlineWidth,transform:[{rotate:'-10deg'},{translateX:-2}]},
  cards:{flexDirection:'row',paddingHorizontal:18,gap:14,paddingTop:6,paddingBottom:2},
  backdrop:{borderRadius:18,borderCurve:'continuous'},
  sort:{minHeight:44,marginLeft:'auto',flexDirection:'row',alignItems:'center',gap:4},
  filters:{marginHorizontal:18,flexDirection:'row',gap:5},
  filter:{flex:1,minHeight:44,justifyContent:'center'},
  option:{minHeight:34,alignItems:'center',justifyContent:'center',borderRadius:13},
  stats:{marginTop:12,flexDirection:'row',borderRadius:18,paddingVertical:13},
  stat:{flex:1,alignItems:'center',justifyContent:'center',gap:3,minHeight:48},
  proof:{flexDirection:'row',alignItems:'center',minHeight:90,paddingLeft:104,paddingRight:14,paddingTop:22,paddingBottom:10,gap:6},
  proofCat:{position:'absolute',bottom:0,left:6,width:90,height:90},
  group:{borderTopWidth:StyleSheet.hairlineWidth,marginTop:18,paddingTop:8},
  profileRow:{flexDirection:'row',alignItems:'center',gap:13,paddingHorizontal:4,minHeight:60},
  tile:{height:34,width:34,borderRadius:11,alignItems:'center',justifyContent:'center'},
  space:{minHeight:116,justifyContent:'center',paddingLeft:130,paddingRight:26,paddingTop:40,paddingBottom:12},
  portrait:{position:'absolute',left:8,bottom:0,width:116,height:116},
  empty:{alignItems:'center',paddingHorizontal:18,paddingTop:16},
  sample:{alignItems:'center',paddingTop:16,paddingLeft:106,paddingRight:22,gap:12,flexDirection:'row',minHeight:88},
  sampleImage:{width:58,height:76,position:'absolute',left:25,bottom:6,borderRadius:4,borderWidth:1,transform:[{rotate:'-9deg'}]},
  detail:{fontSize:14,lineHeight:22,marginTop:15,textAlign:'center'},
  note:{marginHorizontal:18,borderRadius:16,fontSize:14,lineHeight:22,padding:15,marginBottom:6},
  saved:{minHeight:58,borderRadius:20,gap:7,flexDirection:'row',alignItems:'center',marginHorizontal:18,paddingHorizontal:14},
});
