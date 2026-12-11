const solc=require('solc'),fs=require('fs'),path=require('path');
process.chdir(path.join(__dirname,'..'));
const src={};for(const f of ['contracts/SimpleStaking.sol','contracts/test/MockERC20.sol','contracts/test/FeeERC20.sol'])src[f]={content:fs.readFileSync(f,'utf8')};
const input={language:'Solidity',sources:src,settings:{optimizer:{enabled:true,runs:200},evmVersion:'paris',outputSelection:{'*':{'*':['abi','evm.bytecode.object']}}}};
const out=JSON.parse(solc.compile(JSON.stringify(input),{import:p=>{try{return{contents:fs.readFileSync(path.join('node_modules',p),'utf8')}}catch(e){return{error:'not found: '+p}}}}));
let bad=false;for(const e of out.errors||[]){console.log(e.severity,e.formattedMessage.split('\n')[0]);if(e.severity==='error')bad=true}
if(bad)process.exit(1);
fs.mkdirSync('build',{recursive:true});
for(const f in out.contracts)for(const c in out.contracts[f])fs.writeFileSync(`build/${c}.json`,JSON.stringify({abi:out.contracts[f][c].abi,bytecode:'0x'+out.contracts[f][c].evm.bytecode.object}));
console.log('ok',Object.keys(out.contracts).length);
