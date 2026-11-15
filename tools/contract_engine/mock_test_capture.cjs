const fs=require('node:fs');
const {createHash}=require('node:crypto');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const path=require('node:path');
const http=require('node:http');
const assert=require('node:assert/strict');
const {protocol}=require('./runtime.lock.json');
const {deriveBundle}=require('./dist/derived_bundle.cjs');
const {schemaProducer}=require('./dist/schema_evaluation.cjs');

function runtimeIdentity(directory){
 const receipt=JSON.parse(fs.readFileSync(path.join(directory,'build.json'),'utf8'));
 const files={'engine.cjs':receipt.helperSha256,'conversion-worker.cjs':receipt.conversionHelperSha256,'policy-worker.cjs':receipt.policyHelperSha256,'mock-server.cjs':receipt.mockHelperSha256};
 return createHash('sha256').update(JSON.stringify({protocol,profile:'application',files})).digest('hex');
}
function prepareRuntimeFixture(directory){
 const files={};for(const name of ['engine.cjs','conversion-worker.cjs','policy-worker.cjs','mock-server.cjs']){
  const file=path.join(directory,name);if(!fs.existsSync(file))fs.writeFileSync(file,'// Unused controlled worker fixture.\n');
  files[name]=createHash('sha256').update(fs.readFileSync(file)).digest('hex');
 }
 fs.writeFileSync(path.join(directory,'build.json'),JSON.stringify({version:1,node:'24.15.0',runtimeEntrypoints:Object.keys(files),helperSha256:files['engine.cjs'],conversionHelperSha256:files['conversion-worker.cjs'],policyHelperSha256:files['policy-worker.cjs'],mockHelperSha256:files['mock-server.cjs']}));
 return runtimeIdentity(directory);
}

function mockStart(document,options={},root='file:///mock-fixture/api.json') {
 const text=typeof document==='string'?document:JSON.stringify(document);
 const capture={root,snapshot:'0'.repeat(64),resources:[{id:root,text,generation:1,identity:createHash('sha256').update(text).digest('hex')}]};
 return capturedMockStart(capture,options);
}
function capturedMockStart(capture,options={}) {
 const derived=deriveBundle({...capture,outputId:'file:///mock-fixture/busyapi-mock.json'});
 if(derived.complete!==true)throw Error('The synthetic mock fixture did not form one complete bundle');
 return {protocol,runtimeIdentity:runtimeIdentity(path.join(__dirname,'dist')),snapshot:capture.snapshot,capture,derived,...options};
}
async function startMock(t,input,{failure=false,helper=path.join(__dirname,'dist/mock-server.cjs'),onEvent=()=>{},onProcess=()=>{}}={}) {
 const child=spawn(process.execPath,[helper],{stdio:['pipe','pipe','pipe']});
 onProcess(child);
 let stderr='';child.stderr.on('data',chunk=>stderr+=chunk);
 t.after(async()=>{
  if(child.exitCode===null){
   child.kill('SIGTERM');
   const deadline=setTimeout(()=>child.kill('SIGKILL'),3000);
   try{await once(child,'exit');}finally{clearTimeout(deadline);}
  }
 });
 const ready=new Promise((resolve,reject)=>{
  let output='';const deadline=setTimeout(()=>reject(Error('mock startup timed out: '+stderr)),12000);
  child.once('error',error=>{clearTimeout(deadline);reject(error);});
  child.once('exit',()=>{clearTimeout(deadline);reject(Error('mock exited before readiness: '+stderr));});
  child.stdout.on('data',chunk=>{
   output+=chunk;
   const lines=output.split('\n');output=lines.pop();
   for(const line of lines){
    if(!line)continue;
    let event;try{event=JSON.parse(line);}catch{continue;}
    onEvent(event);
    if(event.event==='ready'||event.event==='failed'){
     clearTimeout(deadline);
     if(event.event==='failed'&&!failure)reject(Error(JSON.stringify(event)));else resolve(event);
    }
   }
  });
 });
 child.stdin.end(JSON.stringify(input));
 const event=await ready;
 if(!failure){
  assert.equal(event.protocol,protocol);assert.equal(event.cohortIdentity,input.runtimeIdentity);
  assert.equal(event.nativeValidation.name,'hyperjump+busyapi-exact');
  assert.equal(event.nativeValidation.version,schemaProducer.version);
  assert.equal(event.nativeValidation.configuration,schemaProducer.configuration);
  assert.equal(event.nativeResponseValidation.name,'busyapi-native-response');
  assert.equal(event.nativeResponseValidation.version,'5');
  assert.equal(event.nativeResponseValidation.configuration,'response-wire-v5:'+schemaProducer.configuration);
  assert.equal(event.nativeParameterValidation.name,'busyapi-native-parameters');
  assert.equal(event.nativeParameterValidation.version,'8');
  assert.equal(event.nativeParameterValidation.configuration,'parameter-wire-v8:'+schemaProducer.configuration);
  assert.equal(event.nativeSecurityValidation.name,'busyapi-native-security');
  assert.equal(event.nativeSecurityValidation.version,'1');
  assert.equal(event.nativeSecurityValidation.configuration,'security-wire-v1:'+event.nativeValidation.configuration);
  assert.deepEqual(event.nativeTunnels,{name:'busyapi-native-tunnels',version:'1',configuration:'approved-pinned-peers-v1'});
  assert.equal(event.nativeGeneration.name,'busyapi-native-schema-samples');
  assert.equal(event.nativeGeneration.version,'5');
  assert.equal(event.nativeGeneration.configuration,'captured-schema-candidates-v5:'+event.nativeValidation.configuration);
  assert.equal(event.nativeOperationRouting.name,'busyapi-native-methods');
  assert.equal(event.nativeOperationRouting.version,'1');
  assert.equal(event.nativeOperationRouting.configuration,'method-wire-v1:'+event.nativeValidation.configuration);
 }
 return event;
}

function mockRequest(port,route,text,{mediaType='application/json'}={}) {
 const bytes=text===undefined?undefined:Buffer.isBuffer(text)?text:Buffer.from(text);
 return new Promise((resolve,reject)=>{
  const req=http.request({host:'127.0.0.1',port,path:route,method:'POST',headers:bytes===undefined?{}:{'content-type':mediaType,'content-length':bytes.length}},res=>{
   const chunks=[];res.on('data',chunk=>chunks.push(chunk));res.once('error',reject);
   res.on('end',()=>{const bytes=Buffer.concat(chunks);resolve({status:res.statusCode,headers:res.headers,text:bytes.toString(),bytes});});
  });
  req.once('error',reject);req.end(bytes);
 });
}

module.exports={mockStart,capturedMockStart,startMock,mockRequest,prepareRuntimeFixture,runtimeIdentity};
