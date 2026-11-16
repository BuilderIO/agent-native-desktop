// A mount of its own, so the fixture never touches a real app's storage namespace.
export const NATIVE_BRIDGE_TEST_BASE_URL = "https://labs.agent-native.com/bridge-test-fixture";
export const NATIVE_BRIDGE_TEST_URL = `${NATIVE_BRIDGE_TEST_BASE_URL}/`;

export const NATIVE_BRIDGE_TEST_HTML = String.raw`<!doctype html>
<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Native bridge</title>
<style>
body{font:15px -apple-system,sans-serif;background:#101516;color:#f4f8f8;margin:16px}h1{font-size:23px;margin:0 0 4px}p{color:#b0c2c4;margin:0 0 8px}h2{font-size:15px;margin:14px 0 6px}button{font:inherit;background:#264347;color:white;border:1px solid #527478;border-radius:9px;padding:9px;margin:2px 1px}input{font:inherit;background:#182225;color:white;border:1px solid #527478;border-radius:8px;padding:8px;width:42%}pre{white-space:pre-wrap;font:12px ui-monospace,monospace;background:#182225;padding:10px;border-radius:8px;overflow-wrap:anywhere;margin:6px 0}
</style></head><body><h1>Native bridge</h1><p>Local development fixture · protocol v1</p>
<button id="capabilities">Capabilities</button>
<h2>Storage</h2>
<input id="key" value="lastSynced:mail"><input id="value" value="{&quot;at&quot;:1}">
<button id="set">Set</button><button id="get">Get</button><button id="delete">Delete</button><button id="list">List prefix</button>
<button id="big">Set 1 MB</button><button id="toobig">Set 1 MB + 1</button><button id="fill">Fill quota</button><button id="clear">Clear all</button>
<h2>Network &amp; lifecycle</h2>
<button id="network">Get network</button><button id="sync">Request background sync</button>
<h2>Result</h2><pre id="result">Ready.</pre>
<h2>Events</h2><pre id="events">Waiting for events…</pre>
<script>
var bridge=window.agentNativeNative,$=function(id){return document.getElementById(id);};
var out=function(value){$('result').textContent=JSON.stringify(value,null,2);};
var call=async function(method,params){var value=await bridge.call(method,params||{});out(value);return value;};
var run=function(id,fn){$(id).onclick=async function(){try{await fn();}catch(e){out({code:e.code||'ERROR',message:e.message});}};};
var key=function(){return $('key').value;},big=function(extra){return new Array(1048577-(extra?0:1)).join('x');};
run('capabilities',function(){return bridge.getCapabilities().then(out);});
run('set',function(){return call('storage.set',{key:key(),value:$('value').value});});
run('get',function(){return call('storage.get',{key:key()});});
run('delete',function(){return call('storage.delete',{key:key()});});
run('list',function(){return call('storage.list',{prefix:key().split(':')[0]});});
run('big',function(){return call('storage.set',{key:'big',value:big(false)}).then(function(){return {ok:true,bytes:1048576};});});
run('toobig',function(){return call('storage.set',{key:'toobig',value:big(true)});});
run('fill',async function(){var n=0;try{for(;;n++)await bridge.call('storage.set',{key:'fill:'+n,value:big(false)});}catch(e){out({stoppedAt:n,code:e.code,message:e.message});}});
run('clear',async function(){var l=await bridge.call('storage.list',{});for(var i=0;i<l.keys.length;i++)await bridge.call('storage.delete',{key:l.keys[i]});out({deleted:l.keys.length});});
run('network',function(){return call('device.getNetwork');});
run('sync',function(){return call('backgroundSync.request',{tag:'mail'});});
var log=[];var onEvent=function(event){log.unshift(new Date().toISOString().slice(11,23)+' '+event.capability+'.'+event.name+' '+JSON.stringify(event.value));$('events').textContent=log.slice(0,12).join('\n');};
if(bridge){bridge.getCapabilities().then(function(c){onEvent({capability:'capabilities',name:'storage',value:c.capabilities.storage});});
  bridge.call('storage.get',{key:'lastSynced:mail'}).then(function(v){out({restoredOnLoad:v.value});}).catch(out);
  bridge.subscribe('lifecycle',onEvent).catch(out);bridge.subscribe('device',onEvent).catch(out);}else out({error:'Shell injection unavailable'});
</script></body></html>`;
