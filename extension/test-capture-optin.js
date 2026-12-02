"use strict";
const assert=require("node:assert/strict");
const fs=require("node:fs");
const vm=require("node:vm");
const manifest=JSON.parse(fs.readFileSync("extension/manifest.json","utf8"));
const popupSource=fs.readFileSync("extension/popup.js","utf8");
assert.match(popupSource,new RegExp('const CAPTURE_VERSION="'+manifest.version+'"'),"popup version must match extension manifest");
function makeWindow(){
 const listeners={};
 const posted=[];
 class FakeWebSocket{
  constructor(){this.listeners={};}
  addEventListener(type,fn){(this.listeners[type]??=[]).push(fn);}
  emit(type,event={}){for(const fn of this.listeners[type]||[])fn(event);}
 }
 const window={
  WebSocket:FakeWebSocket,
  postMessage(data){posted.push(data);},
  addEventListener(type,fn){(listeners[type]??=[]).push(fn);},
  dispatchMessage(data,source=this){for(const fn of listeners.message||[])fn({source,data});}
 };
 return {window,posted,FakeWebSocket};
}
const raw=JSON.stringify({type:1,target:"OnStage",arguments:[{l:21,x:1.7}]})+"\x1e";
{
 const {window,posted}=makeWindow();
 vm.runInNewContext(fs.readFileSync("extension/inject.js","utf8"),{window,Uint8Array,TextDecoder,JSON,Set,Number,Object,Array,String,RegExp,Error,Map,Promise});
 const ws=new window.WebSocket("wss://fixture.invalid");
 ws.emit("open");
 ws.emit("message",{data:raw});
 assert.equal(posted.length,0,"transport and game events must be silent before opt-in");
 window.dispatchMessage({source:"crash-flight-control",enabled:true});
 ws.emit("message",{data:raw});
 assert.equal(posted.length,1,"enabled capture should forward one event");
 assert.equal(posted[0].event.target,"OnStage");
 ws.emit("open");
 assert.equal(posted.length,2,"enabled capture should emit transport diagnostics");
 window.dispatchMessage({source:"crash-flight-control",enabled:false});
 ws.emit("message",{data:raw});
 ws.emit("open");
 assert.equal(posted.length,2,"disabled capture must stop event and transport forwarding");
 console.log("inject.js opt-in tests passed");
}
// Exercise the binary WebSocket -> SignalR decoder -> event bridge path.
{
 const {window,posted}=makeWindow();
 let decodeCalls=0;
 window.CrashFlightMessagePack={
  parseSignalRFrames(bytes){
   decodeCalls++;
   assert.equal(bytes.byteLength,3);
   return {
    invocations:[{type:1,target:"OnCrash",arguments:[{f:2.4}]}],
    malformed:0,incomplete:false,consumedBytes:bytes.length
   };
  }
 };
 vm.runInNewContext(fs.readFileSync("extension/inject.js","utf8"),{window,ArrayBuffer,Uint8Array,TextDecoder,JSON,Set,Number,Object,Array,String,RegExp,Error,Map,Promise});
 const ws=new window.WebSocket("wss://fixture.invalid");
 const binary=new Uint8Array([0x01,0x02,0x03]).buffer;
 ws.emit("message",{data:binary});
 assert.equal(decodeCalls,0,"binary frames must not be decoded before opt-in");
 assert.equal(posted.length,0,"binary transport must remain silent before opt-in");
 window.dispatchMessage({source:"crash-flight-control",enabled:true});
 ws.emit("message",{data:binary});
 assert.equal(decodeCalls,1,"enabled binary frames should reach the SignalR decoder");
 const events=posted.filter(item=>item.source==="crash-flight-pro-capture").map(item=>item.event);
 assert.equal(events.length,2,"one transport diagnostic and one decoded invocation should be forwarded");
 assert.equal(events[0].transportType,"messagepack-decoded");
 assert.equal(events[0].decodedCount,1);
 assert.equal(events[1].target,"OnCrash");
 assert.equal(events[1].f,2.4);
 window.dispatchMessage({source:"crash-flight-control",enabled:false});
 ws.emit("message",{data:binary});
 assert.equal(decodeCalls,1,"binary decoding must stop after opt-out");
 console.log("binary WebSocket capture bridge tests passed");
}

