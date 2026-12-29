import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Alert, Image, Linking, Platform, Pressable, StyleSheet, Text, View,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { Asset } from 'expo-asset';
import { File, Paths } from 'expo-file-system';
import * as DocumentPicker from 'expo-document-picker';
import * as Picker from 'expo-image-picker';
import * as Sharing from 'expo-sharing';
import { WebView } from 'react-native-webview';
import makePdf from './pdf';
import html from './editor';
import TextReader from './TextReader';
import Typesetter from './Typesetter';
import ScanCamera, { jpeg } from './ScanCamera';
import { usePalette } from './UI';
import ScanBar from './ScanBar';
import { autoCorrect, checkPages, cleanTitle, commit, deletedFiles, deleteDocument, draftList, moveDocument, newDraft, discard, documents, exportPdf, formatOf, recognitionMode, recognitionSource, importPages, isManuscript, isRecovery, isText, loadDraft, protectedBoxes, publish, putPage, readManuscript, readPdfText, renameDocument, reopen, resumeScan, titleOf } from './documents';
import Library, { FileBadge, Profile, Bin } from './Library';
import Draft, { PageMenu } from './Draft';

const source = { html };

function remove(text, onPress) {
  Alert.alert('确认删除？', text, [
    { text: '取消', style: 'cancel' }, { text: '删除', style: 'destructive', onPress },
  ]);
}

function rename(current, save) {
  Alert.prompt('文档名称', '文件扩展名会自动保留', [
    { text: '取消', style: 'cancel' }, { text: '完成', onPress: value => {
      const name = cleanTitle(value || '');
      if (!name) return Alert.alert('请输入文档名称');
      if (name !== current) save(name);
    } },
  ], 'plain-text', current);
}

function Editor({ job, cancel, save, busy }) {
  const web = useRef(null);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const batch = job.assets?.length > 1;
  const more = batch && job.i + 1 < job.assets.length;
  useEffect(() => {
    if (loaded) return;
    const timeout = setTimeout(() => setFailed(true), 18000);
    return () => clearTimeout(timeout);
  }, [loaded]);
  function original(protectedInk) {
    if (!protectedInk) return save(job.image);
    Alert.alert('原图不含保护框', '存原图会丢弃裁边和签名保护。要保留签名保护，请返回并使用下方的保存按钮。', [
      {text:'返回调整',style:'cancel'}, {text:'仅存原图',style:'destructive',onPress:()=>save(job.image)},
    ]);
  }
  function receive({ nativeEvent }) {
    const { type, data, adjustments, another } = JSON.parse(nativeEvent.data);
    if (type === 'ready') {
      const button = job.protect ? '按保护框重读' : job.repair ? '确认保护范围并保存' : job.replace ? '完成调整' : more ? '加入并继续' : '加入文档';
      const continuous = job.auto !== undefined && !job.replace;
      web.current?.injectJavaScript('window.loadPhoto(...' + JSON.stringify([job.image,button,job.previous,continuous,job.focus]) + ')'+
        (job.protect||job.repair?'.then(()=>document.getElementById("protect").click())':'')+';true;');
    }
    if (type === 'loaded') {
      setLoaded(true);
      if(job.repair)Alert.alert('请重新核对签字和印章','本页调整记录损坏，已找回草稿里的保护框。请对照原迹确认范围，保存后再提取或导出。');
    }
    if (type === 'saveOriginal') return original(data);
    if (type === 'failed') setFailed(true);
    if (type === 'page' && data?.startsWith('/9j/')) {
      save(data, adjustments, another).finally(() =>
        web.current?.injectJavaScript("document.getElementById('next').disabled=document.getElementById('save').disabled=false;true;"));
    }
  }
  return <SafeAreaView style={s.edit}>
    <StatusBar style="light" />
    <View style={s.editBar}>
      <Pressable disabled={!!busy} accessibilityRole="button" onPress={cancel} hitSlop={12}><Text style={s.editLink}>取消</Text></Pressable>
      <Text style={s.editTitle}>{batch ? '调整 ' + (job.i+1) + ' / ' + job.assets.length : '扫描调整'}</Text>
      <Pressable disabled={job.protect||!!busy||(!loaded&&!failed)} accessibilityRole="button" onPress={()=>failed
        ? original(job.previous?.protectedBoxes?.length)
        : web.current?.injectJavaScript("post('saveOriginal',window.hasProtection());true;")} hitSlop={12}><Text style={s.editLink}>{job.protect?'':'存原图'}</Text></Pressable>
    </View>
    {failed ? <View style={s.center}><Text style={s.editLink}>校正暂不可用，可用原图或重新拍摄</Text></View> :
      <WebView ref={web} source={source} originWhitelist={['*']} incognito
        style={s.edit} scrollEnabled={false} bounces={false} automaticallyAdjustContentInsets={false}
        onMessage={receive} onError={() => setFailed(true)} onContentProcessDidTerminate={() => setFailed(true)} />}
    {!!busy && <View style={s.overlay}><ActivityIndicator size="large" color="white" /><Text style={s.editLink}>{busy}</Text></View>}
  </SafeAreaView>;
}

