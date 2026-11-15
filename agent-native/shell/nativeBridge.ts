import type { NativeBridgeClient } from "@t3tools/contracts/nativeBridge";

/** Undefined outside a mobile shell; negotiate capabilities before using a native feature. */
export function getNativeBridge(): NativeBridgeClient | undefined {
  return (globalThis as typeof globalThis & { agentNativeNative?: NativeBridgeClient })
    .agentNativeNative;
}

export function nativeBridgeGuestScript(session: string): string {
  return `(function(){
    if(window!==window.top||window.agentNativeNative)return;
    var session=${JSON.stringify(session)},pending=new Map(),listeners=new Map(),next=0;
    var call=function(method,params){return new Promise(function(resolve,reject){
      if(pending.size>=32){reject(new Error('BUSY'));return;}
      var id=String(++next);
      var timer=setTimeout(function(){pending.delete(id);reject(Object.assign(new Error('Native call timed out'),{code:'TIMEOUT'}));},60000);
      pending.set(id,{resolve:resolve,reject:reject,timer:timer});
      window.ReactNativeWebView.postMessage(JSON.stringify({t:'an-native',version:1,id:id,session:session,method:method,params:params||{}}));
    });};
    Object.defineProperty(window,'__anNativeReceive',{value:function(message){
      if(message.event){var list=listeners.get(message.event.capability);if(list)list.forEach(function(fn){try{fn(message.event);}catch(e){}});return;}
      var entry=pending.get(message.id);if(!entry)return;
      pending.delete(message.id);clearTimeout(entry.timer);
      if(message.ok)entry.resolve(message.value);else entry.reject(Object.assign(new Error(message.error.message),{code:message.error.code}));
    }});
    var api={version:1,call:call,getCapabilities:function(){return call('getCapabilities',{});},subscribe:async function(capability,listener){
      var list=listeners.get(capability);if(!list){list=new Set();listeners.set(capability,list);}list.add(listener);
      try{await call('events.subscribe',{capability:capability});}catch(e){list.delete(listener);throw e;}
      return function(){list.delete(listener);if(!list.size)call('events.unsubscribe',{capability:capability}).catch(function(){});};
    }};
    Object.defineProperty(window,'agentNativeNative',{value:Object.freeze(api)});
    window.addEventListener('pagehide',function(){pending.forEach(function(entry){clearTimeout(entry.timer);entry.reject(Object.assign(new Error('Page closed'),{code:'CANCELLED'}));});pending.clear();listeners.clear();});
  })();true;`;
}