(async()=>{
 const {window,posted}=makeWindow();
 const sent=[];
 const chrome={runtime:{sendMessage(message){
  if(message.type==="crash-flight-get-capture-state")return Promise.resolve({enabled:false});
  sent.push(message);return Promise.resolve();
 }}};
 vm.runInNewContext(fs.readFileSync("extension/content.js","utf8"),{window,chrome});
 await Promise.resolve();
 assert.equal(posted[0]?.enabled,false,"content bridge restores disabled state from background on load");
 window.dispatchMessage({source:"crash-flight-pro-capture",event:{target:"OnStage"}});
 assert.equal(sent.length,0,"content bridge must ignore events before opt-in");
 window.dispatchMessage({source:"crash-flight-control",enabled:true});
 window.dispatchMessage({source:"crash-flight-pro-capture",event:{target:"OnStage"}});
 assert.equal(sent.length,1,"content bridge forwards after opt-in");
 window.dispatchMessage({source:"crash-flight-control",enabled:false});
 window.dispatchMessage({source:"crash-flight-pro-capture",event:{target:"OnCrash",f:2.1}});
 assert.equal(sent.length,1,"content bridge stops forwarding after opt-out");
 window.dispatchMessage({source:"crash-flight-pro-capture",event:{target:"OnCrash"}},null);
 assert.equal(sent.length,1,"content bridge ignores messages from other sources");
 console.log("content.js opt-in tests passed");
})().catch(error=>{console.error(error);process.exitCode=1;});

(async()=>{
 const backgroundSource=fs.readFileSync("extension/background.js","utf8");
 let listener,removedListener;
 const saved={};
 const chrome={
  runtime:{id:"test-extension",onMessage:{addListener(fn){listener=fn;}}},
  tabs:{onRemoved:{addListener(fn){removedListener=fn;}}},
  storage:{local:{
   async get(defaults){const out={...defaults};for(const key of Object.keys(defaults))if(Object.prototype.hasOwnProperty.call(saved,key))out[key]=saved[key];return out;},
   async set(values){Object.assign(saved,values);}
  }}
 };
 vm.runInNewContext(backgroundSource,{chrome,Set,Map,Date,Number,Math,Object,Array,String,RegExp,console,setTimeout,clearTimeout});
 function send(message,sender){
  let response;
  const keep=listener(message,sender,value=>{response=value;});
  return {keep,response};
 }
 const popupSender={id:"test-extension",url:"chrome-extension://test-extension/popup.html"};
 const pageSender={id:"test-extension",url:"https://example-game.invalid/",tab:{id:7}};
 send({type:"crash-flight-event",event:{target:"OnStage"}},pageSender);
 assert.equal(send({type:"crash-flight-set-capture",tabId:7,enabled:true},{id:"test-extension",url:"https://example-game.invalid/",tab:{id:7}}).response,undefined,"page-context sender cannot authorize capture");
 assert.equal(send({type:"crash-flight-get-capture-state"},pageSender).response.enabled,false);
 const popupEnabled=send({type:"crash-flight-set-capture",tabId:7,enabled:true},popupSender).response;
 assert.equal(popupEnabled?.ok,true,"popup consent should be acknowledged");
 assert.equal(popupEnabled?.enabled,true,"popup can enable capture");
 assert.equal(send({type:"crash-flight-get-capture-state"},pageSender).response.enabled,true);
 send({type:"crash-flight-event",event:{target:"OnStage",argCount:1}},pageSender);
 send({type:"crash-flight-set-capture",tabId:7,enabled:false},popupSender);
 send({type:"crash-flight-event",event:{target:"OnCrash",f:2.2}},pageSender);
 assert.equal(send({type:"crash-flight-get-capture-state"},pageSender).response.enabled,false,"stop revokes background authorization");
 send({type:"crash-flight-set-capture",tabId:7,enabled:true},popupSender);
 removedListener(7);
 assert.equal(send({type:"crash-flight-get-capture-state"},pageSender).response.enabled,false,"closing tab clears authorization");
 await new Promise(resolve=>setTimeout(resolve,260));
 assert.equal(saved.crashFlightEvents?.length,1,"only the event received while authorized is persisted");
 assert.equal(saved.crashFlightEvents?.[0]?.target,"OnStage");
 console.log("background capture-consent tests passed");
})().catch(error=>{console.error(error);process.exitCode=1;});
