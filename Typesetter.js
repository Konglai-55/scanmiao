import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, KeyboardAvoidingView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import RegionReview from './RegionReview';
import { WebView } from 'react-native-webview';
import { File, Paths, Directory } from 'expo-file-system';
import { Asset } from 'expo-asset';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import makePdf from './pdf';
import { cleanTitle, editable, editBackup, proofPage, publish, writeBase64 } from './documents';
import { Action, usePalette } from './UI';

async function shareCopy(name, type, content, pages) {
  const folder = new Directory(Paths.cache, 'paper-out-' + Date.now());
  folder.create();
  let pdf;
  try {
    const file = new File(folder, name + '.' + (type === 'browser' ? 'html' : type));
    if (type === 'pdf') {
      const result = await Print.printToFileAsync({ html:content, width:595, height:842, margins:{top:0,bottom:0,left:0,right:0} });
      pdf = new File(result.uri);
      if (result.numberOfPages !== pages) throw Error('Pagination changed');
      await makePdf.validate(await pdf.bytes(),pages);
      await pdf.move(file);
    } else if (type === 'docx') {
      await writeBase64(file,content);
      // zipXml writes a single-disk ZIP with no trailing comment.
      const bytes=await file.bytes();
      const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
      const end=bytes.length-22;
      if(end<4 || view.getUint32(0,true)!==0x04034b50 ||
        view.getUint32(end,true)!==0x06054b50 || !view.getUint16(end+10,true) ||
        view.getUint32(end+12,true)+view.getUint32(end+16,true)!==end)throw Error('Incomplete Word document');
    } else {
      await file.write(content);
      if(await file.text()!==content)throw Error('Incomplete text file');
    }
    const options = type === 'docx'
      ? { mimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }
      : { UTI:type === 'pdf' ? 'com.adobe.pdf' : type==='txt' ? 'public.utf8-plain-text' : 'public.html' };
    await Sharing.shareAsync(file.uri, options);
  } finally {
    if (pdf?.exists) pdf.delete();
    if (folder.exists) folder.delete();
  }
}