export default function Scanner() {
  const c = usePalette();
  const [draft, setDraft] = useState(loadDraft);
  const [pageMenu, setPageMenu] = useState(null);
  const { pages, others } = draft;
  const groups = draftList(draft);
  const [deleted, setDeleted] = useState(deletedFiles);
  const [format, setFormat] = useState('全部');
  const [index, select] = useState(() => Math.max(0,pages.length-1));
  const [library, setLibrary] = useState(documents);
  const [search, setSearch] = useState(null);
  const { tab } = useLocalSearchParams();
  const mine = tab === 'mine';
  const list = useRef(null);
  const [job, setJob] = useState(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [reading, setReading] = useState(null);
  const [busy, setBusy] = useState('');
  const [saved, setSaved] = useState(null);
  const clearSaved = useCallback(() => setSaved(null), []);
  const lock = useRef(false);
  const lastScan = useRef(null);
  const current = pages[index];
  const inDraft = !!current && tab === 'draft';
  const [automatic,setAutomatic]=useState(autoCorrect);

  function navigate(target, kind='全部') {
    if(target==='draft' && !inDraft)setAutomatic(autoCorrect());
    setFormat(kind);
    if (target === 'home') list.current?.scrollToOffset({offset:0,animated:true});
    clearSaved();
    setSearch(null);
    router.setParams({tab:target});
  }

  async function run(label, work) {
    if (lock.current) return;
    lock.current = true;
    setBusy(label);
    try { await work(); }
    catch (error) { Alert.alert('操作未完成', /^缺少第|^保护框/.test(error.message)?error.message:'请检查文件和可用空间后重试。已保存的文档仍在本机。'); }
    finally { lock.current = false; setBusy(''); }
  }

  async function openPhoto(assets, i, fresh) {
    setJob({ image: await jpeg(assets[i].uri), assets, i, fresh });
  }

  function capture(camera, replace, fresh = !inDraft) {
    setSaved(null);
    run(camera ? '正在打开相机…' : '正在读取照片…', async () => {
      if (camera && !(await Picker.requestCameraPermissionsAsync()).granted) {
        Alert.alert('需要相机权限', '请允许使用相机，或从相册选择照片。', [
          { text: '取消', style: 'cancel' },
          { text: '从相册选择', onPress: () => capture(false,replace,fresh) },
          { text: '打开设置', onPress: () => Linking.openSettings() },
        ]);
        return;
      }
      if (camera === true) {
        setCameraOpen({ replace, fresh });
        return;
      }
      const result = camera ? await Picker.launchCameraAsync({ mediaTypes: ['images'], quality: 1 }) :
        await Picker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1,
          allowsMultipleSelection: !replace, orderedSelection: !replace, selectionLimit: replace ? 1 : 0 });
      if (result.canceled || !result.assets?.length) return;
      if (replace) setJob({ image: await jpeg(result.assets[0].uri), replace });
      else await openPhoto(result.assets, 0, fresh);
    });
  }

  function sample() {
    run('正在打开样张…', async () => {
      const asset = await Asset.fromModule(require('./assets/sample.jpg')).downloadAsync();
      setJob({ image: await new File(asset.localUri).base64(), fresh:true });
    });
  }

  function openWriting() {
    run('正在打开文稿…', async () => {
      const result = await DocumentPicker.getDocumentAsync({
        type:['text/plain','text/html'], copyToCacheDirectory:true,
      });
      if (result.canceled) return;
      const asset = result.assets[0];
      const file = new File(asset.uri);
      try {
        const title = cleanTitle(asset.name) || '导入文稿';
        const manuscript = /\.txt$/i.test(asset.name) ? {text:await file.text()} : await readManuscript(file);
        if (!manuscript.text.trim() && !manuscript.title?.trim() && !manuscript.figures?.length) return Alert.alert('没有可编辑的文字或插图');
        setReading({ title, manuscript });
      } catch {
        Alert.alert('无法读取文稿', '请选择扫描喵保存的网页文稿或 UTF-8 编码的 TXT 文件。');
      } finally {
        if (file.uri.startsWith(Paths.cache.uri.replace(/\/?$/, '/') + 'DocumentPicker/') && file.exists) file.delete();
      }
    });
  }

  async function savePage(image, raw, replace, adjustments, pattern, fresh) {
    const next = await putPage(fresh ? newDraft(draft) : draft, image, raw, replace, adjustments);
    if (!replace) lastScan.current = pattern && { file:next.pages.at(-1).name, pattern };
    setDraft(next);
    select(replace ? pages.indexOf(replace) : next.pages.length-1);
    navigate('draft');
  }

  async function cameraPage(image, auto, pattern, batch, scan, focus) {
    const { replace, fresh } = cameraOpen;
    if (batch && !replace && scan?.data?.startsWith('/9j/') && scan.adjustments?.corners) {
      try {
        await savePage(scan.data, image, null, scan.adjustments, pattern, fresh);
        if (fresh) setCameraOpen(prev => prev && {...prev, fresh:false});
        return true;
      } catch {
        Alert.alert('本页未加入草稿', '前面已保存的页面仍在。请检查可用空间，在调整页重试。');
      }
    }
    setCameraOpen(false);
    setJob({ image, auto, pattern, batch, replace, fresh, focus:scan?.small ? null : focus,
      previous:scan?.small ? scan.adjustments : undefined });
  }

  function addPage(image, adjustments, another) {
    return run('正在保存页面…', async () => {
      const { replace, assets, i } = job;
      await savePage(image, job.image, replace, adjustments, job.pattern, job.fresh);
      setJob(null);
      if (replace) discard(replace);
      if (another && job.auto !== undefined && !replace) setCameraOpen({ auto:job.auto, batch:job.batch });
      if (assets && i+1 < assets.length) await openPhoto(assets, i+1);
    });
  }

  function cancelEdit() {
    if (lock.current) return;
    if (!job.assets || job.i+1 === job.assets.length) return setJob(null);
    Alert.alert('结束本次导入？', '已经加入的页面会保留在草稿中。', [
      { text:'继续调整', style:'cancel' },
      { text:'跳过这张', onPress:() => run('正在读下一张…', () => openPhoto(job.assets,job.i+1, job.fresh)) },
      { text:'结束导入', onPress:() => setJob(null) },
    ]);
  }

  function readDraft(autoLayout) {
    const open = (part,title) => {
      try { checkPages(part); }
      catch(error){return Alert.alert('请先检查原稿',error.message)}
      setReading({pages:part,title,autoLayout,automatic,color:recognitionMode(part)});
    };
    if (pages.length === 1) return open(pages,draft.title);
    Alert.alert(autoLayout?'排版成页':'提取文字', autoLayout?'在本机识别后自动排成可编辑的 A4 文稿':'在本机识别简体中文和英文', [
      { text: '当前页', onPress: () => open([current],draft.title + ' 第' + (index+1) + '页') },
      { text: '全部 ' + pages.length + ' 页', onPress: () => open(pages,draft.title) },
      { text: '取消', style: 'cancel' },
    ]);
  }

  function pageActions(i) {
    const page = pages[i];
    const whole = recognitionMode([page]);
    select(i);
    const move = to => run('正在调整顺序…', () => {
      const next = pages.slice();
      next.splice(to,0,...next.splice(i,1));
      setDraft(commit(next, draft.title, others));
      select(to);
    });
    setPageMenu({ page, index:i, title:draft.title, items:[
      recognitionSource(page,true).projection && { icon:'text.viewfinder', text:whole?'按自动裁边范围提取':'按整张原图提取', onPress:() =>
        setReading({pages:[page],automatic,color:!whole,title:draft.title+' 第'+(i+1)+'页'}) },
      { icon:'camera', text: '重拍本页', onPress: () => capture(true,page) },
      i > 0 && { icon:'arrow.left', text: '前移一页', onPress: () => move(i-1) },
      i+1 < pages.length && { icon:'arrow.right', text: '后移一页', onPress: () => move(i+1) },
      { icon:'trash', text: '删除当前页', style:'destructive', onPress: () => remove('删除第 ' + (i+1) + ' 页及其原图和调整记录，不可恢复。相册原图不受影响。', () =>
        run('正在移除…', () => {
          const remaining = pages.filter(p => p !== page);
          setDraft(commit(remaining, draft.title, others));
          select(Math.max(0,i-1));
          if (!remaining.length) navigate('home');
          discard(page);
        })) },
    ].filter(Boolean) });
  }

  function share(file) {
    run('正在打开分享…', () => Sharing.shareAsync(file.uri, {
      UTI: isManuscript(file) ? 'public.html' : isText(file) ? 'public.utf8-plain-text' : file.name.endsWith('.pdf') ? 'com.adobe.pdf' : 'public.jpeg',
    }));
  }

  function preview(file,range) {
    run('正在打开…', async () => {
      const restored = isRecovery(file) ? file : null;
      if (isManuscript(file)) {
        const doc=await readManuscript(file);
        const scan=restored && await resumeScan(file,groups.flatMap(group => group.pages),doc.text);
        setReading({ manuscript:{ ...doc, saved:!restored, range:range || scan?.range, compare:scan?.compare,
          view:range ? undefined : scan?.view },
          title:titleOf(file), restored, scan });
      }
      else if (isText(file)) {
        const initial = await file.text();
        const scan = restored && await resumeScan(file,groups.flatMap(group => group.pages),initial);
        setReading({ initial, title:titleOf(file), range, restored, scan, automatic:scan?.automatic, pages:scan?.pages });
      }
      else if (range) setReading({ initial:await readPdfText(file), title:titleOf(file), range });
      else await File.preview(file);
    });
  }

  function chooseDraft(title, action) {
    setPageMenu({ title, detail:groups.length+' 份待完成', items:groups.map((group, i) => ({
      key:group.pages[0].name, text:group.title+' · '+group.pages.length+' 页', thumbnail:group.pages[0].uri,
      onPress:()=>action(i),
    })) });
  }

  function resume(i=0) {
    if (!i) return navigate('draft');
    run('正在打开草稿…', () => {
      const group = groups[i];
      setDraft(commit(group.pages, group.title, groups.filter(item => item !== group)));
      select(group.pages.length-1);
      navigate('draft');
    });
  }

  function draftActions(i) {
    const group = groups[i];
    setPageMenu({
      title:group.title, detail:'待完成 · '+group.pages.length+' 页',
      badge:<Image source={{uri:group.pages[0].uri}} style={{width:36,height:48,borderRadius:5}}/>,
      items:[
        { icon:'pencil', text:'继续编辑', onPress:()=>resume(i) },
        { icon:'trash', text:'删除整份草稿', style:'destructive', onPress:()=>discardDraft(i) },
      ],
    });
  }

  function discardDraft(i) {
    const group = groups[i];
    remove('删除「'+group.title+'」的全部 '+group.pages.length+' 页及调整记录？此操作无法撤销。已保存的文档不受影响。', () =>
      run('正在移除…', () => {
        const [first,...rest] = groups.filter(item => item !== group);
        setDraft(commit(first?.pages || [], first?.title || '', rest));
        if (!i) select(Math.max(0,(first?.pages.length || 0)-1));
        group.pages.forEach(discard);
      }));
  }

  function moveFile(file, restore=false) {
    run(restore?'正在恢复…':'正在移到回收站…', async () => {
      const moved = await moveDocument(file, restore);
      setDeleted(deletedFiles());
      setLibrary(documents());
      if (restore) {
        navigate('home');
        setSaved({ message:'已恢复到本机', file:moved });
      } else {
        setSearch(null);
        setSaved({ message:'已移到回收站', undo:()=>moveFile(moved,true) });
      }
    });
  }

  function permanentlyDelete(file) {
    remove('永久删除「' + file.name + '」？此操作无法撤销。', () =>
      run('正在删除…', () => {
        deleteDocument(file);
        setDeleted(deletedFiles());
        setLibrary(documents());
      }));
  }

  function archiveActions(file) {
    clearSaved();
    const kind = formatOf(file);
    const title = titleOf(file);
    const pending = isRecovery(file);
    const pdf = kind === 'PDF';
    const edit = group => run('正在复制页面…', async () => {
      const target = group ? {...group, others:groups.filter(item=>item!==group)} : newDraft(draft,title);
      setDraft(await importPages(target,file));
      select(target.pages.length);
      navigate('draft');
    });
    setPageMenu({ title, detail:pending ? '暂存 · '+kind : kind, badge:<FileBadge file={file} inMenu/>, items:[
      { icon:'square.and.arrow.up', text:'分享 '+kind, onPress:() => share(file) },
      pdf && { icon:'text.viewfinder', text:'提取 PDF 文字', onPress:() => run('正在读取文档…', async () => {
        const initial = await readPdfText(file);
        setReading(initial ? { initial, title } : { pages:await makePdf.archivedPages(file), title });
      }) },
      pdf && { icon:'doc.on.doc', text:'编辑副本', onPress:() => edit() },
      pdf && !!pages.length && { icon:'doc.badge.plus', text:'追加到草稿', onPress:() =>
        chooseDraft('选择要追加的草稿', i=>edit(groups[i])) },
      pending && { icon:'folder', text:'保存到最近文档', onPress:() => run('正在保存…', async () => {
        await renameDocument(file,title);
        setLibrary(documents());
      }) },
      Platform.OS === 'ios' && !pending && { icon:'pencil', text:'重命名', onPress:() => rename(title, name =>
        run('正在更名…', async () => { await renameDocument(file,name); setLibrary(documents()); })) },
      { icon:'trash', text:pending?'删除暂存':'移到回收站', style:'destructive',
        onPress:() => pending ? permanentlyDelete(file) : moveFile(file) },
    ].filter(Boolean) });
  }

  function savePdf() {
    let count;
    try {checkPages(pages);count=pages.reduce((n,p)=>n+protectedBoxes(p).length,0)}
    catch(error){return Alert.alert('无法保存扫描件', /^缺少第|^保护框/.test(error.message)?error.message:'请检查保护框和原稿。')}
    Alert.alert('扫描 PDF · '+pages.length+' 页',
      '保存当前画面，没有可搜索文字层。'+(count?'其中 '+count+' 处受保护的原迹仍然可见。':'')+
      '仅存成品会移除此草稿、原片及调整记录。',[
      {text:'取消',style:'cancel'},
      {text:'保留草稿并保存',onPress:()=>writePdf(true)},
      {text:'仅存成品',onPress:()=>writePdf(false)},
    ]);
  }
  function writePdf(keep) {
    run('正在生成 PDF…', async () => {
      const output = await exportPdf(draft);
      setLibrary(documents());
      if(!keep)setDraft(commit([], '', others));
      select(0);
      navigate('home');
      setSaved({ message:'PDF 已保存', file:output });
      if(!keep)for (const page of pages) discard(page);
    });
  }
  if (cameraOpen) return <ScanCamera startAuto={cameraOpen.auto} startBatch={cameraOpen.batch}
    pageCount={cameraOpen.fresh ? 0 : pages.length} replace={!!cameraOpen.replace} finish={cameraPage}
    previousPattern={!cameraOpen.fresh && !cameraOpen.replace && lastScan.current?.file === pages.at(-1)?.name ? lastScan.current?.pattern : undefined}
    close={() => setCameraOpen(false)}
    systemCamera={() => { setCameraOpen(false); capture('system',cameraOpen.replace,cameraOpen.fresh); }} />;
  function closeReader() {
    setReading(null);
    setLibrary(documents());
  }
  if (reading?.manuscript) return <Typesetter name={reading.title} manuscript={reading.manuscript} restored={reading.restored}
    references={reading.scan?.references} pages={reading.scan?.pages} color={reading.scan?.color}
    areas={reading.scan?.areas} skipped={reading.scan?.skipped}
    refresh={() => setLibrary(documents())} close={closeReader} />;
  const whole = reading?.color ?? reading?.scan?.color;
  if (reading) return <TextReader automatic={reading.automatic} pages={reading.pages} autoLayout={reading.autoLayout} initial={reading.initial} restored={reading.restored} scan={reading.scan} range={reading.range} close={closeReader} color={whole}
    Editor={Editor} replaceProtected={async (old,scan,raw,settings,checkpoint) => {
      const group=groups.find(g=>g.pages.includes(old));
      if(!group)throw Error('未找到本页所属草稿。');
      const next=await putPage(draft,scan,raw,old,settings,checkpoint);
      const replacement=draftList(next)[groups.indexOf(group)].pages[group.pages.indexOf(old)];
      setDraft(next);
      setReading(prev=>({...prev,pages:prev.pages.map(page=>page===old?replacement:page)}));
      try { discard(old); }
      catch { Alert.alert('新页已保存','旧页未完全清理，本机可能仍有旧副本。'); }
      return replacement;
    }}
    name={reading.title} refresh={() => setLibrary(documents())} share={share}
    save={async (value,refs) => {
      if(refs) checkPages(reading.pages);
      const content = refs ? await makePdf(reading.pages,value,refs,reading.pages.map(protectedBoxes),
        reading.pages.map(page=>recognitionSource(page,whole).projection)) : value;
      const file = await publish(reading.title, content);
      setLibrary(documents());
      return file;
    }} />;
  if (job) return <Editor key={job.i ?? 'single'} job={job} cancel={cancelEdit} save={addPage} busy={busy} />;

  const showBar = !inDraft && tab !== 'bin' && search === null;
  return <SafeAreaView edges={showBar ? ['top','left','right'] : undefined} style={[s.screen, { backgroundColor:inDraft ? c.paper : c.surface }]}>
    <StatusBar style={c.dark ? 'light':'dark'} />
    <View style={s.screen} accessibilityElementsHidden={!!pageMenu}
      importantForAccessibility={pageMenu ? 'no-hide-descendants' : 'auto'}>
      <View style={s.container}>
        {mine ? <Profile documents={library} groups={groups} openWriting={openWriting} deleted={deleted.length}
          navigate={navigate} resume={()=>groups.length===1 ? resume() : chooseDraft('继续编辑草稿',resume)} sample={sample} /> : tab === 'bin' ?
          <Bin files={deleted} back={()=>navigate('mine')} restore={file=>moveFile(file,true)} remove={permanentlyDelete}/> : inDraft ? <Draft draft={draft} automatic={automatic} setAutomatic={setAutomatic} index={index} select={select} back={() => navigate('home')}
          rename={() => rename(draft.title, title => run('正在更名…',() => setDraft(commit(pages,title,others))))}
          more={pageActions} read={readDraft} addCamera={()=>capture(true)} addPhotos={()=>capture(false)} savePdf={savePdf} share={() => share(current)}
          preview={() => run('正在打开…', () => Platform.OS === 'ios' ? File.preview(pages,{initialIndex:index}) : File.preview(current))}
          edit={() => run('正在打开原图…', async () => setJob(await reopen(current)))} /> :
          <Library key={search === null ? 'home' : 'search'} documents={library} groups={groups}
            resume={resume} draftActions={draftActions} sample={sample} capture={capture} list={list}
            more={archiveActions} share={share} saved={saved} clearSaved={clearSaved} search={search} setSearch={setSearch}
            format={format} setFormat={setFormat} preview={preview} />}
      </View>
      {showBar && <ScanBar capture={capture} mine={mine} navigate={navigate} />}
    </View>
    {pageMenu && <PageMenu {...pageMenu} close={() => setPageMenu(null)} />}
    {!!busy && <View style={[s.overlay,{ backgroundColor: c.paper+'E6' }]}>
      {busy==='正在读取照片…' && <Image source={require('./assets/album-cutout.png')} style={{width:112,height:112,borderRadius:24}} />}
      <ActivityIndicator size="large" color={c.blue} /><Text style={{color:c.ink}}>{busy}</Text>
    </View>}
  </SafeAreaView>;
}


const s = StyleSheet.create({
  screen:{ flex:1 },
  container:{ flex:1, width:'100%', maxWidth:720, alignSelf:'center' },
  edit:{ flex:1, backgroundColor:'#0B1221' },
  editBar:{ minHeight:54, paddingHorizontal:22, flexDirection:'row', alignItems:'center', justifyContent:'space-between' },
  editLink:{ color:'#B9E5FF', fontSize:16 },
  editTitle:{ color:'white', fontWeight:'600', fontSize:17 },
  center:{ flex:1, alignItems:'center', justifyContent:'center' },
  overlay:{ ...StyleSheet.absoluteFill, gap:15, backgroundColor:'#0B1221D9', alignItems:'center', justifyContent:'center' },
});
