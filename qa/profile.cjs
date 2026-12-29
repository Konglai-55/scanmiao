/* global __dirname */
// Exercise the two "我的" sheets with no native services or network.
const assert=require('node:assert/strict'),path=require('node:path');
const {code}=require('@babel/core').transformFileSync(path.resolve(__dirname,'../Library.js'),{configFile:false,babelrc:false,
 plugins:[['@babel/plugin-transform-react-jsx',{runtime:'automatic'}],'@babel/plugin-transform-modules-commonjs']});
const privacy=require('../privacy.json'),licenses=require('../vendor/notices.json');
let i,states=[];
const mocks={
 react:{useState(initial){const n=i++;if(n===states.length)states.push(initial);return [states[n],v=>states[n]=v]},useEffect(){}},
 'react/jsx-runtime':require('react/jsx-runtime'),
 'react-native':{StyleSheet:{create:s=>s},Modal:'Modal',FlatList:'FlatList'},
 './UI':{usePalette:()=>({}),Action:'Action'},'./documents':{autoCorrect:false},
 './privacy.json':privacy,'./vendor/notices.json':licenses,
};
const api={};
Function('exports','require','__DEV__',code)(api,n=>mocks[n]||{},false);
function render(){
 i=0;
 const nodes=[];
 function visit(n){
  if(Array.isArray(n))return n.forEach(visit);
  if(!n?.props)return;
  nodes.push(n);
  visit(n.type?.name==='Notices'?n.type(n.props):n.props.children);
 }
 visit(api.Profile({documents:[],groups:[],deleted:0}));
 states.length=i;
 return nodes;
}
function tap(title){
 const button=render().find(({props:p})=>[p.accessibilityLabel,p.title,p.label].includes(title));
 assert(button,title);button.props.onPress();
}
const has=(str)=>render().some(v=>v.props.children===str);
const sheet=()=>render().find(v=>v.type==='Modal');
tap('隐私与数据');
assert(sheet()&&privacy.length>=6);
for(const [title,text] of privacy)assert(has(title)&&has(text));
tap('完成');assert(!sheet());
tap('第三方声明');
assert(sheet()&&!has(privacy[0][0]));
const item=licenses.find(l=>l.title.includes('react-native-worklets'));
render().find(n=>n.key===item.title).props.onPress();
assert.deepEqual(render().find(n=>n.type==='FlatList').props.data,item.body.split(/\n{2,}/));
tap('返回声明列表');assert(!render().some(n=>n.type==='FlatList'));
sheet().props.onRequestClose();assert(!sheet());
tap('隐私与数据');assert(has(privacy.at(-1)[1]));
console.log('OK profile, privacy sections',privacy.length,'license groups',licenses.length);