export default function Typesetter({ name, text, WordReview, priority, manuscript, references=manuscript?.originals, pages:scanPages, color, restored, refresh, close, onScanSaved, skipped, areas }) {
  const c = usePalette();
  const web = useRef(null);
  const template = useRef('');
  const lock = useRef(false);
  const latest = useRef(null);
  const fromScan = !!onScanSaved;
  const savedScan = useRef(null);
  const [backup] = useState(()=>editBackup(name,'.html',restored,color));
  const backupFailed = useRef(false);
  const [attempt,setAttempt] = useState(0);
  const [source, setSource] = useState(null);
  const [error, setError] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [inspecting,inspect] = useState(false);
  const [checking,check] = useState(null);
  useEffect(() => {
    let active=true;
    async function open() {
      if (!template.current) {
        const asset = await Asset.fromModule(require('./public/edit.html')).downloadAsync();
        template.current = await new File(asset.localUri).text();
      }
      const initial = latest.current || { text, ...manuscript, name, resumed:!!restored,
        scanRows:references?.map((ref,i)=>ref?.uri ? i : null) };
      const scanHints=references?.map((ref,i)=>ref?.terms?.map(p=>({
        at:p.at,char:p.char,
        review:fromScan && !!ref.uri && p.choices?.length===1 && /^[\u3400-\u9fff]{1,10}$/.test(p.char) &&
          /^[\u3400-\u9fff]{1,10}$/.test(p.choices[0]) && priority?.[i]?.some(m=>m.p===p),
      })));
      const scanMap=references?.map(ref=>{
        if (!ref?.boxes) return null;
        const { page,boxes,stops,layout,ink,aspect,vertical }=ref;
        return { page,boxes,stops,layout,ink,aspect,vertical };
      });
      const figures=initial.figures ?? references?.flatMap((ref,row)=>ref?.figures?.map(f=>({...f,row,page:ref.page}))||[]);
      if (active) setSource({ html:editable(template.current, {...initial,originals:undefined,figures,scanMap,scanCount:scanPages?.length,scanHints,fromScan,skipped,areaCount:areas?.length}) });
    }
    open().catch(() => { if (active) setError(true); });
    return ()=>{active=false};
  }, [manuscript, name, text, references, scanPages, restored, attempt, fromScan, skipped, areas, priority]);

  function reopen() {
    setSource(null);
    setLoaded(false);
    setError(false);
    setAttempt(n=>n+1);
  }

  useEffect(() => {
    if (loaded) return;
    const id = setTimeout(() => setError(true), 16000);
    return () => clearTimeout(id);
  }, [loaded,attempt]);

  function complete(saved, note) {
    web.current?.injectJavaScript('window.complete(...' + JSON.stringify([saved,note]) + ');true;');
  }

  // Discarding a later edit must still return the last successfully saved body.
  function finish(range) {
    close(savedScan.current,range ?? savedScan.current?.range);
  }

  async function handle(data, leave = false) {
    if (data.type === 'figurePage') {
      const file=Number.isInteger(data.page) && scanPages?.[data.page];
      let uri=null;
      try {
        if (file) uri='data:image/jpeg;base64,'+await proofPage(file,color).base64();
      } catch { /* The scan may no longer be available. */ }
      const turn=references?.find(r=>r?.page===data.page && r.turn)?.turn;
      web.current?.injectJavaScript('window.showFigurePage('+JSON.stringify([data.page,uri,turn])+');true;');
      return;
    }
    // Full pages and proof strips stay out of ordinary exports.
    if (data.type === 'scanRow') {
      const ref = Number.isInteger(data.index) && references?.[data.index];
      if (ref?.uri) {
        const {uri,page,sourceRow,stops,boxes} = ref;
        web.current?.injectJavaScript('window.showScan(' + data.index + ',' +
          JSON.stringify({uri,page,sourceRow,stops,boxes}) + ');true;');
      }
      return;
    }
    if (lock.current) return;
    if (data.type==='reviewWords' && fromScan && WordReview) {
      // Keep the draft, layout mode and unsaved changes mounted under the review.
      const rows=references.map(()=>''), terms=[];
      for (const {key,row,indices} of data.lines) {
        const ref=references[key];
        if (!ref?.uri) continue;
        rows[key]=row;
        for (const k of indices) {
          const p=ref.terms?.[k];
          if (p && row.startsWith(p.char,p.at) && priority[key]?.some(m=>m.p===p)) terms.push({p,i:key});
        }
      }
      if (terms.length) check({rows,terms,originalRows:text.split('\n')});
      return;
    }
    if (data.type === 'inspect' && areas?.length) return inspect(data.ink || []);
    if (data.type === 'loaded') return setLoaded(true);
    if (data.type === 'checkpoint') {
      const position={range:data.range,view:data.view,compare:data.compare};
      latest.current={...data.doc,...position,scanRows:data.scanRows,recovered:true};
      const refs=data.scanRows?.map(i=>Number.isInteger(i)?references?.[i]:null);
      const failed=!backup.write(editable(template.current,data.doc),scanPages,refs,position);
      if (failed && !backupFailed.current) web.current?.injectJavaScript("message('暂存失败，请及时保存或复制文字');true;");
      backupFailed.current=failed;
      return;
    }
    if (data.type === 'back') {
      if (!data.changed) return finish(data.range);
      if(data.warning)return Alert.alert('原迹不完整',data.warning+'返回后将保留已写入的临时稿。',[
        {text:'继续编辑',style:'cancel'},
        {text:'返回',onPress:()=>finish(data.range)},
      ]);
      const note = fromScan && data.doc.text.trim()
        ? '正文会同步到校对页，排版保存在「最近文档」。扫描图片会保留。'
        : '保存到「最近文档」后可以继续编辑，原文保留。';
      return Alert.alert('保存排版后的文稿？', note, [
        { text:'继续编辑', style:'cancel' },
        { text:'保存并返回', onPress:() => handle({ ...data,type:'save' },true) },
        { text:'放弃修改', style:'destructive', onPress:()=>{backup.clear();finish();} },
      ]);
    }
    const { type, doc, html, base64, pages } = data;
    if (type==='companion') {
      return Alert.alert('对照稿会包含原行图片', '改过的字和隐去的内容仍可能在图片中看到。只需要文字和排版时，请用「保存文稿」。', [
        {text:'取消',style:'cancel',onPress:()=>complete(false,'')},
        {text:'继续导出',onPress:()=>{
          const originals=data.scanRows.map(i=>{
            const ref=references?.[i];
            if (!ref) return null;
            const {uri,page,sourceRow,boxes,stops,terms=[]}=ref;
            return {uri,page,sourceRow,boxes,stops,terms:terms.map(({at,char})=>({at,char}))};
          });
          return handle({type:'browser',doc:{...doc,originals}});
        }},
      ]);
    }
    if (!doc || !['save','pdf','browser','docx','txt'].includes(type)) return;
    lock.current = true;
    try {
      const title = cleanTitle(doc.name || name || '') || '扫描喵文稿';
      if(type!=='txt' && doc.missingArt?.length)throw Error('Missing original artwork');
      const content = type==='txt' ? doc.text : type === 'pdf' ? html : type === 'docx' ? base64 : editable(template.current,doc);
      if (type === 'save') {
        if (!doc.text.trim() && !doc.title.trim() && !doc.figures?.length) throw Error('Empty');
        await publish(title,content,'.html');
        backup.clear();
        const editableDoc={...doc,figures:data.figures};
        latest.current={...editableDoc,scanRows:data.scanRows,saved:true};
        const sync=fromScan && (!!doc.text.trim() || !!doc.figures?.some(f=>f.kind==='signature'));
        if (sync) {
          savedScan.current={doc:editableDoc,scanRows:data.scanRows,range:data.range};
          onScanSaved();
        }
        refresh();
        complete(true,sync?'已保存，返回后可继续校对正文':'文稿已保存到「最近文档」');
        if (leave) finish();
      } else {
        await shareCopy(doc.originals ? title+'-含原图对照稿' : title,type,content,pages);
        complete(false,'');
      }
    } catch {
      complete(false,'');
      Alert.alert(type === 'pdf' ? 'PDF 未能按预览分页导出' : type === 'docx' ? '未能导出 Word 文档' : '未能保存或分享文稿',
        '本次编辑仍在，请检查存储空间，或先保存可编辑的文稿。');
    } finally { lock.current = false; }
  }

  function applyWords(selected) {
    const edits=selected.map(({i,p,to,linked})=>({key:i,at:p.at,char:p.char,to,linked}));
    web.current?.injectJavaScript('window.applyWords('+JSON.stringify(edits)+');true;');
    check(null);
  }

  return <SafeAreaView style={{flex:1,backgroundColor:c.surface}}>
    <KeyboardAvoidingView style={{ flex:1 }} behavior="padding" aria-hidden={!!inspecting || !!checking}>
      {error ? <View style={{flex:1,alignItems:'center',justifyContent:'center',gap:20}}>
        <Text style={{color:c.ink}}>暂时无法打开排版编辑器</Text>
        <Action title="重新打开" primary onPress={reopen} />
        <Action title="返回" onPress={()=>finish()} />
      </View> : source ? <WebView ref={web} source={source} originWhitelist={['*']} incognito
        style={{flex:1,backgroundColor:c.surface}} automaticallyAdjustContentInsets={false}
        bounces={false} onError={() => setError(true)} onContentProcessDidTerminate={() => attempt ? setError(true) : reopen()}
        onMessage={event => handle(JSON.parse(event.nativeEvent.data))} /> :
        <ActivityIndicator style={{flex:1}} color={c.blue}/>}
    </KeyboardAvoidingView>
    {checking && <View style={{position:'absolute',top:0,left:0,right:0,bottom:0,backgroundColor:c.paper}}>
      <WordReview {...checking} references={references} multi={scanPages?.length>1} close={()=>check(null)} apply={applyWords}/>
    </View>}
    {inspecting && <RegionReview areas={areas} pages={scanPages} color={color} figures={inspecting} references={references || []}
      close={()=>inspect(false)} jump={(i,after)=>web.current?.injectJavaScript('window.locateArea('+i+','+after+');true;')} />}
  </SafeAreaView>;
}
