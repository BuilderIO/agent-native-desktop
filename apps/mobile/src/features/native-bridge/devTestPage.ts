export const NATIVE_BRIDGE_TEST_URL = "https://labs.agent-native.com/meeting-notes-2/bridge-test";

export const NATIVE_BRIDGE_TEST_HTML = String.raw`<!doctype html>
<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Native bridge</title>
<style>
body{font:15px -apple-system,sans-serif;background:#101516;color:#f4f8f8;margin:20px}h1{font-size:25px;margin:0 0 5px}p{color:#b0c2c4}h2{font-size:16px;margin:18px 0 8px}button{font:inherit;background:#264347;color:white;border:1px solid #527478;border-radius:9px;padding:11px;margin:3px 1px}pre{white-space:pre-wrap;font:12px ui-monospace,monospace;background:#182225;padding:12px;border-radius:8px;overflow-wrap:anywhere}table{width:100%;font-size:13px;border-collapse:collapse}td{border-bottom:1px solid #304044;padding:5px}
</style></head><body><h1>Native bridge</h1><p>Local development fixture · protocol v1</p>
<button id="capabilities">Capabilities</button><button id="haptic">Haptic</button><button id="notify">Notify in 5s</button>
<table id="caps"></table>
<h2>Microphone · 16 kHz mono · 2s chunks</h2>
<button id="record">Record</button><button id="pause">Pause</button><button id="resume">Resume</button><button id="stop">Stop</button><button id="status">Status</button><button id="delete">Delete audio</button>
<h2>Lock screen &amp; Dynamic Island</h2>
<button id="startActivity">Start activity</button><button id="updateActivity">Update</button><button id="endActivity">End</button>
<pre id="result">Ready. Native permission prompts appear in the shell.</pre>
<script>
var audioId=null,activityId=null,startedAt=Date.now(),bridge=window.agentNativeNative;
var out=function(value){if(value&&Array.isArray(value.chunks))value={id:value.id,state:value.state,sampleRate:value.sampleRate,channels:value.channels,chunkCount:value.chunks.length,lastChunk:value.chunks.slice(-1)[0]||null};document.getElementById('result').textContent=JSON.stringify(value,null,2);};
var call=async function(method,params){var value=await bridge.call(method,params||{});if(value.id&&method.indexOf('audio.')===0)audioId=value.id;out(value);return value;};
var run=function(id,fn){document.getElementById(id).onclick=async function(){try{await fn();}catch(e){out({code:e.code||'ERROR',message:e.message});}};};
var capabilities=async function(){var value=await bridge.getCapabilities();document.getElementById('caps').replaceChildren();Object.entries(value.capabilities).forEach(function(entry){var row=document.createElement('tr');[entry[0],entry[1].supported?'Available':'Unavailable',entry[1].permission].forEach(function(text){var td=document.createElement('td');td.textContent=text;row.append(td);});document.getElementById('caps').append(row);});};
run('capabilities',capabilities);run('haptic',function(){return call('haptics.impact',{style:'light'});});
run('notify',function(){return call('notifications.schedule',{title:'Bridge test',body:'Native local notification',seconds:5});});
run('record',function(){return call('audio.start',{sampleRate:16000,channels:1,chunkSeconds:2});});
['pause','resume','stop','delete'].forEach(function(command){run(command,function(){return call('audio.'+command,{id:audioId});});});
run('status',function(){return call('audio.status');});
var state=function(subtitle,progress){return {title:'Meeting recording',subtitle:subtitle,startedAt:startedAt,progress:progress,actions:[{title:'Open recording',url:'https://labs.agent-native.com/meeting-notes-2/'}]};};
run('startActivity',async function(){startedAt=Date.now();activityId=(await call('liveActivity.start',{state:state('Listening in the background',0.25)})).id;});
run('updateActivity',function(){return call('liveActivity.update',{id:activityId,state:state('Recording updated',0.75)});});
run('endActivity',function(){return activityId?call('liveActivity.end',{id:activityId}):call('permissions.revoke',{capability:'liveActivity'});});
if(bridge){capabilities().catch(out);bridge.subscribe('audio',function(event){if(event.value.id)audioId=event.value.id;out(event.value);}).catch(function(){});}else out({error:'Shell injection unavailable'});
</script></body></html>`;
