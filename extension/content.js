(()=>{
 "use strict";
 const INSTALLED="__crashFlightContentBridgeInstalled";
 if(window[INSTALLED])return;
 window[INSTALLED]=true;
 let captureEnabled=false;
 function applyControl(enabled){
  captureEnabled=enabled;
  window.postMessage({source:"crash-flight-control",enabled},"*");
 }
 window.addEventListener("message",event=>{
  if(event.source!==window)return;
  if(event.data?.source==="crash-flight-control"&&typeof event.data.enabled==="boolean"){
   captureEnabled=event.data.enabled;
   return;
  }
  if(!captureEnabled||event.data?.source!=="crash-flight-pro-capture")return;
  try{
   const pending=chrome.runtime.sendMessage({type:"crash-flight-event",event:event.data.event});
   if(pending&&typeof pending.catch==="function")pending.catch(()=>{});
  }catch(_){}
 });
 // Restore consent from the extension service worker after a page/frame reload.
 // The background gate remains authoritative and fails closed after worker restarts.
 try{
  const pending=chrome.runtime.sendMessage({type:"crash-flight-get-capture-state"});
  if(pending&&typeof pending.then==="function")pending.then(response=>applyControl(response?.enabled===true)).catch(()=>applyControl(false));
  else applyControl(false);
 }catch(_){applyControl(false);}
})();