/* global __dirname */
// Run with Node after changing the scan WebView, desktop editor or OCR bundle.
const fs=require('node:fs');
const path=require('node:path');
const file=name=>path.join(__dirname,'..',name);
const read=name=>fs.readFileSync(file(name),'utf8');
const inline=html=>JSON.stringify(html).replaceAll('<','\\u003c');
const scanner=require('../editor')
  .replace('</style>','button,input{cursor:pointer}#status{max-width:668px;width:calc(100% - 32px);margin:auto}</style>')
  .replace('</head>',()=>'<!-- '+read('vendor/scanic-LICENSE.txt')+' -->\n</head>');
const p3=process.argv.includes('--p4')?'P4':process.argv.includes('--p3')?'P3':null;
if(!p3)fs.writeFileSync(file('public/scan.html'),scanner);

// srcdoc in a file:// document has an opaque origin. The receiver checks
// the sending frame itself. No frame in this file loads a network URL.
const ocr=read(p3?`../${p3}-双模型/vendor/ocr.html`:'vendor/ocr.html').replace('parent.postMessage(message,location.origin)',"parent.postMessage(message,'*')");
const edit=read('public/edit.html');
const shell=edit
  .replace("script-src 'unsafe-inline' 'self';","script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:; connect-src blob:; worker-src blob:;")
  .replace(/const local=!native.*;/,'const local=true;')
  .replace(/ for\(const file of \['differences','image-import'\]\)\{[^}]*\}/,'');
if(!shell.includes('const local=true;')||shell.includes("script.src='/'+file"))throw Error('Check desktop template');
const desktop=shell
  .replace(/const template=.*;/,()=> 'const template='+inline(edit)+';')
  .replace(/<\/body>(?=\s*<\/html>\s*$)/,()=>[
    '<script id="offlineScan" type="application/json">'+inline(scanner)+'</script>',
    '<script id="samplePhoto" type="application/octet-stream">'+fs.readFileSync(file('assets/sample.jpg'),'base64')+'</script>',
    '<script id="offlineOcr" type="application/json">'+inline(ocr)+'</script>',
    '<script>'+read('public/differences.js')+'</script>',
    '<script>'+read('public/image-import.js')+'</script>',
    '</body>',
  ].join('\n'));
fs.writeFileSync(file(p3?`../${p3}-双模型/扫描喵-${p3}离线试用.html`:'../扫描喵-离线扫描编辑.html'),desktop);
